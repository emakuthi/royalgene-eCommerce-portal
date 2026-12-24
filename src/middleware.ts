import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import {
  DEV_TENANT_SLUG,
  extractSubdomain,
  isRootDomainHost,
  READ_ONLY_MESSAGES,
  readOnlyReason,
  resolveOrganizationByCustomDomainEdge,
  resolveOrganizationEdge,
  type ResolvedOrganization,
} from '@/lib/tenant';

// Paths that must work even when no tenant has been resolved yet (signup,
// email verification, and the tenant-status pages themselves).
const TENANT_OPTIONAL_PATHS = [
  '/api/auth/signup',
  '/api/mobile/auth/signup',
  // Mobile auth is keyed on the (globally unique) email, not the request
  // host — the app calls these on the shared root host and the response
  // says which workspace to use.
  '/api/mobile/auth/login',
  '/api/mobile/auth/google',
  '/api/mobile/auth/apple',
  '/api/mobile/auth/facebook',
  '/api/mobile/auth/2fa',
  '/api/auth/signup-status',
  '/api/auth/check-slug',
  '/api/auth/verify-email',
  '/api/auth/find-workspace',
  '/api/auth/verify-workspace-code',
  '/api/auth/forgot-password',
  '/api/auth/reset-password',
  '/api/mobile/auth/forgot-password',
  '/api/mobile/auth/reset-password',
  '/signup',
  '/verify-email',
  '/forgot-password',
  '/reset-password',
  '/tenant-not-found',
  '/tenant-suspended',
  '/api/health',
  // Daily jobs run across every workspace and are guarded by CRON_SECRET. On the
  // VPS they're called on 127.0.0.1 (run-cron.mjs), which is no tenant's host.
  '/api/cron',
  '/api/webhooks/paystack',
  // Safaricom's STK push results; the per-payment token in the path finds the workspace.
  '/api/webhooks/mpesa',
  // The same for plan and add-on payments to RoyalTrack's own Paybill.
  '/api/webhooks/platform-mpesa',
  // Safaricom's C2B reports for payments made to that Paybill from the payer's own menu; guarded by PLATFORM_MPESA_C2B_TOKEN.
  '/api/webhooks/paybill',
  '/api/plans',
  '/pricing',
  // App-update feed and its CI publish endpoint are global — one APK build
  // serves every tenant, so neither is scoped to a workspace. The Android
  // app calls the GET on the shared root host, same as auth.
  '/api/mobile/app/latest-version',
  '/api/internal/app-releases',
  // The storefront's server asking for an M-Pesa prompt; it names the workspace and is guarded by STOREFRONT_SERVICE_SECRET.
  '/api/internal/storefront-mpesa',
  '/download',
  // Google Play's account deletion link: public, so people who can't sign in can still ask.
  '/delete-account',
  '/api/account-deletion',
];

function isTenantOptional(pathname: string): boolean {
  return TENANT_OPTIONAL_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

// Changes still allowed while a workspace is read-only (trial ended, plan
// lapsed or billing suspended): signing in and out, paying, and the person's
// own account and device. Everything else that isn't a read is refused with
// 402 READ_ONLY. The Android sync treats 402 as "try again later", so sales
// queued on a phone wait there, unchanged, until the workspace is paid up.
const READ_ONLY_ALLOWED_WRITES = [
  '/api/portal/auth',
  '/api/mobile/auth',
  '/api/portal/billing',
  '/api/portal/settings/password',
  '/api/portal/settings/profile',
  '/api/mobile/settings/password',
  '/api/mobile/profile',
  '/api/mobile/devices',
  '/api/mobile/crash-reports',
  '/api/mobile/activity',
  // Opening the app and stopping reminder emails, so lapsed owners are still reachable.
  '/api/mobile/presence',
  '/api/reminders/unsubscribe',
  '/api/currency/convert',
];

function isReadOnlyAllowedWrite(pathname: string): boolean {
  return READ_ONLY_ALLOWED_WRITES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const DEFAULT_CORS = {
  'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With',
  'Access-Control-Allow-Credentials': 'true',
};

function addCorsHeaders(response: NextResponse, originHeader?: string) {
  const raw = process.env.ALLOWED_ORIGINS || '';
  const allowed = raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : null;

  const originToSet = (() => {
    if (!allowed) return '*';
    if (!originHeader) return undefined;
    return allowed.includes(originHeader) ? originHeader : undefined;
  })();

  if (originToSet !== undefined) {
    response.headers.set('Access-Control-Allow-Origin', originToSet);
  }

  for (const [k, v] of Object.entries(DEFAULT_CORS)) {
    response.headers.set(k, v);
  }
  return response;
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const isApiRoute = pathname.startsWith('/api/');

  // --- Tenant resolution ---------------------------------------------------
  const host = req.headers.get('host');
  const subdomainSlug = extractSubdomain(host);
  let org: ResolvedOrganization | null;
  if (subdomainSlug) {
    org = await resolveOrganizationEdge(subdomainSlug);
  } else if (isRootDomainHost(host)) {
    // Bare apex / www / portal / other reserved host -> default tenant.
    org = await resolveOrganizationEdge(DEV_TENANT_SLUG);
  } else {
    // Not our root domain and not a recognized subdomain -> only remaining
    // possibility is a tenant's verified custom domain.
    org = host ? await resolveOrganizationByCustomDomainEdge(host) : null;
  }

  if (!org) {
    if (isTenantOptional(pathname)) {
      // No tenant required for this path — fall through without org headers.
    } else if (isApiRoute) {
      return new NextResponse(JSON.stringify({ success: false, error: 'Unknown organization' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    } else {
      return NextResponse.rewrite(new URL('/tenant-not-found', req.url));
    }
  } else if (org.status === 'suspended' || org.status === 'cancelled') {
    if (!isTenantOptional(pathname)) {
      if (isApiRoute) {
        const cancelled = org.status === 'cancelled';
        return new NextResponse(JSON.stringify({
          success: false,
          error: cancelled ? 'This workspace has been closed' : 'This workspace is suspended',
          code: cancelled ? 'ORG_CLOSED' : 'ORG_SUSPENDED',
        }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return NextResponse.rewrite(new URL('/tenant-suspended', req.url));
    }
  } else {
    const reason = readOnlyReason(org);
    if (reason && isApiRoute && !READ_METHODS.has(req.method) && !isTenantOptional(pathname) && !isReadOnlyAllowedWrite(pathname)) {
      return new NextResponse(JSON.stringify({ success: false, error: READ_ONLY_MESSAGES[reason], code: 'READ_ONLY', reason }), {
        status: 402,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  }

  // Build the outgoing request headers. Always overwrite (never merge) so a
  // client can never spoof x-org-id/x-org-slug themselves — only middleware
  // (host-resolved) ever sets these.
  const forwardedHeaders = new Headers(req.headers);
  if (org) {
    forwardedHeaders.set('x-org-id', org.id);
    forwardedHeaders.set('x-org-slug', org.slug);
  } else {
    forwardedHeaders.delete('x-org-id');
    forwardedHeaders.delete('x-org-slug');
  }

  // --- CORS (API routes only, unchanged behavior) ---------------------------
  if (isApiRoute) {
    const origin = req.headers.get('origin') ?? undefined;

    try {
      console.info(`[portal-middleware] ${req.method} ${pathname} origin=${origin ?? 'none'} org=${org?.slug ?? 'none'}`);
    } catch (_e) {
      /* ignore */
    }

    if (req.method === 'OPTIONS') {
      const raw = process.env.ALLOWED_ORIGINS || '';
      const allowed = raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : null;
      if (allowed && origin && !allowed.includes(origin)) {
        return new NextResponse(null, { status: 403 });
      }
      const res = new NextResponse(null, { status: 204 });
      return addCorsHeaders(res, origin);
    }

    const response = NextResponse.next({ request: { headers: forwardedHeaders } });
    return addCorsHeaders(response, origin);
  }

  return NextResponse.next({ request: { headers: forwardedHeaders } });
}

export const config = {
  // Skip Next internals and always-public static assets (favicons, robots,
  // sitemap, /.well-known/*) so tenant resolution never rewrites them.
  matcher: ['/((?!_next/static|_next/image|favicon\\.ico|favicon\\.png|favicon-\\d+\\.png|apple-touch-icon\\.png|logo\\.png|robots\\.txt|sitemap\\.xml|\\.well-known/).*)'],
};


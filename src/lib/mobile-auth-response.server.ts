import { allRowsDeactivated, DEACTIVATED_MESSAGE } from '@/lib/deactivated-staff.server';
import 'server-only';
import { supabaseAdmin } from './supabase-client';
import { signAuthToken } from './auth.server';
import { registerDevice, type DeviceInfo } from './device-registry.server';
import { getAllowAllMobileLogins } from './platform-settings.server';
import { hasTwoFactor, signChallenge } from './two-factor.server';

function formatShop(s: Record<string, unknown>) {
  const phoneVal = s['phone'];
  const fallbackPhoneVal = s['phoneNumber'];
  const phoneNumber = typeof phoneVal === 'string' ? phoneVal : (typeof fallbackPhoneVal === 'string' ? fallbackPhoneVal : null);
  return {
    id: typeof s['id'] === 'string' ? s['id'] : (typeof s['id'] === 'number' ? String(s['id']) : undefined),
    name: typeof s['name'] === 'string' ? s['name'] : undefined,
    location: typeof s['location'] === 'string' ? s['location'] : undefined,
    phoneNumber,
    address: typeof s['address'] === 'string' ? s['address'] : undefined,
  };
}

export interface MobileAuthPayload {
  token: string;
  user: { id: string; email: string; name: string; phone: string | null; role: string; organizationId: string | null };
  organization: {
    id: string;
    name: string;
    slug: string;
    /** The tenant's own domain, when verified — the app prefers it as its API host. */
    customDomain: string | null;
    customDomainStatus: string | null;
    /** Per-tenant base currency (ISO 4217). Defaults to 'KES'. */
    currency: string;
    /** Owner-set units of base currency per 1 USD — drives the app's "≈ $" label. Null => none. */
    usdRate: number | null;
    /** What kind of business (business-types.ts). */
    businessType: string;
    /** Names of the two product options (stored as size/color); '' = off. */
    option1Label: string;
    option2Label: string;
  } | null;
  shop: ReturnType<typeof formatShop> | null;
  shops?: ReturnType<typeof formatShop>[];
}

/**
 * Builds the exact same response shape as POST /api/mobile/auth/login's
 * success path, from a userId that's already been authenticated by
 * whatever means (password there, a verified Google/Facebook identity
 * here) — so every mobile auth entry point behaves identically once a
 * userId is established: same admin/PortalUser/allShops resolution, same
 * session data the client expects and already knows how to parse.
 */
export async function buildMobileAuthResponse(
  userId: string,
  device?: DeviceInfo,
  opts?: { twoFactorPassed?: boolean },
): Promise<{ ok: true; data: MobileAuthPayload } | { ok: false; error: string; challenge?: string }> {
  const { data: user, error: userError } = await supabaseAdmin.from('User').select('*').eq('id', userId).maybeSingle();
  if (userError || !user) return { ok: false, error: 'User not found' };

  // A platform account (super_admin, no organizationId) now has its own
  // Platform Console in the app — this used to hard-block them entirely,
  // back when the only way to manage the platform was the web console.
  // Every OTHER role always has an organizationId (an "admin" is a
  // workspace owner, never platform-level) — no organizationId there is
  // corrupted data, not a legitimate platform account, so that case still
  // gets rejected outright.
  if (user.role !== 'super_admin' && !user.organizationId) {
    return { ok: false, error: 'This account has no workspace. Contact support.' };
  }

  const isAdmin = user.role === 'admin' || user.role === 'super_admin';

  const { data: portalUsers } = await supabaseAdmin.from('PortalUser').select('*, Shop(*)').eq('userId', user.id);
  const portalUser = portalUsers && portalUsers.length > 0 ? portalUsers[0] : null;

  // Separate from the mobile-access gate below, so the testing bypass can't let a deactivated person back in.
  if (!isAdmin && allRowsDeactivated(portalUsers)) {
    return { ok: false, error: DEACTIVATED_MESSAGE };
  }

  // Platform kill-switch (super_admin-controlled in /platform): when on, the
  // per-user mobile-access gate below is bypassed so any user with a valid,
  // active workspace can sign in — intended for a testing/beta phase. The
  // workspace-status guards further down still apply. Defaults to false
  // (gate enforced).
  const bypassGate = await getAllowAllMobileLogins();

  if (!bypassGate) {
    if (!isAdmin && !portalUser) {
      return { ok: false, error: 'This account is not authorized for mobile app access' };
    }
    if (!isAdmin && portalUser && (portalUser as Record<string, unknown>).mobileAccess === false) {
      return { ok: false, error: 'Mobile access has been disabled for this account. Contact your administrator.' };
    }
  }

  // A suspended / closed workspace must not hand out a usable session — every
  // request would 403 at the edge, and the app would loop back to login.
  // Platform super_admins (no organizationId) are exempt.
  if (user.organizationId) {
    const { data: orgStatus } = await supabaseAdmin
      .from('Organization')
      .select('status, deletedAt')
      .eq('id', user.organizationId)
      .maybeSingle();
    const status = orgStatus?.status as string | undefined;
    if (status === 'cancelled' || orgStatus?.deletedAt) {
      return { ok: false, error: 'This workspace has been closed. Contact support if this is a mistake.' };
    }
    if (status === 'suspended') {
      return { ok: false, error: 'This workspace is suspended. Contact support to reactivate it.' };
    }
  }

  // Authenticator-app code still to come: no session yet (see two-factor.server.ts).
  if (hasTwoFactor(user) && !opts?.twoFactorPassed) {
    return { ok: false, error: 'Enter the 6-digit code from your authenticator app.', challenge: signChallenge(user.id, 'mobile', device) };
  }

  const shopId = portalUser?.shopId ?? null;

  const token = signAuthToken({
    userId: user.id,
    organizationId: user.organizationId ?? null,
    email: user.email,
    role: user.role,
    shopId,
    deviceId: device?.deviceId ?? null,
  });

  if (device && user.organizationId) {
    // Best-effort — registerDevice never throws, a registry hiccup must not fail login.
    await registerDevice(user.organizationId, user.id, device);
  }

  let organization: MobileAuthPayload['organization'] = null;
  if (user.organizationId) {
    const { data: orgRow } = await supabaseAdmin
      .from('Organization')
      .select('id, name, slug, customDomain, customDomainStatus')
      .eq('id', user.organizationId)
      .maybeSingle();
    if (orgRow) {
      // Best-effort currency fetch — kept as a SEPARATE query so that if the
      // 20261002_01 migration hasn't been run yet (missing columns), it fails
      // softly to defaults instead of breaking the whole org/login payload.
      let currency = 'KES';
      let usdRate: number | null = null;
      const { data: curRow } = await supabaseAdmin
        .from('Organization')
        .select('currency, usdRate')
        .eq('id', user.organizationId)
        .maybeSingle();
      if (curRow) {
        currency = (curRow as { currency?: string }).currency || 'KES';
        const r = (curRow as { usdRate?: number | null }).usdRate;
        usdRate = typeof r === 'number' ? r : (r == null ? null : Number(r) || null);
      }
      // Same soft-fail approach for the business-type columns (20261014_01).
      let business = { businessType: 'boutique', option1Label: 'Size', option2Label: 'Colour' };
      const { data: bizRow } = await supabaseAdmin
        .from('Organization')
        .select('businessType, option1Label, option2Label')
        .eq('id', user.organizationId)
        .maybeSingle();
      if (bizRow) {
        const b = bizRow as { businessType?: string | null; option1Label?: string | null; option2Label?: string | null };
        business = {
          businessType: b.businessType || 'boutique',
          option1Label: b.option1Label ?? 'Size',
          option2Label: b.option2Label ?? 'Colour',
        };
      }
      organization = {
        id: orgRow.id,
        name: orgRow.name,
        slug: orgRow.slug,
        customDomain: (orgRow.customDomain as string | null) ?? null,
        customDomainStatus: (orgRow.customDomainStatus as string | null) ?? null,
        currency,
        usdRate,
        ...business,
      };
    }
  }

  let shop: Record<string, unknown> | null = null;
  if (shopId) {
    const { data: shopRow } = await supabaseAdmin.from('Shop').select('id, name, location, phone, address').eq('id', shopId).maybeSingle();
    shop = shopRow as Record<string, unknown> | null;
  }

  let allShops: Array<Record<string, unknown>> | null = null;
  // A platform account has no organizationId to scope this by — without the
  // explicit exclusion here, an admin with no shopId (which a super_admin
  // always is) would fall through to an unfiltered Shop query and get back
  // every active shop across every tenant in the database.
  // Admins always get the full org shop list. A gate-bypassed user (testing
  // switch on) who has no shop assignment also gets it, so their session is
  // usable instead of landing on an empty "no shops" screen. Still scoped to
  // their own organizationId — never a cross-tenant query.
  if ((isAdmin || bypassGate) && !shopId && user.organizationId) {
    const shopsQuery = supabaseAdmin.from('Shop').select('id, name, location, phone, address').eq('isActive', true).eq('organizationId', user.organizationId).order('name', { ascending: true });
    const { data: shops } = await shopsQuery;
    allShops = (shops as Array<Record<string, unknown>>) ?? [];
  }

  return {
    ok: true,
    data: {
      token,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        phone: user.phone ?? null,
        role: user.role,
        organizationId: user.organizationId ?? null,
      },
      organization,
      shop: shop ? formatShop(shop) : null,
      shops: allShops ? allShops.map(formatShop) : undefined,
    },
  };
}

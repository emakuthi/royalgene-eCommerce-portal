import { NextRequest } from 'next/server';
import { verifyMobileAuth } from '@/lib/mobile-shop-auth';
import { jsonResponse, optionsResponse } from '@/lib/apiResponse';
import { isOwnerLevelCaller } from '@/lib/permissions.server';
import { handleAddonPost, handleAddonVerify } from '@/lib/online-store-addon-api.server';

/** POST /api/mobile/online-store/addon { action: 'trial' | 'checkout' | 'cancel', interval?, method? } (owner-level). */
export async function POST(request: NextRequest) {
  const mobile = await verifyMobileAuth(request);
  if (mobile instanceof Response) return mobile;
  const auth = mobile.payload;
  if (!(await isOwnerLevelCaller(auth))) {
    return jsonResponse({ success: false, error: 'Only workspace admins can change this.', code: 'FORBIDDEN' }, 403);
  }
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  return handleAddonPost(auth.organizationId as string, typeof auth.email === 'string' ? auth.email : null, body);
}

/** GET /api/mobile/online-store/addon?reference=… — after Paystack checkout, in case the webhook hasn't landed yet. */
export async function GET(request: NextRequest) {
  const mobile = await verifyMobileAuth(request);
  if (mobile instanceof Response) return mobile;
  const auth = mobile.payload;
  if (!(await isOwnerLevelCaller(auth))) {
    return jsonResponse({ success: false, error: 'Only workspace admins can see this.', code: 'FORBIDDEN' }, 403);
  }
  return handleAddonVerify(auth.organizationId as string, request.nextUrl.searchParams.get('reference'));
}

export function OPTIONS() {
  return optionsResponse('GET,POST,OPTIONS');
}

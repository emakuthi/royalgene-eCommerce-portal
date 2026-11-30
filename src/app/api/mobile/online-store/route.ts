import { NextRequest } from 'next/server';
import { verifyMobileAuth } from '@/lib/mobile-shop-auth';
import { jsonResponse, optionsResponse } from '@/lib/apiResponse';
import { isOwnerLevelCaller } from '@/lib/permissions.server';
import { getOnlineStore, OnlineStoreError, updateOnlineStore, type OnlineStorePatch } from '@/lib/online-store.server';
import logger from '@/lib/logger';

/** GET /api/mobile/online-store: this workspace's website settings (owner-level). */
export async function GET(request: NextRequest) {
  try {
    const mobile = await verifyMobileAuth(request);
    if (mobile instanceof Response) return mobile;
    const auth = mobile.payload;
    if (!(await isOwnerLevelCaller(auth))) {
      return jsonResponse({ success: false, error: 'Only workspace admins can see this.', code: 'FORBIDDEN' }, 403);
    }
    return jsonResponse({ success: true, data: await getOnlineStore(auth.organizationId as string) });
  } catch (error) {
    logger.error('Mobile online store read error', { error: error instanceof Error ? error.message : String(error) });
    return jsonResponse({ success: false, error: 'Internal server error' }, 500);
  }
}

/** PUT /api/mobile/online-store { enabled?, domain?, profile?, whatsappNumber? } */
export async function PUT(request: NextRequest) {
  try {
    const mobile = await verifyMobileAuth(request);
    if (mobile instanceof Response) return mobile;
    const auth = mobile.payload;
    if (!(await isOwnerLevelCaller(auth))) {
      return jsonResponse({ success: false, error: 'Only workspace admins can change this.', code: 'FORBIDDEN' }, 403);
    }
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const patch: OnlineStorePatch = {};
    if (typeof body.enabled === 'boolean') patch.enabled = body.enabled;
    if (body.domain === null || typeof body.domain === 'string') patch.domain = body.domain as string | null;
    if (body.profile !== undefined) patch.profile = body.profile;
    if (typeof body.whatsappNumber === 'string') patch.whatsappNumber = body.whatsappNumber;
    if (body.payments !== undefined) patch.payments = body.payments;
    const data = await updateOnlineStore(auth.organizationId as string, patch);
    return jsonResponse({ success: true, data });
  } catch (error) {
    if (error instanceof OnlineStoreError) {
      return jsonResponse({ success: false, error: error.message, problems: error.problems }, error.status);
    }
    logger.error('Mobile online store update error', { error: error instanceof Error ? error.message : String(error) });
    return jsonResponse({ success: false, error: 'Internal server error' }, 500);
  }
}

export function OPTIONS() {
  return optionsResponse('GET,PUT,OPTIONS');
}

import { NextRequest } from 'next/server';
import { verifyMobileAuth } from '@/lib/mobile-shop-auth';
import { jsonResponse, optionsResponse } from '@/lib/apiResponse';
import { isOwnerLevelCaller } from '@/lib/permissions.server';
import { onlineOrdersPayload } from '@/lib/online-orders.server';
import logger from '@/lib/logger';

/** GET /api/mobile/online-orders: the workspace's website orders, the online shop setting and the shops to pick from. Admins only. */
export async function GET(request: NextRequest) {
  try {
    const mobile = await verifyMobileAuth(request);
    if (mobile instanceof Response) return mobile;
    const auth = mobile.payload;
    if (!(await isOwnerLevelCaller(auth))) {
      return jsonResponse({ success: false, error: 'Only workspace admins can see online orders.', code: 'FORBIDDEN' }, 403);
    }
    return jsonResponse({ success: true, data: await onlineOrdersPayload(auth.organizationId as string) });
  } catch (error) {
    logger.error('Mobile online orders error', { error: error instanceof Error ? error.message : String(error) });
    return jsonResponse({ success: false, error: 'Internal server error' }, 500);
  }
}

export function OPTIONS() {
  return optionsResponse('GET,OPTIONS');
}

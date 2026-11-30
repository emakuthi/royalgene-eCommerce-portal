import { NextRequest } from 'next/server';
import { verifyMobileAuth } from '@/lib/mobile-shop-auth';
import { jsonResponse, optionsResponse } from '@/lib/apiResponse';
import { isOwnerLevelCaller } from '@/lib/permissions.server';
import { setOnlineOrdersShop, syncOnlineOrderSales } from '@/lib/online-orders.server';
import logger from '@/lib/logger';

/** PUT /api/mobile/online-orders/settings { shopId: string | null }: the shop whose stock and sales website orders go to. */
export async function PUT(request: NextRequest) {
  try {
    const mobile = await verifyMobileAuth(request);
    if (mobile instanceof Response) return mobile;
    const auth = mobile.payload;
    if (!(await isOwnerLevelCaller(auth))) {
      return jsonResponse({ success: false, error: 'Only workspace admins can change this.', code: 'FORBIDDEN' }, 403);
    }
    const body = (await request.json().catch(() => ({}))) as { shopId?: unknown };
    const shopId = typeof body.shopId === 'string' && body.shopId ? body.shopId : null;
    const result = await setOnlineOrdersShop(auth.organizationId as string, shopId);
    if (!result.ok) return jsonResponse({ success: false, error: result.error }, 400);
    await syncOnlineOrderSales(auth.organizationId as string);
    return jsonResponse({ success: true, data: result.settings });
  } catch (error) {
    logger.error('Mobile online orders settings error', { error: error instanceof Error ? error.message : String(error) });
    return jsonResponse({ success: false, error: 'Internal server error' }, 500);
  }
}

export function OPTIONS() {
  return optionsResponse('PUT,OPTIONS');
}

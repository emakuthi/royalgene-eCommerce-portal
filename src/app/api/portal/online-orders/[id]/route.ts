import { NextRequest, NextResponse } from 'next/server';
import { requireTenantUser } from '@/lib/authorize';
import { jsonResponse, optionsResponse } from '@/lib/apiResponse';
import { isOwnerLevelCaller } from '@/lib/permissions.server';
import { setOrderStatus } from '@/lib/online-orders.server';
import { trackFromRequest } from '@/lib/activity-tracker';
import logger from '@/lib/logger';

/** PATCH /api/portal/online-orders/[id] { status }: move a website order along; cancelling one gives its stock back. */
export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const auth = requireTenantUser(request);
    if (auth instanceof NextResponse) return auth;
    if (!(await isOwnerLevelCaller(auth))) {
      return jsonResponse({ success: false, error: 'Only workspace admins can update orders.', code: 'FORBIDDEN' }, 403);
    }
    const { id } = await context.params;
    const body = (await request.json().catch(() => ({}))) as { status?: unknown };
    const result = await setOrderStatus(auth.organizationId as string, id, String(body.status ?? ''));
    if (!result.ok) return jsonResponse({ success: false, error: result.error }, result.status);
    await trackFromRequest(request, auth, {
      action: 'online_order.status',
      category: 'sale',
      resourceType: 'order',
      resourceId: id,
      details: { orderNumber: result.order.orderNumber, status: result.order.status },
    });
    return jsonResponse({ success: true, data: result.order });
  } catch (error) {
    logger.error('Portal online order update error', { error: error instanceof Error ? error.message : String(error) });
    return jsonResponse({ success: false, error: 'Internal server error' }, 500);
  }
}

export function OPTIONS() {
  return optionsResponse('PATCH,OPTIONS');
}

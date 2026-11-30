import { NextRequest } from 'next/server';
import { verifyMobileAuth } from '@/lib/mobile-shop-auth';
import { jsonResponse, optionsResponse } from '@/lib/apiResponse';
import { isOwnerLevelCaller } from '@/lib/permissions.server';
import { hasOnlineStore } from '@/lib/online-orders.server';

/** GET /api/mobile/online-orders/status: { enabled } when this admin's workspace takes website orders (shows the Online orders menu). */
export async function GET(request: NextRequest) {
  const mobile = await verifyMobileAuth(request);
  if (mobile instanceof Response) return mobile;
  const auth = mobile.payload;
  const enabled = (await isOwnerLevelCaller(auth)) && (await hasOnlineStore(auth.organizationId as string));
  return jsonResponse({ success: true, data: { enabled } });
}

export function OPTIONS() {
  return optionsResponse('GET,OPTIONS');
}

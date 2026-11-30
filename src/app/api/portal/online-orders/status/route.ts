import { NextRequest, NextResponse } from 'next/server';
import { requireTenantUser } from '@/lib/authorize';
import { jsonResponse, optionsResponse } from '@/lib/apiResponse';
import { isOwnerLevelCaller } from '@/lib/permissions.server';
import { hasOnlineStore } from '@/lib/online-orders.server';

/** GET /api/portal/online-orders/status: { enabled } when this admin's workspace takes website orders (shows the Online orders menu). */
export async function GET(request: NextRequest) {
  const auth = requireTenantUser(request);
  if (auth instanceof NextResponse) return auth;
  const enabled = (await isOwnerLevelCaller(auth)) && (await hasOnlineStore(auth.organizationId as string));
  return jsonResponse({ success: true, data: { enabled } });
}

export function OPTIONS() {
  return optionsResponse('GET,OPTIONS');
}

import { NextRequest, NextResponse } from 'next/server';
import { requireTenantUser } from '@/lib/authorize';
import { jsonResponse, optionsResponse } from '@/lib/apiResponse';
import { isOwnerLevelCaller } from '@/lib/permissions.server';
import { hasOnlineStore } from '@/lib/online-orders.server';
import { FeatureCode, hasFeature } from '@/lib/entitlements/entitlement-service.server';

/**
 * GET /api/portal/online-orders/status, for an admin's menu:
 * { enabled } when the workspace takes website orders (Online orders), and
 * { store } when it has or may set up a website (Online store).
 */
export async function GET(request: NextRequest) {
  const auth = requireTenantUser(request);
  if (auth instanceof NextResponse) return auth;
  if (!(await isOwnerLevelCaller(auth))) return jsonResponse({ success: true, data: { enabled: false, store: false } });
  const orgId = auth.organizationId as string;
  const [enabled, allowed] = await Promise.all([hasOnlineStore(orgId), hasFeature(orgId, FeatureCode.ONLINE_STORE)]);
  return jsonResponse({ success: true, data: { enabled, store: enabled || allowed } });
}

export function OPTIONS() {
  return optionsResponse('GET,OPTIONS');
}

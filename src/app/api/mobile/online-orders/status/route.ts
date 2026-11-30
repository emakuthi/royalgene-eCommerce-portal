import { NextRequest } from 'next/server';
import { verifyMobileAuth } from '@/lib/mobile-shop-auth';
import { jsonResponse, optionsResponse } from '@/lib/apiResponse';
import { isOwnerLevelCaller } from '@/lib/permissions.server';
import { hasOnlineStore } from '@/lib/online-orders.server';
import { FeatureCode, hasFeature } from '@/lib/entitlements/entitlement-service.server';
import { getAddonPrice } from '@/lib/store-addon.server';

/**
 * GET /api/mobile/online-orders/status, for an admin's menu:
 * { enabled } when the workspace takes website orders (Online orders), and
 * { store } when it has or may set up a website (Online store), or can buy the add-on.
 */
export async function GET(request: NextRequest) {
  const mobile = await verifyMobileAuth(request);
  if (mobile instanceof Response) return mobile;
  const auth = mobile.payload;
  if (!(await isOwnerLevelCaller(auth))) return jsonResponse({ success: true, data: { enabled: false, store: false } });
  const orgId = auth.organizationId as string;
  const [enabled, allowed, addon] = await Promise.all([hasOnlineStore(orgId), hasFeature(orgId, FeatureCode.ONLINE_STORE), getAddonPrice()]);
  // Owners on any plan see "Online store" while the add-on is for sale, so they can start the trial or buy it there.
  return jsonResponse({ success: true, data: { enabled, store: enabled || allowed || Boolean(addon) } });
}

export function OPTIONS() {
  return optionsResponse('GET,OPTIONS');
}

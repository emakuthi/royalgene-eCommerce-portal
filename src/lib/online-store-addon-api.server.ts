import 'server-only';
import { jsonResponse } from '@/lib/apiResponse';
import { getOrganizationById } from '@/lib/organizations.server';
import { isPaystackConfigured, planCodeOf, verifyTransaction } from '@/lib/paystack.server';
import { getOnlineStore } from '@/lib/online-store.server';
import {
  applyStoreAddonPayment,
  cancelStoreAddon,
  createStoreAddonCheckout,
  startStoreTrial,
  STORE_ADDON_CODE,
  StoreAddonError,
} from '@/lib/store-addon.server';
import { getOrgUrlFor } from '@/lib/urls';
import logger from '@/lib/logger';

/**
 * The online store add-on, shared by /api/portal/online-store/addon and
 * /api/mobile/online-store/addon (owner-level callers only; the routes check).
 *
 * POST { action: 'trial' }                                 → starts the free trial
 * POST { action: 'checkout', interval, method }            → { checkoutUrl, reference }
 * POST { action: 'cancel' }                                → stops the card renewing it
 * GET  ?reference=…                                        → applies a finished payment
 * Every success answers with the online store (as GET /online-store does).
 */
export async function handleAddonPost(orgId: string, email: string | null, body: Record<string, unknown>): Promise<Response> {
  try {
    switch (body.action) {
      case 'trial':
        await startStoreTrial(orgId);
        return jsonResponse({ success: true, data: await getOnlineStore(orgId), message: 'Your free trial has started.' });
      case 'cancel':
        await cancelStoreAddon(orgId);
        return jsonResponse({ success: true, data: await getOnlineStore(orgId), message: 'Your online store will not renew.' });
      case 'checkout': {
        const interval = body.interval === 'annually' ? 'annually' : body.interval === 'monthly' ? 'monthly' : null;
        const method = body.method === 'mpesa' ? 'mpesa' : body.method === 'card' || body.method === undefined ? 'card' : null;
        if (!interval || !method) return jsonResponse({ success: false, error: 'interval ("monthly" | "annually") and method ("card" | "mpesa") are required' }, 400);
        if (!isPaystackConfigured()) return jsonResponse({ success: false, error: 'Payments are not set up yet. Contact us.' }, 503);
        if (!email) return jsonResponse({ success: false, error: 'No email on this account' }, 400);
        const org = await getOrganizationById(orgId);
        if (!org) return jsonResponse({ success: false, error: 'Workspace not found' }, 404);
        const checkout = await createStoreAddonCheckout({
          organizationId: orgId,
          email,
          interval,
          method,
          callbackUrl: getOrgUrlFor(org, '/online-store'),
        });
        return jsonResponse({ success: true, data: checkout });
      }
      default:
        return jsonResponse({ success: false, error: 'action must be "trial", "checkout" or "cancel"' }, 400);
    }
  } catch (error) {
    return addonError(error, 'action');
  }
}

export async function handleAddonVerify(orgId: string, reference: string | null): Promise<Response> {
  if (!reference) return jsonResponse({ success: false, error: 'reference is required' }, 400);
  try {
    const result = await verifyTransaction(reference);
    if (!result.ok) return jsonResponse({ success: false, error: result.error }, 502);
    const txn = result.data;
    if (txn.status !== 'success') {
      return jsonResponse({ success: true, data: { status: txn.status, gatewayResponse: txn.gateway_response ?? null } });
    }
    const metadata = txn.metadata || {};
    if (metadata.addon !== STORE_ADDON_CODE) return jsonResponse({ success: false, error: 'This payment is not for the online store' }, 400);
    if (metadata.organizationId !== orgId) return jsonResponse({ success: false, error: 'Forbidden' }, 403);
    await applyStoreAddonPayment({
      organizationId: orgId,
      interval: metadata.interval === 'annually' ? 'annually' : 'monthly',
      reference,
      paystackCustomerCode: txn.customer?.customer_code ?? null,
      paystackSubscriptionCode: txn.subscription_code ?? null,
      paystackPlanCode: planCodeOf(txn.plan),
    });
    return jsonResponse({ success: true, data: { status: 'success', store: await getOnlineStore(orgId) } });
  } catch (error) {
    return addonError(error, 'verify');
  }
}

function addonError(error: unknown, step: string): Response {
  if (error instanceof StoreAddonError) {
    return jsonResponse({ success: false, error: error.message, ...(error.code ? { code: error.code } : {}) }, error.status);
  }
  logger.error('Online store add-on error', { step, error: error instanceof Error ? error.message : String(error) });
  return jsonResponse({ success: false, error: 'Internal server error' }, 500);
}

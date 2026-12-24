// Lightweight client helpers for tenant-facing billing (Settings -> Billing tab) — mirrors src/lib/platform.ts's pattern.
import type { Organization, PlatformPlan, TenantSubscription } from './types';
import type { FeatureCodeValue, LimitCodeValue } from './entitlements/feature-codes';

export interface ApiResult<T = unknown> {
  ok: boolean;
  status: number;
  success?: boolean;
  data?: T;
  error?: string;
}

async function request<T>(path: string, token: string | null | undefined, init?: RequestInit): Promise<ApiResult<T>> {
  if (!token) return { ok: false, status: 401, success: false, error: 'Unauthorized' };
  try {
    const res = await fetch(path, {
      ...init,
      headers: {
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        Authorization: `Bearer ${token}`,
        ...(init?.headers || {}),
      },
    });
    const json = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, success: json?.success, data: json?.data as T, error: json?.error };
  } catch (err: unknown) {
    return { ok: false, status: 0, success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function listBillingPlans(token?: string | null) {
  return request<PlatformPlan[]>('/api/portal/billing/plans', token);
}

export type PaymentMethod = 'card' | 'mpesa';

export function startBillingCheckout(token: string | null | undefined, planId: string, interval: 'monthly' | 'annually', method: PaymentMethod = 'card') {
  return request<{ checkoutUrl: string; reference: string }>('/api/portal/billing/checkout', token, {
    method: 'POST',
    body: JSON.stringify({ planId, interval, method }),
  });
}

export function verifyBillingReference(token: string | null | undefined, reference: string) {
  return request<{ status: string; organization?: Organization }>(`/api/portal/billing/verify?reference=${encodeURIComponent(reference)}`, token);
}

export interface PlatformMpesaPayment {
  id: string;
  purpose: 'plan' | 'addon';
  /** 'stk' = prompt to the phone; 'paybill' = paid from the payer's own M-Pesa menu. */
  channel: 'stk' | 'paybill';
  amount: number;
  /** For a Paybill payment: what has arrived so far. */
  paidAmount: number | null;
  /** RoyalTrack's Paybill, the "Business no." to pay to. */
  paybillNumber: string | null;
  /** The M-Pesa code the payer gave for a Paybill payment, while we check it. */
  submittedReceipt: string | null;
  accountReference: string;
  status: 'pending' | 'success' | 'failed' | 'cancelled';
  resultDesc: string | null;
  mpesaReceipt: string | null;
}

/**
 * Sends an M-Pesa prompt from RoyalTrack's Paybill for one period of a plan or
 * the online store add-on, or with channel 'paybill' gets the account no. to
 * pay it from the payer's own M-Pesa menu.
 */
export function startMpesaPayment(
  token: string | null | undefined,
  input: { purpose: 'plan' | 'addon'; planId?: string; interval: 'monthly' | 'annually'; channel?: 'stk' | 'paybill'; phone?: string },
) {
  return request<PlatformMpesaPayment>('/api/portal/billing/mpesa', token, { method: 'POST', body: JSON.stringify(input) });
}

export function getMpesaPayment(token: string | null | undefined, id: string) {
  return request<PlatformMpesaPayment>(`/api/portal/billing/mpesa/${encodeURIComponent(id)}`, token);
}

/** After paying to the Paybill: the code from the M-Pesa SMS, for us to confirm. */
export function submitMpesaCode(token: string | null | undefined, id: string, mpesaCode: string) {
  return request<PlatformMpesaPayment>(`/api/portal/billing/mpesa/${encodeURIComponent(id)}`, token, { method: 'POST', body: JSON.stringify({ mpesaCode }) });
}

export interface SubscriptionSnapshot {
  subscription: TenantSubscription | null;
  plan: PlatformPlan | null;
  isLegacyUnlimited: boolean;
  isRestricted: boolean;
  /** True while a card subscription renews it automatically; otherwise the current plan can be paid again. */
  autoRenews?: boolean;
  /** Paid up to this date (ISO), if a payment has been made. */
  paidThrough?: string | null;
  /** M-Pesa is paid by a prompt from RoyalTrack's Paybill (startMpesaPayment) rather than Paystack's checkout. */
  mpesaPrompt?: boolean;
  /** ...and can also be paid from the admin's own M-Pesa menu to that Paybill with an account no. */
  mpesaPaybill?: boolean;
}

export function getBillingSubscription(token?: string | null) {
  return request<SubscriptionSnapshot>('/api/portal/billing/subscription', token);
}

export interface UsageSnapshot {
  limits: Partial<Record<LimitCodeValue, { limit: number | null; usage: number; remaining: number | null; isOverridden: boolean }>>;
  plan: { id: string; code: string | null; name: string; tier: string } | null;
  subscription: { status: string; trialEnd: string | null; currentPeriodEnd: string | null };
}

export function getBillingUsage(token?: string | null) {
  return request<UsageSnapshot>('/api/portal/billing/usage', token);
}

export interface FeaturesSnapshot {
  features: Partial<Record<FeatureCodeValue, boolean>>;
  plan: { id: string; code: string | null; name: string; tier: string } | null;
}

export function getBillingFeatures(token?: string | null) {
  return request<FeaturesSnapshot>('/api/portal/billing/features', token);
}

export function cancelBillingSubscription(token?: string | null) {
  return request<TenantSubscription>('/api/portal/billing/cancel', token, { method: 'POST' });
}

export interface InvoiceLineItem {
  limitCode: string;
  description: string;
  quantity: number;
  unitPriceKobo: number;
  subtotalKobo: number;
}

export interface InvoiceSnapshot {
  id: string;
  organizationId: string;
  period: string;
  basePriceKobo: number;
  overageKobo: number;
  totalKobo: number;
  currency: string;
  breakdown: InvoiceLineItem[] | null;
  status: 'due' | 'paid' | 'void';
}

export function getBillingInvoice(token?: string | null) {
  return request<InvoiceSnapshot>('/api/portal/billing/invoice', token);
}

export interface PublicPlan extends PlatformPlan {
  entitlements: { code: string; enabled: boolean; limitValue: number | null }[];
}

/** No auth required — powers the public pricing page (landing + /pricing). */
export async function listPublicPlans(): Promise<ApiResult<PublicPlan[]>> {
  try {
    const res = await fetch('/api/plans');
    const json = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, success: json?.success, data: json?.data, error: json?.error };
  } catch (err) {
    return { ok: false, status: 0, success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

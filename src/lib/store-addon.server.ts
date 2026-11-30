import 'server-only';
import { randomUUID } from 'crypto';
import { supabaseAdmin } from './supabase-client';
import { addBillingPeriod, recordBillingEvent } from './billing.server';
import {
  createPaystackPlan,
  disableSubscription,
  fetchCustomerId,
  fetchSubscription,
  initializeTransaction,
  listCustomerSubscriptions,
  planCodeOf,
} from './paystack.server';
import logger from './logger';

// The online store (the workspace's website) is sold as an add-on on top of
// any plan: a free trial the first time, then paid monthly or yearly by card
// (a Paystack subscription that renews itself) or M-Pesa (one period at a
// time). Enterprise includes it, and a super admin can exempt a workspace;
// both are decided in entitlement-service.server.ts, which reads the add-on
// row through addonActiveUntil below.

export const STORE_ADDON_CODE = 'ONLINE_STORE';
/** Days a paid add-on keeps running after its period ends, like a plan's grace. */
export const STORE_ADDON_GRACE_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
const APPLIED_EVENT = 'store_addon.applied';

export type AddonInterval = 'monthly' | 'annually';

export interface PlatformAddon {
  code: string;
  name: string;
  monthlyPriceKobo: number;
  annualPriceKobo: number;
  currency: string;
  trialDays: number;
  paystackMonthlyPlanCode: string | null;
  paystackAnnualPlanCode: string | null;
  /** Paystack plans of earlier prices: card subscribers on them still renew at that price. */
  retiredPaystackPlanCodes?: { code: string; interval: AddonInterval }[] | null;
}

export interface StoreAddon {
  organizationId: string;
  trialEnd: string | null;
  paidThrough: string | null;
  interval: AddonInterval | null;
  /** Set only while a card subscription renews by itself. */
  paystackPlanCode: string | null;
  paystackSubscriptionCode: string | null;
  cancelledAt: string | null;
}

export class StoreAddonError extends Error {
  constructor(message: string, public status = 400, public code?: string) {
    super(message);
  }
}

export async function getAddonPrice(): Promise<PlatformAddon | null> {
  const { data, error } = await supabaseAdmin.from('PlatformAddon').select('*').eq('code', STORE_ADDON_CODE).maybeSingle();
  if (error) {
    // Not migrated yet (20261202_01): nothing is for sale.
    logger.warn('[store addon] price not readable', { error: error.message });
    return null;
  }
  return (data as PlatformAddon | null) ?? null;
}

export async function readStoreAddon(organizationId: string): Promise<StoreAddon | null> {
  const { data, error } = await supabaseAdmin.from('StoreAddon').select('*').eq('organizationId', organizationId).maybeSingle();
  if (error) return null;
  return (data as StoreAddon | null) ?? null;
}

function time(iso: string | null | undefined): number {
  return iso ? Date.parse(iso) || 0 : 0;
}

/** When the add-on stops giving access (trial end, or paid period plus grace), or null if it never did. */
export function addonActiveUntil(addon: Pick<StoreAddon, 'trialEnd' | 'paidThrough'> | null): number | null {
  if (!addon) return null;
  const paid = addon.paidThrough ? time(addon.paidThrough) + STORE_ADDON_GRACE_DAYS * DAY_MS : 0;
  const until = Math.max(time(addon.trialEnd), paid);
  return until > 0 ? until : null;
}

export function isAddonActive(addon: StoreAddon | null, now: Date = new Date()): boolean {
  const until = addonActiveUntil(addon);
  return until !== null && until > now.getTime();
}

/** True while the add-on is in its free trial and nothing has been paid yet. */
export function isAddonTrialing(addon: StoreAddon | null, now: Date = new Date()): boolean {
  return Boolean(addon && time(addon.trialEnd) > now.getTime() && time(addon.paidThrough) <= now.getTime());
}

/** The free trial is offered once per workspace. */
export async function startStoreTrial(organizationId: string, now: Date = new Date()): Promise<StoreAddon> {
  const [price, existing] = await Promise.all([getAddonPrice(), readStoreAddon(organizationId)]);
  if (!price) throw new StoreAddonError('The online store is not on sale yet.', 503);
  if (price.trialDays <= 0) throw new StoreAddonError('There is no free trial at the moment.', 409, 'NO_TRIAL');
  if (existing) throw new StoreAddonError('Your free trial has already been used.', 409, 'TRIAL_USED');
  const row = {
    organizationId,
    trialEnd: new Date(now.getTime() + price.trialDays * DAY_MS).toISOString(),
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  const { data, error } = await supabaseAdmin.from('StoreAddon').insert([row]).select('*').single();
  if (error) {
    if (error.code === '23505') throw new StoreAddonError('Your free trial has already been used.', 409, 'TRIAL_USED');
    throw new Error(error.message);
  }
  await recordBillingEvent({ eventType: 'store_addon.trial', organizationId, payload: { trialEnd: row.trialEnd } });
  return data as StoreAddon;
}

/** The add-on's Paystack plan for an interval, created on first use like a plan's are. */
async function ensurePaystackCode(price: PlatformAddon, interval: AddonInterval): Promise<string | null> {
  const field = interval === 'annually' ? 'paystackAnnualPlanCode' : 'paystackMonthlyPlanCode';
  if (price[field]) return price[field];
  const code = await createPaystackPlan({
    name: `${price.name} (${interval === 'annually' ? 'Annual' : 'Monthly'})`,
    amountKobo: interval === 'annually' ? price.annualPriceKobo : price.monthlyPriceKobo,
    interval,
    currency: price.currency,
  });
  if (!code) return null;
  await supabaseAdmin.from('PlatformAddon').update({ [field]: code, updatedAt: new Date().toISOString() }).eq('code', price.code);
  return code;
}

/** Every Paystack plan code that is the add-on's, current or from an earlier price, with its interval. */
export function addonPlanCodes(price: PlatformAddon | null): Map<string, AddonInterval> {
  const codes = new Map<string, AddonInterval>();
  if (!price) return codes;
  for (const retired of price.retiredPaystackPlanCodes ?? []) codes.set(retired.code, retired.interval);
  if (price.paystackMonthlyPlanCode) codes.set(price.paystackMonthlyPlanCode, 'monthly');
  if (price.paystackAnnualPlanCode) codes.set(price.paystackAnnualPlanCode, 'annually');
  return codes;
}

/** Which interval an add-on Paystack plan code is for, or null when it isn't the add-on's. */
export async function addonIntervalForPlanCode(planCode: string | null | undefined): Promise<AddonInterval | null> {
  if (!planCode) return null;
  return addonPlanCodes(await getAddonPrice()).get(planCode) ?? null;
}

export interface AddonPriceInput {
  /** Major units (KES), whole numbers. */
  monthlyPrice: number;
  annualPrice: number;
  trialDays: number;
}

/**
 * The super admin's price editor. A changed price retires that interval's
 * Paystack plan (new card checkouts mint a new one at the new price); card
 * subscribers already on it keep renewing at their old price. M-Pesa
 * payments always use the current price.
 */
export async function updateAddonPrice(input: AddonPriceInput): Promise<PlatformAddon> {
  const whole = (n: unknown, min: number, max: number) => typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max;
  if (!whole(input.monthlyPrice, 1, 1_000_000) || !whole(input.annualPrice, 1, 10_000_000)) {
    throw new StoreAddonError('Prices must be whole amounts above 0.');
  }
  if (!whole(input.trialDays, 0, 90)) throw new StoreAddonError('The free trial must be 0 to 90 days.');
  const price = await getAddonPrice();
  if (!price) throw new StoreAddonError('The online store add-on is not set up yet.', 503);

  const monthlyPriceKobo = input.monthlyPrice * 100;
  const annualPriceKobo = input.annualPrice * 100;
  const retired = [...(price.retiredPaystackPlanCodes ?? [])];
  const patch: Record<string, unknown> = { monthlyPriceKobo, annualPriceKobo, trialDays: input.trialDays, updatedAt: new Date().toISOString() };
  if (monthlyPriceKobo !== price.monthlyPriceKobo && price.paystackMonthlyPlanCode) {
    retired.push({ code: price.paystackMonthlyPlanCode, interval: 'monthly' });
    patch.paystackMonthlyPlanCode = null;
  }
  if (annualPriceKobo !== price.annualPriceKobo && price.paystackAnnualPlanCode) {
    retired.push({ code: price.paystackAnnualPlanCode, interval: 'annually' });
    patch.paystackAnnualPlanCode = null;
  }
  if (retired.length !== (price.retiredPaystackPlanCodes ?? []).length) patch.retiredPaystackPlanCodes = retired;

  const { data, error } = await supabaseAdmin.from('PlatformAddon').update(patch).eq('code', price.code).select('*').single();
  if (error) {
    if (/retiredPaystackPlanCodes/.test(error.message)) throw new StoreAddonError('Run migration 20261202_02 before changing a price that has card subscribers.', 503);
    throw new Error(error.message);
  }
  await recordBillingEvent({
    eventType: 'store_addon.price_changed',
    payload: { from: { monthly: price.monthlyPriceKobo, annual: price.annualPriceKobo, trialDays: price.trialDays }, to: { monthly: monthlyPriceKobo, annual: annualPriceKobo, trialDays: input.trialDays } },
  });
  return data as PlatformAddon;
}

export interface AddonCounts {
  trialing: number;
  paying: number;
  renewingByCard: number;
}

/** How many workspaces are in the free trial, paid up, and renewing by card. */
export async function getAddonCounts(now: Date = new Date()): Promise<AddonCounts> {
  const { data, error } = await supabaseAdmin.from('StoreAddon').select('*');
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as StoreAddon[];
  return {
    trialing: rows.filter((r) => isAddonTrialing(r, now)).length,
    paying: rows.filter((r) => isAddonActive(r, now) && !isAddonTrialing(r, now)).length,
    renewingByCard: rows.filter((r) => r.paystackPlanCode && isAddonActive(r, now)).length,
  };
}

export interface AddonCheckoutInput {
  organizationId: string;
  email: string;
  interval: AddonInterval;
  method: 'card' | 'mpesa';
  /** Where Paystack sends the owner back; ?reference= is added on cancel. */
  callbackUrl: string;
}

export async function createStoreAddonCheckout(input: AddonCheckoutInput): Promise<{ checkoutUrl: string; reference: string }> {
  const [price, addon] = await Promise.all([getAddonPrice(), readStoreAddon(input.organizationId)]);
  if (!price) throw new StoreAddonError('The online store is not on sale yet.', 503);
  if (addon?.paystackPlanCode && isAddonActive(addon)) {
    // Paying again would charge twice for the same period.
    throw new StoreAddonError(
      input.method === 'mpesa'
        ? 'Your card already renews the online store. Cancel it first to pay by M-Pesa instead.'
        : 'Your card already renews the online store automatically.',
      409,
      'ALREADY_RENEWS',
    );
  }
  const planCode = input.method === 'card' ? await ensurePaystackCode(price, input.interval) : null;
  if (input.method === 'card' && !planCode) throw new StoreAddonError('Card payments for the online store are not ready yet. Try M-Pesa.', 503);

  const reference = `rt_${randomUUID().replace(/-/g, '')}`;
  const result = await initializeTransaction({
    email: input.email,
    amountKobo: input.interval === 'annually' ? price.annualPriceKobo : price.monthlyPriceKobo,
    currency: price.currency,
    planCode,
    channels: input.method === 'mpesa' ? ['mobile_money'] : undefined,
    callbackUrl: input.callbackUrl,
    reference,
    cancelUrl: `${input.callbackUrl}${input.callbackUrl.includes('?') ? '&' : '?'}checkout=cancelled&reference=${reference}`,
    metadata: { organizationId: input.organizationId, addon: STORE_ADDON_CODE, interval: input.interval, method: input.method },
  });
  if (!result.ok) throw new StoreAddonError(result.error, 502);
  return { checkoutUrl: result.data.authorizationUrl, reference: result.data.reference };
}

async function wasAddonReferenceApplied(reference: string): Promise<boolean> {
  const { data } = await supabaseAdmin.from('BillingEvent').select('id').eq('reference', reference).eq('eventType', APPLIED_EVENT).maybeSingle();
  return Boolean(data);
}

export interface ApplyAddonPaymentInput {
  organizationId: string;
  interval: AddonInterval;
  reference: string;
  paystackCustomerCode?: string | null;
  paystackSubscriptionCode?: string | null;
  /** The add-on plan the charge was made under; null for a one-off M-Pesa payment. */
  paystackPlanCode?: string | null;
}

/**
 * A payment for the add-on succeeded: one more period, counted from the end
 * of the current one (or of the free trial), so paying early never loses
 * days. Shared by the webhook, the verify endpoint and the renewal check;
 * idempotent per reference.
 */
export async function applyStoreAddonPayment(input: ApplyAddonPaymentInput): Promise<void> {
  if (await wasAddonReferenceApplied(input.reference)) return;
  const current = await readStoreAddon(input.organizationId);
  const from = [current?.paidThrough, current?.trialEnd].filter(Boolean).sort((a, b) => time(b) - time(a))[0] ?? null;
  const now = new Date().toISOString();
  const row = {
    organizationId: input.organizationId,
    paidThrough: addBillingPeriod(from, input.interval),
    interval: input.interval,
    paystackPlanCode: input.paystackPlanCode ?? null,
    // Paths that don't know the code (verify, the renewal check) keep the saved one.
    paystackSubscriptionCode: input.paystackSubscriptionCode ?? current?.paystackSubscriptionCode ?? null,
    cancelledAt: null,
    updatedAt: now,
    ...(current ? {} : { createdAt: now }),
  };
  const { error } = await supabaseAdmin.from('StoreAddon').upsert([row], { onConflict: 'organizationId' });
  if (error) throw new Error(error.message);

  // Renewal charges carry no metadata and are matched to the workspace by its Paystack customer.
  if (input.paystackCustomerCode) {
    await supabaseAdmin.from('Organization').update({ paystackCustomerCode: input.paystackCustomerCode })
      .eq('id', input.organizationId).is('paystackCustomerCode', null);
  }
  await recordBillingEvent({
    eventType: APPLIED_EVENT,
    reference: input.reference,
    organizationId: input.organizationId,
    payload: { interval: input.interval, paidThrough: row.paidThrough },
  });
}

/** A Paystack subscription.create for the add-on: keep its code so Cancel can stop it. */
export async function saveAddonSubscriptionCode(organizationId: string, subscriptionCode: string): Promise<void> {
  await supabaseAdmin.from('StoreAddon').update({ paystackSubscriptionCode: subscriptionCode, updatedAt: new Date().toISOString() })
    .eq('organizationId', organizationId);
}

/** The customer's add-on subscriptions that will still charge the card. */
async function renewingAddonCodes(customerCode: string | null | undefined): Promise<string[]> {
  if (!customerCode) return [];
  const addonCodes = addonPlanCodes(await getAddonPrice());
  const customerId = await fetchCustomerId(customerCode);
  if (customerId === null) return [];
  const result = await listCustomerSubscriptions(customerId);
  if (!result.ok) return [];
  return result.data
    .filter((s) => (s.status === 'active' || s.status === 'attention') && addonCodes.has(planCodeOf(s.plan) ?? ''))
    .map((s) => s.subscription_code);
}

/**
 * Stops the card renewing the add-on. The website keeps running until the
 * paid period ends; an M-Pesa or trial add-on simply isn't renewed.
 */
export async function cancelStoreAddon(organizationId: string): Promise<StoreAddon | null> {
  const addon = await readStoreAddon(organizationId);
  if (!addon) throw new StoreAddonError('There is no online store add-on to cancel.', 404);
  const { data: org } = await supabaseAdmin.from('Organization').select('paystackCustomerCode').eq('id', organizationId).maybeSingle();
  const codes = addon.paystackSubscriptionCode
    ? [addon.paystackSubscriptionCode]
    : await renewingAddonCodes((org as { paystackCustomerCode?: string | null } | null)?.paystackCustomerCode);
  for (const code of codes) {
    const sub = await fetchSubscription(code);
    const result = sub.ok ? await disableSubscription(code, sub.data.email_token) : sub;
    if (!result.ok) logger.warn('[store addon] could not stop the card subscription', { organizationId, code, error: result.error });
  }
  const now = new Date().toISOString();
  const { data, error } = await supabaseAdmin.from('StoreAddon')
    .update({ paystackPlanCode: null, paystackSubscriptionCode: null, cancelledAt: now, updatedAt: now })
    .eq('organizationId', organizationId).select('*').single();
  if (error) throw new Error(error.message);
  await recordBillingEvent({ eventType: 'store_addon.cancelled', organizationId, payload: { stopped: codes } });
  return data as StoreAddon;
}

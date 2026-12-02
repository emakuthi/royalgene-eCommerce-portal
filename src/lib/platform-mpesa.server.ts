import 'server-only';
import { randomBytes, randomUUID } from 'node:crypto';
import { supabaseAdmin } from './supabase-client';
import { createMpesaClient, type MpesaClient } from './mpesa';
import { normalizeKenyanPhone } from './mpesa-payments.server';
import { getPlanById } from './billing-plans.server';
import { applySuccessfulSubscription } from './billing.server';
import { getOrganizationById } from './organizations.server';
import { applyStoreAddonPayment, getAddonPrice, isAddonActive, readStoreAddon } from './store-addon.server';
import { ROOT_DOMAIN } from './tenant';
import logger from './logger';

// RoyalTrack's own M-Pesa: a workspace pays for its plan or the online store
// add-on with an STK prompt from Royal Gene's Paybill, so the prompt names
// Royal Gene rather than Paystack. Card payments stay on Paystack.
//
// The Paybill's Daraja keys are server env vars (PLATFORM_MPESA_*). Without
// them, M-Pesa payments keep going through Paystack as before.
//
// Like a shop's prompt (mpesa-payments.server.ts), each payment gets an
// unguessable callback token, since Daraja callbacks are unsigned. A paid row
// extends the plan or add-on exactly once: whoever first sets appliedAt (the
// callback or the payer's screen polling) applies it.

export type PlatformMpesaPurpose = 'plan' | 'addon';
export type PlatformMpesaStatus = 'pending' | 'success' | 'failed' | 'cancelled';
type Interval = 'monthly' | 'annually';

export interface PlatformMpesaPayment {
  id: string;
  organizationId: string;
  purpose: PlatformMpesaPurpose;
  planId: string | null;
  billingInterval: Interval;
  phone: string;
  amount: number;
  accountReference: string;
  status: PlatformMpesaStatus;
  resultCode: number | null;
  resultDesc: string | null;
  mpesaReceipt: string | null;
  checkoutRequestId: string | null;
  appliedAt: string | null;
  createdAt: string;
}

const SELECT = 'id, organizationId, purpose, planId, billingInterval, phone, amount, accountReference, status, resultCode, resultDesc, mpesaReceipt, checkoutRequestId, appliedAt, createdAt';
/** Ask Safaricom directly once a prompt has had this long without a callback. */
const QUERY_AFTER_MS = 20_000;
/** A prompt on the phone times out after about a minute; past this, give up waiting. */
const EXPIRE_AFTER_MS = 3 * 60_000;
/** Safaricom result code for "the customer cancelled the prompt". */
const CANCELLED_BY_USER = 1032;

export class PlatformMpesaError extends Error {
  constructor(message: string, public status = 400, public code?: string) {
    super(message);
  }
}

function platformMpesaConfig() {
  const consumerKey = process.env.PLATFORM_MPESA_CONSUMER_KEY?.trim();
  const consumerSecret = process.env.PLATFORM_MPESA_CONSUMER_SECRET?.trim();
  const businessShortCode = process.env.PLATFORM_MPESA_SHORTCODE?.trim();
  const passkey = process.env.PLATFORM_MPESA_PASSKEY?.trim();
  if (!consumerKey || !consumerSecret || !businessShortCode || !passkey) return null;
  const environment: 'sandbox' | 'production' = process.env.PLATFORM_MPESA_ENVIRONMENT?.trim() === 'production' ? 'production' : 'sandbox';
  return { consumerKey, consumerSecret, businessShortCode, passkey, environment };
}

/** True once the Paybill's keys are set; until then M-Pesa goes through Paystack. */
export function isPlatformMpesaConfigured(): boolean {
  return platformMpesaConfig() !== null;
}

/** 'sandbox' or 'production' once configured, else null. */
export function platformMpesaEnvironment(): 'sandbox' | 'production' | null {
  return platformMpesaConfig()?.environment ?? null;
}

/** Workspace ids allowed to pay with sandbox keys (PLATFORM_MPESA_SANDBOX_ORGS, comma-separated). */
function sandboxOrgIds(): Set<string> {
  return new Set((process.env.PLATFORM_MPESA_SANDBOX_ORGS ?? '').split(',').map((id) => id.trim()).filter(Boolean));
}

/**
 * Whether this workspace pays by prompt from the Paybill. With sandbox keys a
 * test payment moves no money yet still extends the plan, so only the
 * workspaces listed for testing get it; everyone else stays on Paystack.
 */
export function isPlatformMpesaFor(organizationId: string | null | undefined): boolean {
  const config = platformMpesaConfig();
  if (!config) return false;
  if (config.environment === 'production') return true;
  return Boolean(organizationId && sandboxOrgIds().has(organizationId));
}

function platformClient(callbackUrl = `https://${ROOT_DOMAIN}/api/webhooks/platform-mpesa/unused`): MpesaClient | null {
  const config = platformMpesaConfig();
  return config ? createMpesaClient({ ...config, callbackUrl }) : null;
}

/** What the payer sees as "account no." on the prompt and their M-Pesa message: RT + 10 of the payment id. */
export function accountReferenceFor(paymentId: string): string {
  return `RT${paymentId.replace(/-/g, '').slice(0, 10).toUpperCase()}`;
}

export interface StartPlatformMpesaInput {
  organizationId: string;
  requestedBy: string | null;
  purpose: PlatformMpesaPurpose;
  /** Required for purpose 'plan'. */
  planId?: string | null;
  interval: Interval;
  phone: string;
}

/** Sends the prompt. Throws PlatformMpesaError for anything the payer can fix or should be told. */
export async function startPlatformMpesaPayment(input: StartPlatformMpesaInput): Promise<PlatformMpesaPayment> {
  if (!isPlatformMpesaFor(input.organizationId)) throw new PlatformMpesaError('M-Pesa payments are not set up yet. Pay by card for now.', 503, 'MPESA_NOT_CONFIGURED');
  const phone = normalizeKenyanPhone(input.phone);
  if (!phone) throw new PlatformMpesaError('Enter a Safaricom number like 0712 345 678.', 400, 'INVALID_PHONE');

  const amount = input.purpose === 'plan'
    ? await planAmount(input.organizationId, input.planId ?? null, input.interval)
    : await addonAmount(input.organizationId, input.interval);

  const callbackToken = randomBytes(24).toString('hex');
  const client = platformClient(`https://${ROOT_DOMAIN}/api/webhooks/platform-mpesa/${callbackToken}`);
  if (!client) throw new PlatformMpesaError('M-Pesa payments are not set up yet. Pay by card for now.', 503, 'MPESA_NOT_CONFIGURED');

  // The id is made here so the account reference can be saved with the row.
  const id = randomUUID();
  const { data: row, error } = await supabaseAdmin
    .from('PlatformMpesaPayment')
    .insert([{
      id,
      organizationId: input.organizationId,
      requestedBy: input.requestedBy,
      purpose: input.purpose,
      planId: input.purpose === 'plan' ? input.planId : null,
      billingInterval: input.interval,
      phone,
      amount,
      accountReference: accountReferenceFor(id),
      callbackToken,
    }])
    .select(SELECT)
    .single();
  if (error || !row) throw new Error(error?.message || 'Could not record the M-Pesa payment');
  const payment = row as PlatformMpesaPayment;

  const push = await client.initiateStkPush({
    phoneNumber: phone,
    amount,
    accountReference: payment.accountReference,
    transactionDescription: 'RoyalTrack',
  });
  if (!push.success || !push.checkoutRequestId) {
    await settle(payment.id, { status: 'failed', resultDesc: push.error || push.message || 'M-Pesa refused the request' });
    throw new PlatformMpesaError(push.error || push.message || 'M-Pesa couldn\'t send the prompt. Try again.', 502, 'STK_FAILED');
  }

  const { data: updated } = await supabaseAdmin
    .from('PlatformMpesaPayment')
    .update({ checkoutRequestId: push.checkoutRequestId, merchantRequestId: push.requestId ?? null, updatedAt: new Date().toISOString() })
    .eq('id', payment.id)
    .select(SELECT)
    .single();
  return (updated as PlatformMpesaPayment | null) ?? payment;
}

/** Whole KES for one period of the plan; refuses what checkout refuses. */
async function planAmount(organizationId: string, planId: string | null, interval: Interval): Promise<number> {
  if (!planId) throw new PlatformMpesaError('planId is required', 400);
  const [plan, organization] = await Promise.all([getPlanById(planId), getOrganizationById(organizationId)]);
  if (!plan || !plan.isActive) throw new PlatformMpesaError('Plan not found', 404);
  if (!organization) throw new PlatformMpesaError('Organization not found', 404);
  if (organization.paystackPlanCode && organization.billingStatus === 'active') {
    // Paying by M-Pesa as well would charge twice for the same period.
    throw new PlatformMpesaError('Your card already renews this plan automatically. Cancel the card subscription first to pay by M-Pesa instead.', 409, 'ALREADY_RENEWS');
  }
  return wholeShillings(interval === 'annually' ? plan.annualPriceKobo : plan.monthlyPriceKobo);
}

async function addonAmount(organizationId: string, interval: Interval): Promise<number> {
  const [price, addon] = await Promise.all([getAddonPrice(), readStoreAddon(organizationId)]);
  if (!price) throw new PlatformMpesaError('The online store is not on sale yet.', 503);
  if (addon?.paystackPlanCode && isAddonActive(addon)) {
    throw new PlatformMpesaError('Your card already renews the online store. Cancel it first to pay by M-Pesa instead.', 409, 'ALREADY_RENEWS');
  }
  return wholeShillings(interval === 'annually' ? price.annualPriceKobo : price.monthlyPriceKobo);
}

function wholeShillings(kobo: number): number {
  const amount = Math.ceil(Number(kobo) / 100);
  if (!Number.isFinite(amount) || amount < 1) throw new PlatformMpesaError('This price is not set up for payment yet. Contact us.', 503);
  return amount;
}

/**
 * The payment as the payer's screen sees it. A prompt that has gone quiet is
 * checked with Safaricom, then given up on. A paid one is applied if the
 * callback hasn't done it already.
 */
export async function getPlatformMpesaPayment(organizationId: string, id: string, now: number = Date.now()): Promise<PlatformMpesaPayment | null> {
  const { data } = await supabaseAdmin.from('PlatformMpesaPayment').select(SELECT).eq('id', id).eq('organizationId', organizationId).maybeSingle();
  let payment = data as PlatformMpesaPayment | null;
  if (!payment) return null;

  if (payment.status === 'pending') {
    const age = now - Date.parse(payment.createdAt);
    if (payment.checkoutRequestId && age >= QUERY_AFTER_MS) {
      const outcome = await queryOutcome(payment.checkoutRequestId);
      if (outcome) payment = (await settle(payment.id, outcome)) ?? payment;
    }
    if (payment.status === 'pending' && age >= EXPIRE_AFTER_MS) {
      payment = (await settle(payment.id, { status: 'failed', resultDesc: 'No answer from M-Pesa. Check your M-Pesa messages before trying again.' })) ?? payment;
    }
  }
  if (payment.status === 'success' && !payment.appliedAt) payment = (await applyPayment(payment)) ?? payment;
  return payment;
}

interface StkCallbackBody {
  Body?: {
    stkCallback?: {
      MerchantRequestID?: string;
      CheckoutRequestID?: string;
      ResultCode?: number | string;
      ResultDesc?: string;
      CallbackMetadata?: { Item?: { Name?: string; Value?: unknown }[] };
    };
  };
}

/** Applies Safaricom's result for one prompt. Returns false if the callback doesn't match an open payment. */
export async function handlePlatformMpesaCallback(callbackToken: string, body: StkCallbackBody): Promise<boolean> {
  const cb = body?.Body?.stkCallback;
  if (!cb?.CheckoutRequestID || cb.ResultCode === undefined) return false;

  const { data } = await supabaseAdmin
    .from('PlatformMpesaPayment')
    .select(SELECT)
    .eq('checkoutRequestId', cb.CheckoutRequestID)
    .eq('callbackToken', callbackToken)
    .maybeSingle();
  const row = data as PlatformMpesaPayment | null;
  if (!row) return false;

  const code = Number(cb.ResultCode);
  const items = cb.CallbackMetadata?.Item ?? [];
  const item = (name: string) => items.find((i) => i.Name === name)?.Value;
  const receipt = item('MpesaReceiptNumber');

  let settled: PlatformMpesaPayment | null = null;
  if (row.status === 'success') {
    // Confirmed earlier by asking Safaricom, which doesn't give the receipt number: fill it in now.
    if (code === 0 && !row.mpesaReceipt && typeof receipt === 'string') settled = await settle(row.id, { status: 'success', mpesaReceipt: receipt });
    settled = settled ?? row;
  } else if (row.status !== 'pending' && !(row.status === 'failed' && row.resultCode === null)) {
    // Settled already — except a prompt we stopped waiting for, which the late callback may still complete.
    return false;
  } else if (code === 0) {
    const paid = Number(item('Amount'));
    if (Number.isFinite(paid) && paid < row.amount) {
      logger.warn('[platform-mpesa] paid less than requested', { id: row.id, paid, requested: row.amount });
      await settle(row.id, { status: 'failed', resultCode: code, resultDesc: `Only KES ${paid} was paid` });
      return true;
    }
    settled = await settle(row.id, { status: 'success', resultCode: 0, resultDesc: cb.ResultDesc ?? 'Paid', mpesaReceipt: typeof receipt === 'string' ? receipt : null });
  } else {
    await settle(row.id, { status: code === CANCELLED_BY_USER ? 'cancelled' : 'failed', resultCode: code, resultDesc: cb.ResultDesc ?? 'Not paid' });
    return true;
  }
  if (settled?.status === 'success' && !settled.appliedAt) await applyPayment(settled);
  return true;
}

type Outcome = { status: PlatformMpesaStatus; resultCode?: number | null; resultDesc?: string | null; mpesaReceipt?: string | null };

async function settle(id: string, outcome: Outcome): Promise<PlatformMpesaPayment | null> {
  const { data } = await supabaseAdmin
    .from('PlatformMpesaPayment')
    .update({ ...outcome, updatedAt: new Date().toISOString() })
    .eq('id', id)
    .select(SELECT)
    .maybeSingle();
  return data as PlatformMpesaPayment | null;
}

/**
 * Extends the plan or add-on for a paid prompt, once: the first caller to set
 * appliedAt does it. If that fails the claim is released, so the next poll
 * tries again; the apply functions are idempotent per reference as well.
 */
async function applyPayment(payment: PlatformMpesaPayment): Promise<PlatformMpesaPayment | null> {
  const { data: claimed } = await supabaseAdmin
    .from('PlatformMpesaPayment')
    .update({ appliedAt: new Date().toISOString() })
    .eq('id', payment.id)
    .is('appliedAt', null)
    .select(SELECT)
    .maybeSingle();
  if (!claimed) return null; // someone else applied it
  const reference = `mpesa_${payment.id}`;
  try {
    if (payment.purpose === 'addon') {
      await applyStoreAddonPayment({ organizationId: payment.organizationId, interval: payment.billingInterval, reference, paystackPlanCode: null });
    } else {
      const plan = payment.planId ? await getPlanById(payment.planId) : null;
      if (!plan) throw new Error(`Plan ${payment.planId} not found`);
      await applySuccessfulSubscription({ organizationId: payment.organizationId, plan, interval: payment.billingInterval, reference, paystackPlanCode: null });
    }
    return claimed as PlatformMpesaPayment;
  } catch (err) {
    logger.error('[platform-mpesa] paid but not applied', { id: payment.id, organizationId: payment.organizationId, error: err instanceof Error ? err.message : String(err) });
    await supabaseAdmin.from('PlatformMpesaPayment').update({ appliedAt: null }).eq('id', payment.id);
    return null;
  }
}

/** Safaricom's own answer for a prompt; null while it's still waiting on the customer. */
async function queryOutcome(checkoutRequestId: string): Promise<Outcome | null> {
  const client = platformClient();
  if (!client) return null;
  try {
    const res = await client.queryTransactionStatus(checkoutRequestId);
    if (res.ResultCode === undefined || res.ResultCode === null) return null;
    const code = Number(res.ResultCode);
    const desc = typeof res.ResultDesc === 'string' ? res.ResultDesc : null;
    // The query doesn't carry the receipt number; the callback fills it in if it still arrives.
    if (code === 0) return { status: 'success', resultCode: 0, resultDesc: desc ?? 'Paid' };
    return { status: code === CANCELLED_BY_USER ? 'cancelled' : 'failed', resultCode: code, resultDesc: desc };
  } catch {
    return null; // "still being processed" comes back as an error; keep waiting
  }
}

export interface PlatformMpesaPaymentRow extends PlatformMpesaPayment {
  organizationName: string | null;
}

/** The latest prompts across every workspace, for the /platform console. */
export async function listPlatformMpesaPayments(limit = 50): Promise<PlatformMpesaPaymentRow[]> {
  const { data, error } = await supabaseAdmin
    .from('PlatformMpesaPayment')
    .select(SELECT)
    .order('createdAt', { ascending: false })
    .limit(Math.min(Math.max(limit, 1), 200));
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as PlatformMpesaPayment[];
  const orgIds = [...new Set(rows.map((r) => r.organizationId))];
  const names = new Map<string, string>();
  if (orgIds.length) {
    const { data: orgs } = await supabaseAdmin.from('Organization').select('id, name').in('id', orgIds);
    for (const o of (orgs ?? []) as { id: string; name: string }[]) names.set(o.id, o.name);
  }
  return rows.map((r) => ({ ...r, organizationName: names.get(r.organizationId) ?? null }));
}

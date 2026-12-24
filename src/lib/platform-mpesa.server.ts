import 'server-only';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { supabaseAdmin } from './supabase-client';
import { createMpesaClient, type MpesaClient } from './mpesa';
import { normalizeKenyanPhone } from './mpesa-payments.server';
import { getPlanById } from './billing-plans.server';
import { applySuccessfulSubscription } from './billing.server';
import { getOrganizationById } from './organizations.server';
import { applyStoreAddonPayment, getAddonPrice, isAddonActive, readStoreAddon } from './store-addon.server';
import { ROOT_DOMAIN } from './tenant';
import { sendEmail } from './email/smtp-client';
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
//
// A payer can also pay from their own M-Pesa menu (channel 'paybill'): they
// get the Paybill number, an account number and the amount, and Safaricom's
// C2B confirmation for that account number settles the row. C2B confirmations
// all go to one URL, guarded by PLATFORM_MPESA_C2B_TOKEN in its path.
// Until Safaricom enables C2B on the Paybill (no token set), the payer types
// the M-Pesa code from their SMS and a super admin confirms it on /platform
// against the Paybill statement.

export type PlatformMpesaPurpose = 'plan' | 'addon';
export type PlatformMpesaStatus = 'pending' | 'success' | 'failed' | 'cancelled';
export type PlatformMpesaChannel = 'stk' | 'paybill';
type Interval = 'monthly' | 'annually';

export interface PlatformMpesaPayment {
  id: string;
  organizationId: string;
  purpose: PlatformMpesaPurpose;
  channel: PlatformMpesaChannel;
  planId: string | null;
  billingInterval: Interval;
  /** Null for a Paybill payment: there is no prompt, and C2B doesn't give the full number. */
  phone: string | null;
  amount: number;
  /** What M-Pesa received for a Paybill payment, across every payment to its account no. */
  paidAmount: number | null;
  /** The M-Pesa code the payer typed for a Paybill payment, waiting for a super admin to confirm it. */
  submittedReceipt: string | null;
  submittedAt: string | null;
  accountReference: string;
  status: PlatformMpesaStatus;
  resultCode: number | null;
  resultDesc: string | null;
  mpesaReceipt: string | null;
  checkoutRequestId: string | null;
  appliedAt: string | null;
  createdAt: string;
}

const SELECT = 'id, organizationId, purpose, channel, planId, billingInterval, phone, amount, paidAmount, submittedReceipt, submittedAt, accountReference, status, resultCode, resultDesc, mpesaReceipt, checkoutRequestId, appliedAt, createdAt';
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

/** The number payers enter as "Business no." when paying from their own M-Pesa menu. */
export function platformPaybillNumber(): string | null {
  return platformMpesaConfig()?.businessShortCode ?? null;
}

function c2bToken(): string | null {
  return process.env.PLATFORM_MPESA_C2B_TOKEN?.trim() || null;
}

/**
 * True once the Paybill keys and the C2B token are both set, so Safaricom
 * confirms Paybill payments by itself. Without it, they're confirmed by hand.
 */
export function isPlatformPaybillConfigured(): boolean {
  return isPlatformMpesaConfigured() && c2bToken() !== null;
}

/**
 * Whether this workspace can pay from its own M-Pesa menu. Wherever the
 * prompt works the Paybill does too: C2B confirms it if set up, otherwise
 * the payer's M-Pesa code is confirmed by a super admin.
 */
export function isPlatformPaybillFor(organizationId: string | null | undefined): boolean {
  return isPlatformMpesaFor(organizationId);
}

/** Constant-time check of the token in a C2B URL. */
export function isValidC2BToken(token: string): boolean {
  const expected = c2bToken();
  if (!expected) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Registers the C2B URLs for the Paybill with Safaricom (super_admin, once per short code). */
export async function registerPaybillUrls(): Promise<{ confirmationUrl: string; validationUrl: string; response: Record<string, unknown> }> {
  const token = c2bToken();
  const client = platformClient();
  if (!token || !client) throw new PlatformMpesaError('Set PLATFORM_MPESA_* and PLATFORM_MPESA_C2B_TOKEN on the server first.', 503, 'MPESA_NOT_CONFIGURED');
  // No "mpesa" in these paths: Safaricom refuses to register such URLs.
  const confirmationUrl = `https://${ROOT_DOMAIN}/api/webhooks/paybill/confirm/${token}`;
  const validationUrl = `https://${ROOT_DOMAIN}/api/webhooks/paybill/validate/${token}`;
  const response = await client.registerC2BUrls({ confirmationUrl, validationUrl });
  return { confirmationUrl, validationUrl, response };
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
  /** 'stk' (default) sends a prompt to `phone`; 'paybill' gives an account no. to pay from the payer's own M-Pesa menu. */
  channel?: PlatformMpesaChannel;
  /** Required for channel 'stk'. */
  phone?: string | null;
}

/**
 * Sends the prompt, or for channel 'paybill' records what to pay and returns
 * the account no. Throws PlatformMpesaError for anything the payer can fix or
 * should be told.
 */
export async function startPlatformMpesaPayment(input: StartPlatformMpesaInput): Promise<PlatformMpesaPayment> {
  if (!isPlatformMpesaFor(input.organizationId)) throw new PlatformMpesaError('M-Pesa payments are not set up yet. Pay by card for now.', 503, 'MPESA_NOT_CONFIGURED');
  if (input.channel === 'paybill') return startPaybillPayment(input);
  const phone = normalizeKenyanPhone(input.phone ?? '');
  if (!phone) throw new PlatformMpesaError('Enter a Safaricom number like 0712 345 678.', 400, 'INVALID_PHONE');

  const amount = await amountFor(input);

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

/**
 * A Paybill payment for this period. Opening the details again gives the same
 * account no. while it is unpaid, so a payer who already typed it in doesn't
 * end up paying to a stale one.
 */
async function startPaybillPayment(input: StartPlatformMpesaInput): Promise<PlatformMpesaPayment> {
  const amount = await amountFor(input);
  const planId = input.purpose === 'plan' ? input.planId ?? null : null;

  let open = supabaseAdmin
    .from('PlatformMpesaPayment')
    .select(SELECT)
    .eq('organizationId', input.organizationId)
    .eq('channel', 'paybill')
    .eq('status', 'pending')
    .eq('purpose', input.purpose)
    .eq('billingInterval', input.interval)
    .eq('amount', amount);
  open = planId ? open.eq('planId', planId) : open.is('planId', null);
  const { data: existing } = await open.order('createdAt', { ascending: false }).limit(1).maybeSingle();
  if (existing) return existing as PlatformMpesaPayment;

  const id = randomUUID();
  const { data: row, error } = await supabaseAdmin
    .from('PlatformMpesaPayment')
    .insert([{
      id,
      organizationId: input.organizationId,
      requestedBy: input.requestedBy,
      purpose: input.purpose,
      channel: 'paybill',
      planId,
      billingInterval: input.interval,
      phone: null,
      amount,
      accountReference: accountReferenceFor(id),
      // Unused (C2B has one URL for all payments), but the column is required.
      callbackToken: randomBytes(24).toString('hex'),
    }])
    .select(SELECT)
    .single();
  if (error || !row) throw new Error(error?.message || 'Could not record the M-Pesa payment');
  return row as PlatformMpesaPayment;
}

function amountFor(input: StartPlatformMpesaInput): Promise<number> {
  return input.purpose === 'plan'
    ? planAmount(input.organizationId, input.planId ?? null, input.interval)
    : addonAmount(input.organizationId, input.interval);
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
    // A Paybill payment waits for the payer however long they take.
    if (payment.status === 'pending' && payment.channel !== 'paybill' && age >= EXPIRE_AFTER_MS) {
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

/** An M-Pesa transaction code as it appears in the SMS: ten letters and digits. */
export function normalizeMpesaCode(code: string | null | undefined): string | null {
  const c = (code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return /^[A-Z0-9]{10}$/.test(c) ? c : null;
}

/**
 * The payer says they paid to the Paybill and gives the M-Pesa code from
 * their SMS. The payment stays pending until a super admin confirms it (or
 * C2B does); super admins are emailed to check it.
 */
export async function submitPaybillReceipt(organizationId: string, id: string, code: string): Promise<PlatformMpesaPayment> {
  const receipt = normalizeMpesaCode(code);
  if (!receipt) throw new PlatformMpesaError('Enter the 10-character M-Pesa code from your SMS, like TLK1ABC234.', 400, 'INVALID_CODE');
  const { data } = await supabaseAdmin.from('PlatformMpesaPayment').select(SELECT).eq('id', id).eq('organizationId', organizationId).maybeSingle();
  const row = data as PlatformMpesaPayment | null;
  if (!row) throw new PlatformMpesaError('Payment not found', 404);
  if (row.status === 'success') return row;
  if (row.channel !== 'paybill' || row.status !== 'pending') throw new PlatformMpesaError('This payment is closed. Start a new one.', 409, 'NOT_OPEN');

  const { data: used } = await supabaseAdmin
    .from('PlatformMpesaPayment')
    .select('id')
    .or(`submittedReceipt.eq.${receipt},mpesaReceipt.eq.${receipt}`)
    .neq('id', row.id)
    .limit(1);
  if ((used as unknown[] | null)?.length) throw new PlatformMpesaError('That M-Pesa code has already been used for another payment.', 409, 'CODE_USED');

  const { data: updated, error } = await supabaseAdmin
    .from('PlatformMpesaPayment')
    .update({ submittedReceipt: receipt, submittedAt: new Date().toISOString(), resultDesc: `We got M-Pesa code ${receipt} and are checking it.`, updatedAt: new Date().toISOString() })
    .eq('id', row.id)
    .select(SELECT)
    .single();
  if (error || !updated) {
    // The unique index caught a code used at the same moment.
    throw new PlatformMpesaError('That M-Pesa code has already been used for another payment.', 409, 'CODE_USED');
  }
  await emailSuperAdmins(updated as PlatformMpesaPayment).catch((err) => logger.warn('[platform-mpesa] could not email super admins', { error: err instanceof Error ? err.message : String(err) }));
  return updated as PlatformMpesaPayment;
}

async function emailSuperAdmins(payment: PlatformMpesaPayment): Promise<void> {
  const [{ data: admins }, organization] = await Promise.all([
    supabaseAdmin.from('User').select('email').eq('role', 'super_admin'),
    getOrganizationById(payment.organizationId),
  ]);
  const emails = ((admins ?? []) as { email?: string | null }[]).map((u) => u.email).filter((e): e is string => Boolean(e));
  const what = `${payment.purpose === 'plan' ? 'plan' : 'online store'}, one ${payment.billingInterval === 'annually' ? 'year' : 'month'}`;
  const summary = `${organization?.name ?? 'A workspace'} says it paid KES ${payment.amount.toLocaleString('en-KE')} to the Paybill (${what}), account no. ${payment.accountReference}, M-Pesa code ${payment.submittedReceipt}.`;
  const link = `https://${ROOT_DOMAIN}/platform`;
  for (const to of emails) {
    await sendEmail({
      to,
      subject: `Confirm M-Pesa ${payment.submittedReceipt} · KES ${payment.amount.toLocaleString('en-KE')}`,
      html: `
        <div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
          <h2>An M-Pesa payment needs confirming</h2>
          <p>${summary}</p>
          <p>Check it on the Paybill statement, then confirm or reject it under <a href="${link}">Platform → M-Pesa payments</a>. The plan is extended only once you confirm.</p>
        </div>`.trim(),
      text: `${summary} Check it on the Paybill statement, then confirm or reject it at ${link} (M-Pesa payments).`,
    });
  }
}

/**
 * A super admin's verdict on a Paybill payment: 'confirm' extends the plan or
 * add-on (once), 'reject' closes it with a reason. [receipt] lets them confirm
 * money seen on the statement before the payer typed the code. The payer is
 * emailed either way.
 */
export async function reviewPaybillPayment(input: { id: string; reviewedBy: string | null; action: 'confirm' | 'reject'; receipt?: string | null; reason?: string | null }): Promise<PlatformMpesaPayment> {
  const { data } = await supabaseAdmin.from('PlatformMpesaPayment').select(SELECT).eq('id', input.id).maybeSingle();
  const row = data as PlatformMpesaPayment | null;
  if (!row) throw new PlatformMpesaError('Payment not found', 404);
  if (row.channel !== 'paybill') throw new PlatformMpesaError('Only Paybill payments are confirmed by hand.', 409);
  if (row.status === 'success') throw new PlatformMpesaError('Already paid.', 409, 'ALREADY_PAID');

  if (input.action === 'reject') {
    const reason = input.reason?.trim() || 'We could not find this payment on our Paybill statement.';
    const settled = await settle(row.id, { status: 'failed', resultDesc: reason, confirmedBy: input.reviewedBy });
    await emailPayer(row, false, reason).catch(() => {});
    return settled ?? row;
  }

  const receipt = normalizeMpesaCode(input.receipt) ?? row.submittedReceipt;
  if (!receipt) throw new PlatformMpesaError('Enter the M-Pesa code from the Paybill statement.', 400, 'INVALID_CODE');
  const settled = await settle(row.id, { status: 'success', resultCode: 0, resultDesc: 'Paid to the Paybill (confirmed)', mpesaReceipt: receipt, paidAmount: row.amount, confirmedBy: input.reviewedBy });
  if (!settled) throw new Error('Could not update the payment');
  let applied = settled.appliedAt ? settled : await applyPayment(settled);
  if (!applied) {
    // Null also means someone else applied it at the same moment.
    const { data: again } = await supabaseAdmin.from('PlatformMpesaPayment').select(SELECT).eq('id', row.id).maybeSingle();
    applied = (again as PlatformMpesaPayment | null)?.appliedAt ? (again as PlatformMpesaPayment) : null;
  }
  if (!applied) throw new PlatformMpesaError('Marked paid, but extending the plan failed. Open the payment again to retry.', 500, 'NOT_APPLIED');
  await emailPayer(applied, true).catch(() => {});
  return applied;
}

async function emailPayer(payment: PlatformMpesaPayment, paid: boolean, reason?: string): Promise<void> {
  const { data } = await supabaseAdmin.from('PlatformMpesaPayment').select('requestedBy').eq('id', payment.id).maybeSingle();
  const userId = (data as { requestedBy?: string | null } | null)?.requestedBy;
  if (!userId) return;
  const { data: user } = await supabaseAdmin.from('User').select('email, name').eq('id', userId).maybeSingle();
  const to = (user as { email?: string | null } | null)?.email;
  if (!to) return;
  const what = payment.purpose === 'plan' ? 'your RoyalTrack plan' : 'your online store';
  const subject = paid ? `Payment received · KES ${payment.amount.toLocaleString('en-KE')}` : 'We could not confirm your M-Pesa payment';
  const body = paid
    ? `We've received KES ${payment.amount.toLocaleString('en-KE')} (M-Pesa ${payment.mpesaReceipt}) for ${what}. It's active now. Thank you!`
    : `We couldn't confirm your payment for ${what} (account no. ${payment.accountReference}): ${reason} If you did pay, reply with your M-Pesa SMS and we'll sort it out.`;
  await sendEmail({
    to,
    subject,
    html: `<div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;"><h2>${subject}</h2><p>${body}</p></div>`,
    text: body,
  });
}

/** Safaricom's C2B confirmation/validation body for a payment to the Paybill. */
export interface C2BBody {
  TransactionType?: string;
  TransID?: string;
  TransTime?: string;
  TransAmount?: string | number;
  BusinessShortCode?: string;
  BillRefNumber?: string;
  MSISDN?: string;
  FirstName?: string;
  MiddleName?: string;
  LastName?: string;
}

/** What the payer typed as "Account no.", the way we store it: RT0B6F4E7A11. */
export function normalizeAccountNumber(ref: string | null | undefined): string {
  return (ref ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

const OUR_REFERENCE = /^RT[0-9A-F]{10}$/;

async function findByAccountNumber(ref: string): Promise<PlatformMpesaPayment | null> {
  if (!OUR_REFERENCE.test(ref)) return null;
  const { data } = await supabaseAdmin.from('PlatformMpesaPayment').select(SELECT).eq('accountReference', ref).maybeSingle();
  return data as PlatformMpesaPayment | null;
}

/**
 * Safaricom asks before completing a Paybill payment (only if they've turned
 * on validation for the short code). An account no. that looks like ours but
 * isn't open, or too little for it, is refused so the money doesn't sit
 * unmatched. Anything else paid to the Paybill goes through.
 */
export async function validatePaybillPayment(body: C2BBody): Promise<{ ResultCode: string; ResultDesc: string }> {
  const accept = { ResultCode: '0', ResultDesc: 'Accepted' };
  const ref = normalizeAccountNumber(body.BillRefNumber);
  if (!OUR_REFERENCE.test(ref)) return accept;
  const row = await findByAccountNumber(ref);
  if (!row || row.status === 'success') return { ResultCode: 'C2B00012', ResultDesc: 'Rejected' }; // invalid account number
  if ((row.paidAmount ?? 0) + Number(body.TransAmount) < row.amount) return { ResultCode: 'C2B00013', ResultDesc: 'Rejected' }; // invalid amount
  return accept;
}

/**
 * Safaricom's confirmation of a payment to the Paybill. Recorded once per
 * M-Pesa receipt; a payment for an open account no. settles it, and the plan
 * or add-on is extended once the total paid covers the amount. Anything else
 * is kept with a note for the /platform console.
 */
export async function handlePaybillConfirmation(body: C2BBody): Promise<'applied' | 'recorded' | 'duplicate' | 'ignored'> {
  const transId = typeof body.TransID === 'string' ? body.TransID.trim() : '';
  const paid = Math.floor(Number(body.TransAmount));
  if (!transId || !Number.isFinite(paid)) return 'ignored';
  const ref = normalizeAccountNumber(body.BillRefNumber);
  const payerName = [body.FirstName, body.MiddleName, body.LastName].filter(Boolean).join(' ').trim() || null;

  const { data: recorded } = await supabaseAdmin
    .from('PlatformMpesaC2B')
    .upsert([{ transId, billRefNumber: ref || null, amount: paid, msisdn: body.MSISDN ?? null, payerName, transTime: body.TransTime ?? null, raw: body }], { onConflict: 'transId', ignoreDuplicates: true })
    .select('id');
  const c2bId = (recorded as { id: string }[] | null)?.[0]?.id;
  if (!c2bId) return 'duplicate'; // Safaricom sent this receipt before

  const note = async (text: string | null, paymentId: string | null = null) => {
    await supabaseAdmin.from('PlatformMpesaC2B').update({ note: text, paymentId }).eq('id', c2bId);
  };

  const row = await findByAccountNumber(ref);
  if (!row) {
    if (OUR_REFERENCE.test(ref)) logger.warn('[platform-mpesa] Paybill payment for an unknown account no.', { ref, transId, paid });
    await note(OUR_REFERENCE.test(ref) ? 'No payment has this account no.' : 'Not a RoyalTrack account no.');
    return 'recorded';
  }

  if (row.status === 'success') {
    // A prompt payment also reports here; it's the same money if the receipt
    // matches, or if the prompt was confirmed by asking Safaricom (no receipt).
    if (row.mpesaReceipt === transId || (!row.mpesaReceipt && row.channel === 'stk')) {
      if (!row.mpesaReceipt) await settle(row.id, { status: 'success', mpesaReceipt: transId });
      await note(null, row.id);
      return 'recorded';
    }
    logger.warn('[platform-mpesa] second Paybill payment for a paid account no.', { ref, transId, paid });
    await note(`Already paid (${row.mpesaReceipt ?? 'earlier'}); this is a second payment`, row.id);
    return 'recorded';
  }

  const total = (row.paidAmount ?? 0) + paid;
  if (total < row.amount) {
    await settle(row.id, { status: 'pending', paidAmount: total, mpesaReceipt: transId, resultDesc: `KES ${total.toLocaleString('en-KE')} of ${row.amount.toLocaleString('en-KE')} received. Pay the remaining KES ${(row.amount - total).toLocaleString('en-KE')} to the same account no.` });
    await note(`Part payment: KES ${total} of ${row.amount}`, row.id);
    return 'recorded';
  }
  const settled = await settle(row.id, { status: 'success', resultCode: 0, resultDesc: 'Paid to the Paybill', paidAmount: total, mpesaReceipt: transId });
  await note(null, row.id);
  if (settled && !settled.appliedAt) await applyPayment(settled);
  return 'applied';
}

type Outcome = { status: PlatformMpesaStatus; resultCode?: number | null; resultDesc?: string | null; mpesaReceipt?: string | null; paidAmount?: number | null; confirmedBy?: string | null };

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

export interface UnappliedPaybillPayment {
  id: string;
  transId: string;
  billRefNumber: string | null;
  amount: number;
  payerName: string | null;
  note: string | null;
  createdAt: string;
}

/** Money paid to the Paybill that didn't extend anything, for the /platform console. */
export async function listUnappliedPaybillPayments(limit = 50): Promise<UnappliedPaybillPayment[]> {
  const { data, error } = await supabaseAdmin
    .from('PlatformMpesaC2B')
    .select('id, transId, billRefNumber, amount, payerName, note, createdAt')
    .not('note', 'is', null)
    .order('createdAt', { ascending: false })
    .limit(Math.min(Math.max(limit, 1), 200));
  if (error) throw new Error(error.message);
  return (data ?? []) as UnappliedPaybillPayment[];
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

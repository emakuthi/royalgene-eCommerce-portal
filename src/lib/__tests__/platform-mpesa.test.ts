import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const { state, client, applySuccessfulSubscription, applyStoreAddonPayment, getPlanById, getOrganizationById, getAddonPrice, readStoreAddon } = vi.hoisted(() => ({
  state: {
    row: null as Record<string, unknown> | null,
    inserted: null as Record<string, unknown> | null,
    updates: [] as Record<string, unknown>[],
    c2b: [] as Record<string, unknown>[],
    /** What a lookup by M-Pesa code (.or()) finds in other payments. */
    codeUsedBy: [] as Record<string, unknown>[],
    emails: [] as { to: string; subject: string }[],
    users: [] as Record<string, unknown>[],
  },
  client: { initiateStkPush: vi.fn(), queryTransactionStatus: vi.fn(), registerC2BUrls: vi.fn() },
  applySuccessfulSubscription: vi.fn(async () => {}),
  applyStoreAddonPayment: vi.fn(async () => {}),
  getPlanById: vi.fn(),
  getOrganizationById: vi.fn(),
  getAddonPrice: vi.fn(),
  readStoreAddon: vi.fn(),
}));

// One PlatformMpesaPayment row. An update guarded by .is('appliedAt', null)
// matches nothing once appliedAt is set, as in Postgres.
vi.mock('../supabase-client', () => {
  const chain = (): Record<string, unknown> => {
    let patch: Record<string, unknown> | null = null;
    let guardUnapplied = false;
    let codeLookup = false;
    let table = '';
    const result = () => {
      if (codeLookup) return { data: state.codeUsedBy, error: null };
      if (table === 'User') return { data: state.users, error: null };
      if (state.inserted && !state.row) state.row = { status: 'pending', resultCode: null, mpesaReceipt: null, appliedAt: null, checkoutRequestId: null, createdAt: new Date().toISOString(), ...state.inserted };
      if (patch) {
        if (guardUnapplied && state.row?.appliedAt) return { data: null, error: null };
        state.updates.push(patch);
        state.row = { ...state.row, ...patch };
      }
      return { data: state.row, error: null };
    };
    const c: Record<string, unknown> = {
      select: () => c,
      eq: () => c,
      order: () => c,
      limit: () => c,
      neq: () => c,
      or: () => { codeLookup = true; return c; },
      is: (col: string, v: unknown) => { if (col === 'appliedAt' && v === null) guardUnapplied = true; return c; },
      insert: (rows: Record<string, unknown>[]) => { state.inserted = rows[0]; return c; },
      update: (p: Record<string, unknown>) => { patch = p; return c; },
      maybeSingle: async () => (table === 'User' ? { data: state.users[0] ?? null, error: null } : result()),
      single: async () => result(),
      then: (resolve: (v: unknown) => void) => resolve(result()),
    };
    c.__setTable = (t: string) => { table = t; return c; };
    return c;
  };
  // PlatformMpesaC2B rows, unique by transId like the table.
  const c2bChain = (): Record<string, unknown> => {
    let id: string | null = null;
    let patch: Record<string, unknown> | null = null;
    let rows: Record<string, unknown>[] = [];
    const c: Record<string, unknown> = {
      upsert: (input: Record<string, unknown>[]) => {
        const row = input[0];
        if (!state.c2b.some((r) => r.transId === row.transId)) {
          const created = { id: `c2b-${state.c2b.length + 1}`, note: null, paymentId: null, ...row };
          state.c2b.push(created);
          rows = [{ id: created.id }];
        }
        return c;
      },
      update: (p: Record<string, unknown>) => { patch = p; return c; },
      select: () => c,
      eq: (_col: string, v: string) => { id = v; return c; },
      then: (resolve: (v: unknown) => void) => {
        if (patch) state.c2b = state.c2b.map((r) => (r.id === id ? { ...r, ...patch } : r));
        resolve({ data: rows, error: null });
      },
    };
    return c;
  };
  return { supabaseAdmin: { from: (table: string) => (table === 'PlatformMpesaC2B' ? c2bChain() : (chain().__setTable as (t: string) => Record<string, unknown>)(table)) } };
});
vi.mock('../mpesa', () => ({ createMpesaClient: () => client }));
vi.mock('../billing-plans.server', () => ({ getPlanById }));
vi.mock('../billing.server', () => ({ applySuccessfulSubscription }));
vi.mock('../organizations.server', () => ({ getOrganizationById }));
vi.mock('../store-addon.server', () => ({
  applyStoreAddonPayment,
  getAddonPrice,
  readStoreAddon,
  isAddonActive: (a: { paidThrough?: string | null } | null) => Boolean(a?.paidThrough && Date.parse(a.paidThrough) > Date.now()),
}));
vi.mock('../integrations/tenant-integration-config.server', () => ({ getMpesaConfigSummary: vi.fn() }));
vi.mock('../tenant', () => ({ ROOT_DOMAIN: 'royaltrack.test' }));
vi.mock('../email/smtp-client', () => ({ sendEmail: vi.fn(async (e: { to: string; subject: string }) => { state.emails.push({ to: e.to, subject: e.subject }); return { ok: true }; }) }));
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import {
  accountReferenceFor,
  getPlatformMpesaPayment,
  handlePaybillConfirmation,
  handlePlatformMpesaCallback,
  isPlatformPaybillFor,
  isValidC2BToken,
  normalizeAccountNumber,
  normalizeMpesaCode,
  registerPaybillUrls,
  reviewPaybillPayment,
  submitPaybillReceipt,
  isPlatformMpesaConfigured,
  isPlatformMpesaFor,
  startPlatformMpesaPayment,
  validatePaybillPayment,
} from '../platform-mpesa.server';

const PLAN = { id: 'plan-pro', name: 'Professional', tier: 'professional', isActive: true, monthlyPriceKobo: 150000, annualPriceKobo: 1500000 };
const ENV = {
  PLATFORM_MPESA_CONSUMER_KEY: 'ck',
  PLATFORM_MPESA_CONSUMER_SECRET: 'cs',
  PLATFORM_MPESA_SHORTCODE: '600000',
  PLATFORM_MPESA_PASSKEY: 'pk',
  PLATFORM_MPESA_SANDBOX_ORGS: 'org-1, org-test',
  PLATFORM_MPESA_C2B_TOKEN: 'c2b-secret-token',
};

const callback = (code: number, items: { Name: string; Value: unknown }[] = []) => ({
  Body: { stkCallback: { MerchantRequestID: 'm-1', CheckoutRequestID: 'ws_CO_1', ResultCode: code, ResultDesc: 'desc', CallbackMetadata: { Item: items } } },
});
const paid = (amount = 1500) => callback(0, [{ Name: 'Amount', Value: amount }, { Name: 'MpesaReceiptNumber', Value: 'TLK1ABC234' }]);

const pendingRow = (over: Record<string, unknown> = {}) => ({
  id: '0b6f4e7a-1111-2222-3333-444455556666',
  organizationId: 'org-1',
  purpose: 'plan',
  planId: 'plan-pro',
  billingInterval: 'monthly',
  channel: 'stk',
  phone: '254712345678',
  amount: 1500,
  paidAmount: null,
  accountReference: 'RT0B6F4E7A11',
  status: 'pending',
  resultCode: null,
  resultDesc: null,
  mpesaReceipt: null,
  checkoutRequestId: 'ws_CO_1',
  appliedAt: null,
  createdAt: new Date().toISOString(),
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  state.row = null;
  state.inserted = null;
  state.updates = [];
  state.c2b = [];
  state.codeUsedBy = [];
  state.emails = [];
  state.users = [];
  getPlanById.mockResolvedValue(PLAN);
  getOrganizationById.mockResolvedValue({ id: 'org-1', paystackPlanCode: null, billingStatus: 'trialing' });
  getAddonPrice.mockResolvedValue({ monthlyPriceKobo: 100000, annualPriceKobo: 1000000, currency: 'KES' });
  readStoreAddon.mockResolvedValue(null);
  client.initiateStkPush.mockResolvedValue({ success: true, checkoutRequestId: 'ws_CO_1', requestId: 'm-1' });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('configuration', () => {
  it('is off until every Paybill key is set', () => {
    expect(isPlatformMpesaConfigured()).toBe(true);
    vi.stubEnv('PLATFORM_MPESA_PASSKEY', '');
    expect(isPlatformMpesaConfigured()).toBe(false);
  });

  it('with sandbox keys, only the listed test workspaces get the prompt', async () => {
    expect(isPlatformMpesaFor('org-1')).toBe(true);
    expect(isPlatformMpesaFor('org-test')).toBe(true);
    expect(isPlatformMpesaFor('org-customer')).toBe(false);
    await expect(startPlatformMpesaPayment({ organizationId: 'org-customer', requestedBy: 'u-9', purpose: 'plan', planId: 'plan-pro', interval: 'monthly', phone: '0712345678' }))
      .rejects.toMatchObject({ code: 'MPESA_NOT_CONFIGURED' });
    expect(client.initiateStkPush).not.toHaveBeenCalled();
  });

  it('with production keys, every workspace gets the prompt', () => {
    vi.stubEnv('PLATFORM_MPESA_ENVIRONMENT', 'production');
    vi.stubEnv('PLATFORM_MPESA_SANDBOX_ORGS', '');
    expect(isPlatformMpesaFor('org-customer')).toBe(true);
  });

  it('refuses to send a prompt without the keys', async () => {
    vi.stubEnv('PLATFORM_MPESA_SHORTCODE', '');
    await expect(startPlatformMpesaPayment({ organizationId: 'org-1', requestedBy: 'u-1', purpose: 'plan', planId: 'plan-pro', interval: 'monthly', phone: '0712345678' }))
      .rejects.toMatchObject({ code: 'MPESA_NOT_CONFIGURED', status: 503 });
  });
});

describe('accountReferenceFor', () => {
  it('is RT plus ten characters of the payment id, within M-Pesa\'s 12', () => {
    expect(accountReferenceFor('0b6f4e7a-1111-2222-3333-444455556666')).toBe('RT0B6F4E7A11');
  });
});

describe('startPlatformMpesaPayment', () => {
  it('prompts for one month of the plan in whole shillings from the Paybill', async () => {
    const payment = await startPlatformMpesaPayment({ organizationId: 'org-1', requestedBy: 'u-1', purpose: 'plan', planId: 'plan-pro', interval: 'monthly', phone: '0712 345 678' });
    expect(state.inserted).toMatchObject({ organizationId: 'org-1', purpose: 'plan', planId: 'plan-pro', billingInterval: 'monthly', phone: '254712345678', amount: 1500 });
    expect(state.inserted?.accountReference).toMatch(/^RT[0-9A-F]{10}$/);
    expect(client.initiateStkPush).toHaveBeenCalledWith(expect.objectContaining({ phoneNumber: '254712345678', amount: 1500, accountReference: state.inserted?.accountReference }));
    expect(payment.checkoutRequestId).toBe('ws_CO_1');
  });

  it('charges the yearly price for a year, and the add-on its own price', async () => {
    await startPlatformMpesaPayment({ organizationId: 'org-1', requestedBy: 'u-1', purpose: 'plan', planId: 'plan-pro', interval: 'annually', phone: '0712345678' });
    expect(state.inserted?.amount).toBe(15000);
    state.row = null;
    await startPlatformMpesaPayment({ organizationId: 'org-1', requestedBy: 'u-1', purpose: 'addon', interval: 'monthly', phone: '0712345678' });
    expect(state.inserted).toMatchObject({ purpose: 'addon', planId: null, amount: 1000 });
  });

  it('rejects a number that is not a Kenyan mobile', async () => {
    await expect(startPlatformMpesaPayment({ organizationId: 'org-1', requestedBy: 'u-1', purpose: 'plan', planId: 'plan-pro', interval: 'monthly', phone: '12345' }))
      .rejects.toMatchObject({ code: 'INVALID_PHONE' });
    expect(client.initiateStkPush).not.toHaveBeenCalled();
  });

  it('refuses while a card already renews the plan or the add-on, so nobody pays twice', async () => {
    getOrganizationById.mockResolvedValue({ id: 'org-1', paystackPlanCode: 'PLN_x', billingStatus: 'active' });
    await expect(startPlatformMpesaPayment({ organizationId: 'org-1', requestedBy: 'u-1', purpose: 'plan', planId: 'plan-pro', interval: 'monthly', phone: '0712345678' }))
      .rejects.toMatchObject({ code: 'ALREADY_RENEWS', status: 409 });
    readStoreAddon.mockResolvedValue({ paystackPlanCode: 'PLN_y', paidThrough: new Date(Date.now() + 86_400_000).toISOString() });
    await expect(startPlatformMpesaPayment({ organizationId: 'org-1', requestedBy: 'u-1', purpose: 'addon', interval: 'monthly', phone: '0712345678' }))
      .rejects.toMatchObject({ code: 'ALREADY_RENEWS' });
  });

  it('marks the payment failed when M-Pesa won\'t send the prompt', async () => {
    client.initiateStkPush.mockResolvedValue({ success: false, error: 'Invalid Access Token' });
    await expect(startPlatformMpesaPayment({ organizationId: 'org-1', requestedBy: 'u-1', purpose: 'plan', planId: 'plan-pro', interval: 'monthly', phone: '0712345678' }))
      .rejects.toMatchObject({ code: 'STK_FAILED' });
    expect(state.updates.at(-1)).toMatchObject({ status: 'failed' });
  });
});

describe('handlePlatformMpesaCallback', () => {
  it('a paid prompt extends the plan once, with no Paystack plan code', async () => {
    state.row = pendingRow();
    expect(await handlePlatformMpesaCallback('tok', paid())).toBe(true);
    expect(state.row).toMatchObject({ status: 'success', mpesaReceipt: 'TLK1ABC234' });
    expect(state.row?.appliedAt).toBeTruthy();
    expect(applySuccessfulSubscription).toHaveBeenCalledTimes(1);
    expect(applySuccessfulSubscription).toHaveBeenCalledWith(expect.objectContaining({
      organizationId: 'org-1', plan: PLAN, interval: 'monthly', reference: `mpesa_${pendingRow().id}`, paystackPlanCode: null,
    }));
  });

  it('a paid add-on prompt extends the online store', async () => {
    state.row = pendingRow({ purpose: 'addon', planId: null, amount: 1000, billingInterval: 'annually' });
    await handlePlatformMpesaCallback('tok', paid(1000));
    expect(applyStoreAddonPayment).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-1', interval: 'annually', paystackPlanCode: null }));
    expect(applySuccessfulSubscription).not.toHaveBeenCalled();
  });

  it('paying less than asked is not a payment', async () => {
    state.row = pendingRow();
    await handlePlatformMpesaCallback('tok', paid(100));
    expect(state.row).toMatchObject({ status: 'failed' });
    expect(applySuccessfulSubscription).not.toHaveBeenCalled();
  });

  it('a cancelled prompt is recorded as cancelled', async () => {
    state.row = pendingRow();
    await handlePlatformMpesaCallback('tok', callback(1032));
    expect(state.row).toMatchObject({ status: 'cancelled', resultCode: 1032 });
    expect(applySuccessfulSubscription).not.toHaveBeenCalled();
  });

  it('a repeated callback does not extend the plan again', async () => {
    state.row = pendingRow();
    await handlePlatformMpesaCallback('tok', paid());
    await handlePlatformMpesaCallback('tok', paid());
    expect(applySuccessfulSubscription).toHaveBeenCalledTimes(1);
  });

  it('a payment that could not be applied is released for the next try', async () => {
    state.row = pendingRow();
    applySuccessfulSubscription.mockRejectedValueOnce(new Error('db down'));
    await handlePlatformMpesaCallback('tok', paid());
    expect(state.row).toMatchObject({ status: 'success', appliedAt: null });
    // The payer's screen polling applies it.
    await getPlatformMpesaPayment('org-1', pendingRow().id);
    expect(applySuccessfulSubscription).toHaveBeenCalledTimes(2);
    expect(state.row?.appliedAt).toBeTruthy();
  });

  it('ignores a callback that matches no payment', async () => {
    state.row = null;
    expect(await handlePlatformMpesaCallback('tok', paid())).toBe(false);
  });
});

describe('getPlatformMpesaPayment', () => {
  it('asks Safaricom about a quiet prompt and applies it when paid', async () => {
    state.row = pendingRow({ createdAt: new Date(Date.now() - 30_000).toISOString() });
    client.queryTransactionStatus.mockResolvedValue({ ResultCode: '0', ResultDesc: 'The service request is processed successfully.' });
    const payment = await getPlatformMpesaPayment('org-1', pendingRow().id);
    expect(payment).toMatchObject({ status: 'success' });
    expect(applySuccessfulSubscription).toHaveBeenCalledTimes(1);
  });

  it('gives up on a prompt with no answer after three minutes', async () => {
    state.row = pendingRow({ createdAt: new Date(Date.now() - 4 * 60_000).toISOString() });
    client.queryTransactionStatus.mockRejectedValue(new Error('still processing'));
    const payment = await getPlatformMpesaPayment('org-1', pendingRow().id);
    expect(payment).toMatchObject({ status: 'failed' });
    expect(applySuccessfulSubscription).not.toHaveBeenCalled();
  });

  it('a late callback still completes a prompt we stopped waiting for', async () => {
    state.row = pendingRow({ status: 'failed', resultCode: null });
    await handlePlatformMpesaCallback('tok', paid());
    expect(state.row).toMatchObject({ status: 'success' });
    expect(applySuccessfulSubscription).toHaveBeenCalledTimes(1);
  });
});

const paybillRow = (over: Record<string, unknown> = {}) => pendingRow({ channel: 'paybill', phone: null, checkoutRequestId: null, ...over });
const c2b = (over: Record<string, unknown> = {}) => ({
  TransactionType: 'Pay Bill', TransID: 'TLP9XYZ001', TransTime: '20261224101500', TransAmount: '1500.00',
  BusinessShortCode: '600000', BillRefNumber: 'rt0b6f4e7a11', MSISDN: 'hashed', FirstName: 'JANE', ...over,
});

describe('Paybill payments', () => {
  it('are offered wherever the prompt is, with or without C2B', () => {
    expect(isPlatformPaybillFor('org-1')).toBe(true);
    vi.stubEnv('PLATFORM_MPESA_C2B_TOKEN', '');
    expect(isPlatformPaybillFor('org-1')).toBe(true);
    expect(isPlatformPaybillFor('org-customer')).toBe(false); // sandbox keys: test workspaces only
    expect(isValidC2BToken('')).toBe(false);
  });

  it('checks the URL token exactly', () => {
    expect(isValidC2BToken('c2b-secret-token')).toBe(true);
    expect(isValidC2BToken('c2b-secret-tokeX')).toBe(false);
    expect(isValidC2BToken('short')).toBe(false);
  });

  it('registers URLs without "mpesa" in them, which Safaricom refuses', async () => {
    client.registerC2BUrls.mockResolvedValue({ ResponseDescription: 'Success' });
    const result = await registerPaybillUrls();
    expect(client.registerC2BUrls).toHaveBeenCalledWith({
      confirmationUrl: 'https://royaltrack.test/api/webhooks/paybill/confirm/c2b-secret-token',
      validationUrl: 'https://royaltrack.test/api/webhooks/paybill/validate/c2b-secret-token',
    });
    expect(result.confirmationUrl).not.toMatch(/mpesa/i);
  });

  it('gives an account no. without a phone or a prompt', async () => {
    const payment = await startPlatformMpesaPayment({ organizationId: 'org-1', requestedBy: 'u-1', purpose: 'plan', planId: 'plan-pro', interval: 'monthly', channel: 'paybill' });
    expect(state.inserted).toMatchObject({ channel: 'paybill', phone: null, amount: 1500, planId: 'plan-pro' });
    expect(payment.accountReference).toMatch(/^RT[0-9A-F]{10}$/);
    expect(client.initiateStkPush).not.toHaveBeenCalled();
  });

  it('opening the details again gives the same unpaid account no.', async () => {
    state.row = paybillRow();
    const payment = await startPlatformMpesaPayment({ organizationId: 'org-1', requestedBy: 'u-1', purpose: 'plan', planId: 'plan-pro', interval: 'monthly', channel: 'paybill' });
    expect(payment.accountReference).toBe('RT0B6F4E7A11');
    expect(state.inserted).toBeNull();
  });

  it('gives Paybill details before C2B is set up too', async () => {
    vi.stubEnv('PLATFORM_MPESA_C2B_TOKEN', '');
    const payment = await startPlatformMpesaPayment({ organizationId: 'org-1', requestedBy: 'u-1', purpose: 'plan', planId: 'plan-pro', interval: 'monthly', channel: 'paybill' });
    expect(payment).toMatchObject({ channel: 'paybill', status: 'pending' });
  });

  it('does not give up on a Paybill payment after three minutes', async () => {
    state.row = paybillRow({ createdAt: new Date(Date.now() - 60 * 60_000).toISOString() });
    const payment = await getPlatformMpesaPayment('org-1', pendingRow().id);
    expect(payment).toMatchObject({ status: 'pending' });
    expect(client.queryTransactionStatus).not.toHaveBeenCalled();
  });

  it('the confirmation for its account no. extends the plan once, however the payer typed it', async () => {
    expect(normalizeAccountNumber(' rt0b-6f4e 7a11 ')).toBe('RT0B6F4E7A11');
    state.row = paybillRow();
    expect(await handlePaybillConfirmation(c2b())).toBe('applied');
    expect(state.row).toMatchObject({ status: 'success', mpesaReceipt: 'TLP9XYZ001', paidAmount: 1500 });
    expect(applySuccessfulSubscription).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-1', reference: `mpesa_${pendingRow().id}` }));
    // Safaricom repeats the confirmation: recorded once, applied once.
    expect(await handlePaybillConfirmation(c2b())).toBe('duplicate');
    expect(applySuccessfulSubscription).toHaveBeenCalledTimes(1);
    expect(state.c2b).toHaveLength(1);
    expect(state.c2b[0]).toMatchObject({ paymentId: pendingRow().id, note: null, payerName: 'JANE' });
  });

  it('adds up part payments to the same account no.', async () => {
    state.row = paybillRow();
    expect(await handlePaybillConfirmation(c2b({ TransID: 'T1', TransAmount: '1000' }))).toBe('recorded');
    expect(state.row).toMatchObject({ status: 'pending', paidAmount: 1000 });
    expect(applySuccessfulSubscription).not.toHaveBeenCalled();
    expect(await handlePaybillConfirmation(c2b({ TransID: 'T2', TransAmount: '500' }))).toBe('applied');
    expect(state.row).toMatchObject({ status: 'success', paidAmount: 1500 });
    expect(applySuccessfulSubscription).toHaveBeenCalledTimes(1);
  });

  it('a cancelled prompt can still be paid from the menu with its account no.', async () => {
    state.row = pendingRow({ status: 'cancelled', resultCode: 1032 });
    expect(await handlePaybillConfirmation(c2b())).toBe('applied');
    expect(applySuccessfulSubscription).toHaveBeenCalledTimes(1);
  });

  it('a prompt payment reported again by C2B is the same money', async () => {
    state.row = pendingRow({ status: 'success', mpesaReceipt: 'TLP9XYZ001', appliedAt: new Date().toISOString() });
    expect(await handlePaybillConfirmation(c2b())).toBe('recorded');
    expect(state.c2b[0]).toMatchObject({ note: null });
    expect(applySuccessfulSubscription).not.toHaveBeenCalled();
  });

  it('keeps money that matches nothing, with a note for the console', async () => {
    state.row = null;
    expect(await handlePaybillConfirmation(c2b({ BillRefNumber: 'RT0000000000' }))).toBe('recorded');
    expect(state.c2b[0].note).toMatch(/No payment/);
    expect(await handlePaybillConfirmation(c2b({ TransID: 'T9', BillRefNumber: 'invoice 42' }))).toBe('recorded');
    expect(state.c2b[1].note).toMatch(/Not a RoyalTrack/);
    state.row = pendingRow({ status: 'success', mpesaReceipt: 'OLD123', appliedAt: new Date().toISOString() });
    await handlePaybillConfirmation(c2b({ TransID: 'T10' }));
    expect(state.c2b[2].note).toMatch(/second payment/);
    expect(applySuccessfulSubscription).not.toHaveBeenCalled();
  });

  it('validation refuses our account nos. that are not open or short, and lets other payments through', async () => {
    state.row = paybillRow();
    expect(await validatePaybillPayment(c2b())).toMatchObject({ ResultCode: '0' });
    expect(await validatePaybillPayment(c2b({ TransAmount: '100' }))).toMatchObject({ ResultCode: 'C2B00013' });
    state.row = null;
    expect(await validatePaybillPayment(c2b())).toMatchObject({ ResultCode: 'C2B00012' });
    expect(await validatePaybillPayment(c2b({ BillRefNumber: 'school fees' }))).toMatchObject({ ResultCode: '0' });
  });
});

describe('Paybill payments confirmed by hand', () => {
  beforeEach(() => {
    vi.stubEnv('PLATFORM_MPESA_C2B_TOKEN', '');
    state.users = [{ email: 'boss@royaltrack.test' }];
  });

  it('reads an M-Pesa code however it was typed', () => {
    expect(normalizeMpesaCode(' tlk1 abc-234 ')).toBe('TLK1ABC234');
    expect(normalizeMpesaCode('TLK1ABC')).toBeNull();
  });

  it('the payer\'s code waits for a super admin, who is emailed', async () => {
    state.row = paybillRow();
    const payment = await submitPaybillReceipt('org-1', pendingRow().id, 'tlk1abc234');
    expect(payment).toMatchObject({ status: 'pending', submittedReceipt: 'TLK1ABC234' });
    expect(applySuccessfulSubscription).not.toHaveBeenCalled();
    expect(state.emails).toEqual([expect.objectContaining({ to: 'boss@royaltrack.test', subject: expect.stringContaining('TLK1ABC234') })]);
  });

  it('refuses a bad code, a code used elsewhere, and a prompt payment', async () => {
    state.row = paybillRow();
    await expect(submitPaybillReceipt('org-1', pendingRow().id, '123')).rejects.toMatchObject({ code: 'INVALID_CODE' });
    state.codeUsedBy = [{ id: 'other' }];
    await expect(submitPaybillReceipt('org-1', pendingRow().id, 'TLK1ABC234')).rejects.toMatchObject({ code: 'CODE_USED' });
    state.codeUsedBy = [];
    state.row = pendingRow();
    await expect(submitPaybillReceipt('org-1', pendingRow().id, 'TLK1ABC234')).rejects.toMatchObject({ code: 'NOT_OPEN' });
  });

  it('confirming extends the plan once and emails the payer', async () => {
    state.row = paybillRow({ submittedReceipt: 'TLK1ABC234', requestedBy: 'u-1' });
    const payment = await reviewPaybillPayment({ id: pendingRow().id, reviewedBy: 'admin-1', action: 'confirm' });
    expect(payment).toMatchObject({ status: 'success', mpesaReceipt: 'TLK1ABC234', paidAmount: 1500, confirmedBy: 'admin-1' });
    expect(applySuccessfulSubscription).toHaveBeenCalledTimes(1);
    expect(state.emails.at(-1)?.subject).toMatch(/Payment received/);
    await expect(reviewPaybillPayment({ id: pendingRow().id, reviewedBy: 'admin-1', action: 'confirm' })).rejects.toMatchObject({ code: 'ALREADY_PAID' });
    expect(applySuccessfulSubscription).toHaveBeenCalledTimes(1);
  });

  it('a super admin can confirm money seen on the statement before the payer typed the code', async () => {
    state.row = paybillRow();
    await expect(reviewPaybillPayment({ id: pendingRow().id, reviewedBy: 'admin-1', action: 'confirm' })).rejects.toMatchObject({ code: 'INVALID_CODE' });
    const payment = await reviewPaybillPayment({ id: pendingRow().id, reviewedBy: 'admin-1', action: 'confirm', receipt: 'tlp9xyz001' });
    expect(payment).toMatchObject({ status: 'success', mpesaReceipt: 'TLP9XYZ001' });
  });

  it('rejecting closes it without extending anything', async () => {
    state.row = paybillRow({ submittedReceipt: 'TLK1ABC234', requestedBy: 'u-1' });
    const payment = await reviewPaybillPayment({ id: pendingRow().id, reviewedBy: 'admin-1', action: 'reject' });
    expect(payment).toMatchObject({ status: 'failed' });
    expect(applySuccessfulSubscription).not.toHaveBeenCalled();
    expect(state.emails.at(-1)?.subject).toMatch(/could not confirm/);
  });

  it('a prompt payment cannot be confirmed by hand', async () => {
    state.row = pendingRow();
    await expect(reviewPaybillPayment({ id: pendingRow().id, reviewedBy: 'admin-1', action: 'confirm', receipt: 'TLK1ABC234' })).rejects.toMatchObject({ status: 409 });
  });
});

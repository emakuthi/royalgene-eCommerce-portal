import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const { state, client, applySuccessfulSubscription, applyStoreAddonPayment, getPlanById, getOrganizationById, getAddonPrice, readStoreAddon } = vi.hoisted(() => ({
  state: {
    row: null as Record<string, unknown> | null,
    inserted: null as Record<string, unknown> | null,
    updates: [] as Record<string, unknown>[],
  },
  client: { initiateStkPush: vi.fn(), queryTransactionStatus: vi.fn() },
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
    const result = () => {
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
      is: (col: string, v: unknown) => { if (col === 'appliedAt' && v === null) guardUnapplied = true; return c; },
      insert: (rows: Record<string, unknown>[]) => { state.inserted = rows[0]; return c; },
      update: (p: Record<string, unknown>) => { patch = p; return c; },
      maybeSingle: async () => result(),
      single: async () => result(),
      then: (resolve: (v: unknown) => void) => resolve(result()),
    };
    return c;
  };
  return { supabaseAdmin: { from: () => chain() } };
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
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import {
  accountReferenceFor,
  getPlatformMpesaPayment,
  handlePlatformMpesaCallback,
  isPlatformMpesaConfigured,
  isPlatformMpesaFor,
  startPlatformMpesaPayment,
} from '../platform-mpesa.server';

const PLAN = { id: 'plan-pro', name: 'Professional', tier: 'professional', isActive: true, monthlyPriceKobo: 150000, annualPriceKobo: 1500000 };
const ENV = {
  PLATFORM_MPESA_CONSUMER_KEY: 'ck',
  PLATFORM_MPESA_CONSUMER_SECRET: 'cs',
  PLATFORM_MPESA_SHORTCODE: '600000',
  PLATFORM_MPESA_PASSKEY: 'pk',
  PLATFORM_MPESA_SANDBOX_ORGS: 'org-1, org-test',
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
  phone: '254712345678',
  amount: 1500,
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

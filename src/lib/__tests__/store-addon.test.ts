import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createSupabaseMock, type MockTables } from '../entitlements/__tests__/supabase-mock';

const DAY = 24 * 60 * 60 * 1000;
const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();

const PLAN = 'plan-business';
const EXEMPT = 'org-exempt'; // a live store marked "Free (exempt)", like Royal Gene
const TRIAL = 'org-trial';
const UNPAID = 'org-unpaid';
const LAPSED = 'org-plan-lapsed';

let mockTables: MockTables;
const sendEmail = vi.fn(async () => ({ ok: true }));

vi.mock('@/lib/supabase-client', () => ({
  get supabaseAdmin() {
    return createSupabaseMock(mockTables);
  },
}));
vi.mock('../supabase-client', () => ({
  get supabaseAdmin() {
    return createSupabaseMock(mockTables);
  },
}));
vi.mock('@/lib/email/smtp-client', () => ({ sendEmail: (...args: unknown[]) => sendEmail(...(args as [])) }));
vi.mock('@/lib/urls', () => ({ getOrgUrlFor: (_org: unknown, path: string) => `https://example.test${path}` }));
vi.mock('@/lib/paystack.server', () => ({
  fetchCustomerId: vi.fn(async () => null),
  listSuccessfulTransactions: vi.fn(async () => ({ ok: true, data: [] })),
  planCodeOf: (p: unknown) => (typeof p === 'string' ? p : null),
}));
vi.mock('../paystack.server', () => ({
  createPaystackPlan: vi.fn(),
  disableSubscription: vi.fn(),
  fetchCustomerId: vi.fn(async () => null),
  fetchSubscription: vi.fn(),
  initializeTransaction: vi.fn(),
  listCustomerSubscriptions: vi.fn(),
  planCodeOf: (p: unknown) => (typeof p === 'string' ? p : null),
}));
vi.mock('../billing.server', async () => {
  const { supabaseAdmin } = await import('../supabase-client');
  return {
    addBillingPeriod: (from: string | null, interval: 'monthly' | 'annually') => {
      const start = from && Date.parse(from) > Date.now() ? new Date(from) : new Date();
      if (interval === 'annually') start.setUTCFullYear(start.getUTCFullYear() + 1);
      else start.setUTCMonth(start.getUTCMonth() + 1);
      return start.toISOString();
    },
    recordBillingEvent: async (e: Record<string, unknown>) => {
      await supabaseAdmin.from('BillingEvent').insert([e]);
    },
  };
});
vi.mock('@/lib/billing.server', async () => import('../billing.server'));

function tables(): MockTables {
  const org = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: id, slug: id, planTier: 'business', storeEnabled: true, ...extra });
  return {
    Organization: [org(EXEMPT), org(TRIAL), org(UNPAID), org(LAPSED, { planTier: 'free' })],
    TenantSubscription: [
      { organizationId: EXEMPT, planId: PLAN, status: 'active', trialEnd: null },
      { organizationId: TRIAL, planId: PLAN, status: 'active', trialEnd: null },
      { organizationId: UNPAID, planId: PLAN, status: 'active', trialEnd: null },
      { organizationId: LAPSED, planId: PLAN, status: 'trialing', trialEnd: '2020-01-01T00:00:00.000Z' },
    ],
    PlatformPlan: [{ id: PLAN, tier: 'business' }],
    PlanEntitlement: [],
    OrgEntitlementOverride: [{ organizationId: EXEMPT, code: 'ONLINE_STORE', enabled: true, limitValue: null }],
    PlatformAddon: [{ code: 'ONLINE_STORE', name: 'Online store', monthlyPriceKobo: 100000, annualPriceKobo: 1000000, currency: 'KES', trialDays: 14, paystackMonthlyPlanCode: null, paystackAnnualPlanCode: null }],
    StoreAddon: [
      { organizationId: TRIAL, trialEnd: at(10), paidThrough: null, paystackPlanCode: null },
      { organizationId: UNPAID, trialEnd: at(-30), paidThrough: at(-5), paystackPlanCode: null },
    ],
    BillingEvent: [],
    User: [{ organizationId: UNPAID, role: 'admin', email: 'owner@mailinator.com' }],
  };
}

const enabled = (id: string) => (mockTables.Organization.find((o) => o.id === id) as { storeEnabled: boolean }).storeEnabled;

describe('online store add-on', () => {
  beforeEach(() => {
    mockTables = tables();
    sendEmail.mockClear();
  });

  it('switches off only the website nothing pays for', async () => {
    const { runStoreAddonJobs } = await import('../billing/store-addon-jobs.server');
    const result = await runStoreAddonJobs();
    expect(result.storesSwitchedOff).toBe(1);
    expect(enabled(UNPAID)).toBe(false);
    expect(enabled(EXEMPT)).toBe(true); // exempt (Royal Gene, Baraka Mini Mart)
    expect(enabled(TRIAL)).toBe(true); // in its free trial
    expect(enabled(LAPSED)).toBe(true); // plan lapsed: left as it was
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: 'owner@mailinator.com', subject: 'Your online store is now off' }));
  });

  it('does nothing before the migration has set up the add-on', async () => {
    mockTables.PlatformAddon = [];
    const { runStoreAddonJobs } = await import('../billing/store-addon-jobs.server');
    expect((await runStoreAddonJobs()).storesSwitchedOff).toBe(0);
    expect(enabled(UNPAID)).toBe(true);
  });

  it('a payment during the trial starts after the trial, and is counted once', async () => {
    const { applyStoreAddonPayment, readStoreAddon } = await import('../store-addon.server');
    const trialEnd = (await readStoreAddon(TRIAL))!.trialEnd!;
    await applyStoreAddonPayment({ organizationId: TRIAL, interval: 'monthly', reference: 'rt_1' });
    const after = await readStoreAddon(TRIAL);
    const expected = new Date(trialEnd);
    expected.setUTCMonth(expected.getUTCMonth() + 1);
    expect(after!.paidThrough).toBe(expected.toISOString());

    await applyStoreAddonPayment({ organizationId: TRIAL, interval: 'monthly', reference: 'rt_1' });
    expect((await readStoreAddon(TRIAL))!.paidThrough).toBe(expected.toISOString());
  });

  it('a new price retires only the changed Paystack plan, and old card subscribers are still recognised', async () => {
    mockTables.PlatformAddon[0] = { ...mockTables.PlatformAddon[0], paystackMonthlyPlanCode: 'PLN_old_m', paystackAnnualPlanCode: 'PLN_old_y', retiredPaystackPlanCodes: [] };
    const { updateAddonPrice, addonIntervalForPlanCode, getAddonPrice } = await import('../store-addon.server');
    await updateAddonPrice({ monthlyPrice: 1500, annualPrice: 10000, trialDays: 7 });
    const price = (await getAddonPrice())!;
    expect(price.monthlyPriceKobo).toBe(150000);
    expect(price.paystackMonthlyPlanCode).toBeNull(); // minted again at the new price on the next card checkout
    expect(price.paystackAnnualPlanCode).toBe('PLN_old_y'); // yearly price unchanged
    expect(price.trialDays).toBe(7);
    expect(await addonIntervalForPlanCode('PLN_old_m')).toBe('monthly');
    await expect(updateAddonPrice({ monthlyPrice: 0, annualPrice: 10000, trialDays: 7 })).rejects.toThrow('above 0');
  });

  it('offers the free trial once', async () => {
    const { startStoreTrial } = await import('../store-addon.server');
    await expect(startStoreTrial(TRIAL)).rejects.toThrow('already been used');
    const row = await startStoreTrial(EXEMPT);
    expect(Date.parse(row.trialEnd!) - Date.now()).toBeGreaterThan(13.9 * DAY);
  });
});

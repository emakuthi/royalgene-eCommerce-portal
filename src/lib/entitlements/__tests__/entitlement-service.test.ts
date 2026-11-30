import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createSupabaseMock, type MockTables } from './supabase-mock';

const ORG_STARTER = 'org-starter';
const ORG_LEGACY = 'org-legacy';
const ORG_TRIAL_LAPSED = 'org-trial-lapsed';
const ORG_ENTERPRISE = 'org-enterprise';
const PLAN_STARTER = 'plan-starter';
const PLAN_PRO = 'plan-pro';
const PLAN_ENTERPRISE = 'plan-enterprise';

function baseTables(): MockTables {
  return {
    Organization: [
      { id: ORG_STARTER, planTier: 'starter' },
      { id: ORG_LEGACY, planTier: 'legacy' },
      { id: ORG_TRIAL_LAPSED, planTier: 'free' },
      { id: ORG_ENTERPRISE, planTier: 'enterprise' },
    ],
    TenantSubscription: [
      { organizationId: ORG_STARTER, planId: PLAN_STARTER, status: 'active', trialEnd: null },
      { organizationId: ORG_TRIAL_LAPSED, planId: PLAN_PRO, status: 'trialing', trialEnd: '2020-01-01T00:00:00.000Z' },
      { organizationId: ORG_ENTERPRISE, planId: PLAN_ENTERPRISE, status: 'active', trialEnd: null },
    ],
    PlatformPlan: [
      { id: PLAN_STARTER, tier: 'starter', code: 'STARTER' },
      { id: PLAN_PRO, tier: 'pro', code: 'PROFESSIONAL' },
      { id: PLAN_ENTERPRISE, tier: 'enterprise', code: 'ENTERPRISE' },
    ],
    PlanEntitlement: [
      { planId: PLAN_STARTER, code: 'SALES', enabled: true, limitValue: null },
      { planId: PLAN_STARTER, code: 'BARCODE', enabled: false, limitValue: null },
      { planId: PLAN_STARTER, code: 'PRODUCTS', enabled: true, limitValue: 2 },
      { planId: PLAN_STARTER, code: 'USERS', enabled: true, limitValue: 3 },
      { planId: PLAN_PRO, code: 'SALES', enabled: true, limitValue: null },
      { planId: PLAN_PRO, code: 'BARCODE', enabled: true, limitValue: null },
      { planId: PLAN_PRO, code: 'PRODUCTS', enabled: true, limitValue: 50000 },
      { planId: PLAN_ENTERPRISE, code: 'PRODUCTS', enabled: true, limitValue: null },
      { planId: PLAN_STARTER, code: 'STORAGE_GB', enabled: true, limitValue: 2 },
      { planId: PLAN_ENTERPRISE, code: 'STORAGE_GB', enabled: true, limitValue: null },
    ],
    Product: [
      { id: 'p1', organizationId: ORG_STARTER },
      { id: 'p2', organizationId: ORG_STARTER },
    ],
    PortalUser: [],
    Shop: [],
    SalesEntry: [],
    TenantFileUpload: [],
    OrgEntitlementOverride: [],
    StoreAddon: [],
  };
}

let mockTables: MockTables;

vi.mock('../../supabase-client', () => ({
  get supabaseAdmin() {
    return createSupabaseMock(mockTables);
  },
}));

describe('entitlement-service', () => {
  beforeEach(() => {
    mockTables = baseTables();
  });

  it('hasFeature reflects the plan entitlement row', async () => {
    const { hasFeature } = await import('../entitlement-service.server');
    expect(await hasFeature(ORG_STARTER, 'SALES' as never)).toBe(true);
    expect(await hasFeature(ORG_STARTER, 'BARCODE' as never)).toBe(false);
  });

  it('the online store follows the plan unless a super admin switched it on or off for the workspace', async () => {
    const { hasFeature } = await import('../entitlement-service.server');
    mockTables.PlanEntitlement.push({ planId: PLAN_PRO, code: 'ONLINE_STORE', enabled: true, limitValue: null });
    expect(await hasFeature(ORG_STARTER, 'ONLINE_STORE' as never)).toBe(false);

    mockTables.OrgEntitlementOverride.push({ organizationId: ORG_STARTER, code: 'ONLINE_STORE', enabled: true, limitValue: null });
    expect(await hasFeature(ORG_STARTER, 'ONLINE_STORE' as never)).toBe(true);
    // Only listed features can be overridden; a stray row for another feature changes nothing.
    mockTables.OrgEntitlementOverride.push({ organizationId: ORG_STARTER, code: 'BARCODE', enabled: true, limitValue: null });
    expect(await hasFeature(ORG_STARTER, 'BARCODE' as never)).toBe(false);
    // A lapsed workspace loses it either way.
    mockTables.OrgEntitlementOverride.push({ organizationId: ORG_TRIAL_LAPSED, code: 'ONLINE_STORE', enabled: true, limitValue: null });
    expect(await hasFeature(ORG_TRIAL_LAPSED, 'ONLINE_STORE' as never)).toBe(false);
  });

  it('the online store add-on runs it during its free trial and a paid period (plus grace), and not after', async () => {
    const { hasFeature, getOnlineStoreAccess } = await import('../entitlement-service.server');
    const day = 24 * 60 * 60 * 1000;
    const at = (days: number) => new Date(Date.now() + days * day).toISOString();
    expect(await getOnlineStoreAccess(ORG_STARTER)).toBe('none');

    mockTables.StoreAddon.push({ organizationId: ORG_STARTER, trialEnd: at(5), paidThrough: null });
    expect(await getOnlineStoreAccess(ORG_STARTER)).toBe('addon');
    expect(await hasFeature(ORG_STARTER, 'ONLINE_STORE' as never)).toBe(true);

    mockTables.StoreAddon[0] = { organizationId: ORG_STARTER, trialEnd: at(-20), paidThrough: at(-1) };
    expect(await getOnlineStoreAccess(ORG_STARTER)).toBe('addon'); // within the 3 days' grace

    mockTables.StoreAddon[0] = { organizationId: ORG_STARTER, trialEnd: at(-20), paidThrough: at(-4) };
    expect(await getOnlineStoreAccess(ORG_STARTER)).toBe('none');
    expect(await hasFeature(ORG_STARTER, 'ONLINE_STORE' as never)).toBe(false);
  });

  it('exempt, included, switched off and lapsed workspaces are told apart', async () => {
    const { getOnlineStoreAccess } = await import('../entitlement-service.server');
    expect(await getOnlineStoreAccess(ORG_LEGACY)).toBe('exempt');
    mockTables.PlanEntitlement.push({ planId: PLAN_ENTERPRISE, code: 'ONLINE_STORE', enabled: true, limitValue: null });
    expect(await getOnlineStoreAccess(ORG_ENTERPRISE)).toBe('included');
    mockTables.OrgEntitlementOverride.push({ organizationId: ORG_ENTERPRISE, code: 'ONLINE_STORE', enabled: false, limitValue: null });
    expect(await getOnlineStoreAccess(ORG_ENTERPRISE)).toBe('switched_off');
    mockTables.OrgEntitlementOverride.push({ organizationId: ORG_STARTER, code: 'ONLINE_STORE', enabled: true, limitValue: null });
    expect(await getOnlineStoreAccess(ORG_STARTER)).toBe('exempt');
    expect(await getOnlineStoreAccess(ORG_TRIAL_LAPSED)).toBe('restricted');
  });

  it('legacy tier bypasses every check', async () => {
    const { hasFeature, getLimit } = await import('../entitlement-service.server');
    expect(await hasFeature(ORG_LEGACY, 'BARCODE' as never)).toBe(true);
    expect(await getLimit(ORG_LEGACY, 'PRODUCTS' as never)).toBeNull();
  });

  it('enterprise plan resolves unlimited (null) limits', async () => {
    const { getLimit } = await import('../entitlement-service.server');
    expect(await getLimit(ORG_ENTERPRISE, 'PRODUCTS' as never)).toBeNull();
  });

  it('a lapsed trial is treated as restricted even before the DB row is reconciled', async () => {
    const { hasFeature, getLimit } = await import('../entitlement-service.server');
    // TenantSubscription.status is still 'trialing' in the fixture — only trialEnd is in the past.
    expect(await hasFeature(ORG_TRIAL_LAPSED, 'SALES' as never)).toBe(false);
    expect(await getLimit(ORG_TRIAL_LAPSED, 'PRODUCTS' as never)).toBe(0);
  });

  it('canCreate blocks at the limit and allows below it', async () => {
    const { canCreate } = await import('../entitlement-service.server');
    // Starter plan: PRODUCTS limit = 2, fixture already has 2 Product rows for ORG_STARTER.
    const result = await canCreate(ORG_STARTER, 'PRODUCT');
    expect(result.allowed).toBe(false);
    expect(result.limit).toBe(2);
    expect(result.currentUsage).toBe(2);
    expect(result.remaining).toBe(0);
  });

  it('deleted shops do not count toward the shop limit', async () => {
    mockTables.PlanEntitlement.push({ planId: PLAN_STARTER, code: 'BRANCHES', enabled: true, limitValue: 2 });
    mockTables.Shop = [
      { id: 's1', organizationId: ORG_STARTER, isActive: true, deletedAt: null },
      { id: 's2', organizationId: ORG_STARTER, isActive: false, deletedAt: '2026-10-01T00:00:00.000Z' },
    ];
    const { canCreate } = await import('../entitlement-service.server');
    const result = await canCreate(ORG_STARTER, 'BRANCH');
    expect(result).toMatchObject({ allowed: true, limit: 2, currentUsage: 1 });
  });

  it('canCreate allows creation under the limit', async () => {
    const { canCreate } = await import('../entitlement-service.server');
    const result = await canCreate(ORG_STARTER, 'USER');
    expect(result.allowed).toBe(true);
    expect(result.limit).toBe(3);
    expect(result.currentUsage).toBe(0);
  });

  it('tenant isolation: usage/limit checks for one org never count another org\'s rows', async () => {
    const ORG_B = 'org-b';
    mockTables.Organization.push({ id: ORG_B, planTier: 'starter' });
    mockTables.TenantSubscription.push({ organizationId: ORG_B, planId: PLAN_STARTER, status: 'active', trialEnd: null });
    // ORG_STARTER already has 2 Product rows (fixture) at its limit of 2 — ORG_B has none of its own.
    const { canCreate, getUsage } = await import('../entitlement-service.server');

    const orgBUsage = await getUsage(ORG_B, 'PRODUCT');
    expect(orgBUsage).toBe(0);

    const orgBResult = await canCreate(ORG_B, 'PRODUCT');
    expect(orgBResult.allowed).toBe(true);
    expect(orgBResult.currentUsage).toBe(0);

    // ORG_STARTER's own usage is unaffected by ORG_B existing.
    const orgAResult = await canCreate(ORG_STARTER, 'PRODUCT');
    expect(orgAResult.allowed).toBe(false);
    expect(orgAResult.currentUsage).toBe(2);
  });

  it('getStorageUsageGB sums undeleted TenantFileUpload rows, ignoring other orgs and soft-deleted rows', async () => {
    mockTables.TenantFileUpload = [
      { organizationId: ORG_STARTER, sizeBytes: 512 * 1024 * 1024, deletedAt: null }, // 0.5 GB
      { organizationId: ORG_STARTER, sizeBytes: 512 * 1024 * 1024, deletedAt: null }, // 0.5 GB
      { organizationId: ORG_STARTER, sizeBytes: 1024 * 1024 * 1024, deletedAt: '2026-01-01T00:00:00.000Z' }, // soft-deleted, excluded
      { organizationId: ORG_ENTERPRISE, sizeBytes: 5 * 1024 * 1024 * 1024, deletedAt: null }, // other org, excluded
    ];
    const { getStorageUsageGB } = await import('../../storage-usage.server');
    expect(await getStorageUsageGB(ORG_STARTER)).toBe(1);
  });

  it('getTenantEntitlementSummary includes STORAGE_GB with the plan limit and live usage', async () => {
    mockTables.TenantFileUpload = [
      { organizationId: ORG_STARTER, sizeBytes: 1024 * 1024 * 1024, deletedAt: null }, // 1 GB
    ];
    const { getTenantEntitlementSummary } = await import('../entitlement-service.server');
    const summary = await getTenantEntitlementSummary(ORG_STARTER);
    expect(summary.limits.STORAGE_GB).toMatchObject({ limit: 2, usage: 1, remaining: 1, isOverridden: false });
  });

  it('a per-tenant OrgEntitlementOverride row wins over the plan default and is flagged isOverridden', async () => {
    mockTables.OrgEntitlementOverride = [{ organizationId: ORG_STARTER, code: 'PRODUCTS', limitValue: 10, enabled: true }];
    const { getLimit, getTenantEntitlementSummary } = await import('../entitlement-service.server');

    // Plan default for ORG_STARTER's PRODUCTS is 2 — the override raises it to 10.
    expect(await getLimit(ORG_STARTER, 'PRODUCTS' as never)).toBe(10);

    const summary = await getTenantEntitlementSummary(ORG_STARTER);
    expect(summary.limits.PRODUCTS).toMatchObject({ limit: 10, usage: 2, isOverridden: true });
    // USERS has no override row — still reads from the plan and reports isOverridden: false.
    expect(summary.limits.USERS).toMatchObject({ limit: 3, isOverridden: false });
  });

  it('an explicit unlimited override (limitValue: null) beats a finite plan limit', async () => {
    mockTables.OrgEntitlementOverride = [{ organizationId: ORG_STARTER, code: 'PRODUCTS', limitValue: null, enabled: true }];
    const { getLimit } = await import('../entitlement-service.server');
    expect(await getLimit(ORG_STARTER, 'PRODUCTS' as never)).toBeNull();
  });

  it('an override never resurrects a restricted (trial-lapsed) org', async () => {
    mockTables.OrgEntitlementOverride = [{ organizationId: ORG_TRIAL_LAPSED, code: 'PRODUCTS', limitValue: 100, enabled: true }];
    const { getLimit } = await import('../entitlement-service.server');
    expect(await getLimit(ORG_TRIAL_LAPSED, 'PRODUCTS' as never)).toBe(0);
  });
});

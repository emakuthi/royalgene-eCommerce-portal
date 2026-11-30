import 'server-only';
import { supabaseAdmin } from '../supabase-client';
import { getStorageUsageGB } from '../storage-usage.server';
import { isAddonActive, readStoreAddon } from '../store-addon.server';
import type { Organization, PlatformPlan, TenantSubscription } from '../types';
import {
  FeatureCode,
  type FeatureCodeValue,
  LimitCode,
  type LimitCodeValue,
  RESOURCE_TO_LIMIT_CODE,
  type ResourceTypeValue,
  WIRED_FEATURE_CODES,
  WIRED_LIMIT_CODES,
} from './feature-codes';

/** Subscription states that should stop new premium usage while preserving existing data. */
const RESTRICTED_STATUSES = new Set(['expired', 'suspended', 'cancelled']);

export interface EntitlementContext {
  organization: Organization;
  subscription: TenantSubscription | null;
  plan: PlatformPlan | null;
  /** `legacy` tenants (grandfathered pre-billing orgs) bypass every check. */
  isLegacyUnlimited: boolean;
  /** True when the subscription is expired/suspended/cancelled — blocks new premium usage, never blocks reads. */
  isRestricted: boolean;
}

export async function getActiveSubscription(organizationId: string): Promise<EntitlementContext | null> {
  const { data: organization } = await supabaseAdmin
    .from('Organization')
    .select('*')
    .eq('id', organizationId)
    .maybeSingle();

  if (!organization) return null;
  const org = organization as Organization;

  const isLegacyUnlimited = org.planTier === 'legacy';

  const { data: subscriptionRow } = await supabaseAdmin
    .from('TenantSubscription')
    .select('*')
    .eq('organizationId', organizationId)
    .maybeSingle();
  const subscription = (subscriptionRow as TenantSubscription | null) ?? null;

  let plan: PlatformPlan | null = null;
  if (subscription?.planId) {
    const { data: planRow } = await supabaseAdmin
      .from('PlatformPlan')
      .select('*')
      .eq('id', subscription.planId)
      .maybeSingle();
    plan = (planRow as PlatformPlan | null) ?? null;
  }

  // A trial past its end date is functionally expired even before anything
  // writes that back to the DB — subscription-status.server.ts's expireTrial
  // reconciles the row itself, but reads must never rely on that cron-less
  // write having happened yet.
  const trialLapsed = Boolean(
    subscription && subscription.status === 'trialing' && subscription.trialEnd && new Date(subscription.trialEnd).getTime() < Date.now(),
  );
  const effectiveStatus = trialLapsed ? 'expired' : subscription?.status;
  const isRestricted = !isLegacyUnlimited && Boolean(subscription && effectiveStatus && RESTRICTED_STATUSES.has(effectiveStatus));

  return {
    organization: org,
    subscription: subscription && trialLapsed ? { ...subscription, status: 'expired' } : subscription,
    plan,
    isLegacyUnlimited,
    isRestricted,
  };
}

/** Features a super admin can switch on or off for one workspace, whatever its plan. */
export const FEATURE_OVERRIDE_CODES = [FeatureCode.ONLINE_STORE] as const;

/**
 * Why a workspace may (or may not) run its website:
 * - `exempt`: legacy, or a super admin's "Free (exempt)" switch;
 * - `switched_off`: a super admin's "Off" switch;
 * - `restricted`: the plan has lapsed, so nothing premium runs;
 * - `included`: the plan includes it (Enterprise);
 * - `addon`: the add-on's free trial or a paid period is running;
 * - `none`: nothing pays for it.
 */
export type OnlineStoreAccess = 'exempt' | 'switched_off' | 'restricted' | 'included' | 'addon' | 'none';

export async function getOnlineStoreAccess(organizationId: string): Promise<OnlineStoreAccess> {
  const ctx = await getActiveSubscription(organizationId);
  if (!ctx) return 'none';
  if (ctx.isLegacyUnlimited) return 'exempt';
  const [{ data: override }, addon] = await Promise.all([
    supabaseAdmin.from('OrgEntitlementOverride').select('enabled').eq('organizationId', organizationId).eq('code', FeatureCode.ONLINE_STORE).maybeSingle(),
    readStoreAddon(organizationId),
  ]);
  if (ctx.isRestricted) return 'restricted';
  if (override) return (override as { enabled: boolean }).enabled ? 'exempt' : 'switched_off';
  if (ctx.plan) {
    const { data } = await supabaseAdmin
      .from('PlanEntitlement')
      .select('enabled')
      .eq('planId', ctx.plan.id)
      .eq('code', FeatureCode.ONLINE_STORE)
      .maybeSingle();
    if (data?.enabled) return 'included';
  }
  return isAddonActive(addon) ? 'addon' : 'none';
}

export async function hasFeature(organizationId: string, feature: FeatureCodeValue): Promise<boolean> {
  if (feature === FeatureCode.ONLINE_STORE) {
    return ['exempt', 'included', 'addon'].includes(await getOnlineStoreAccess(organizationId));
  }
  const ctx = await getActiveSubscription(organizationId);
  if (!ctx) return false;
  if (ctx.isLegacyUnlimited) return true;
  if (ctx.isRestricted) return false;

  // A super admin's per-workspace switch (a custom deal or a pilot) wins over the plan.
  if ((FEATURE_OVERRIDE_CODES as readonly string[]).includes(feature)) {
    const { data: override } = await supabaseAdmin
      .from('OrgEntitlementOverride')
      .select('enabled')
      .eq('organizationId', organizationId)
      .eq('code', feature)
      .maybeSingle();
    if (override) return Boolean((override as { enabled: boolean }).enabled);
  }
  if (!ctx.plan) return false;

  const { data } = await supabaseAdmin
    .from('PlanEntitlement')
    .select('enabled')
    .eq('planId', ctx.plan.id)
    .eq('code', feature)
    .maybeSingle();

  return Boolean(data?.enabled);
}

export interface LimitWithSource {
  value: number | null;
  isOverridden: boolean;
}

/**
 * Resolves a limit code's effective value plus whether it came from a
 * per-tenant override. A super-admin-set `OrgEntitlementOverride` row always
 * wins over the plan default (even when its `limitValue` is NULL, i.e. an
 * explicit unlimited override) — but never resurrects a legacy/restricted
 * org, since those short-circuits guard billing state, not quota shopping.
 */
export async function getLimitWithSource(organizationId: string, limitCode: LimitCodeValue): Promise<LimitWithSource> {
  const ctx = await getActiveSubscription(organizationId);
  if (!ctx) return { value: 0, isOverridden: false };
  if (ctx.isLegacyUnlimited) return { value: null, isOverridden: false };
  if (ctx.isRestricted || !ctx.plan) return { value: 0, isOverridden: false };

  const { data: override } = await supabaseAdmin
    .from('OrgEntitlementOverride')
    .select('limitValue')
    .eq('organizationId', organizationId)
    .eq('code', limitCode)
    .maybeSingle();

  if (override) {
    return { value: override.limitValue === null || override.limitValue === undefined ? null : Number(override.limitValue), isOverridden: true };
  }

  const { data } = await supabaseAdmin
    .from('PlanEntitlement')
    .select('limitValue')
    .eq('planId', ctx.plan.id)
    .eq('code', limitCode)
    .maybeSingle();

  if (!data) return { value: 0, isOverridden: false };
  return { value: data.limitValue === null || data.limitValue === undefined ? null : Number(data.limitValue), isOverridden: false };
}

/** Returns the plan's configured limit for a code — `null` means unlimited. Restricted/no-plan orgs get 0 (blocks new creation, never blocks reads). */
export async function getLimit(organizationId: string, limitCode: LimitCodeValue): Promise<number | null> {
  return (await getLimitWithSource(organizationId, limitCode)).value;
}

function startOfCurrentMonthIso(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

/** Real-time COUNT against the underlying table — no cached counters yet, app scale doesn't warrant them. */
export async function getUsage(organizationId: string, resource: ResourceTypeValue): Promise<number> {
  switch (resource) {
    case 'USER': {
      const { count } = await supabaseAdmin
        .from('PortalUser')
        .select('*', { count: 'exact', head: true })
        .eq('organizationId', organizationId);
      return count ?? 0;
    }
    case 'BRANCH': {
      // Deleted shops don't use up the plan's allowance.
      const { count } = await supabaseAdmin
        .from('Shop')
        .select('*', { count: 'exact', head: true })
        .eq('organizationId', organizationId)
        .eq('isActive', true)
        .is('deletedAt', null);
      return count ?? 0;
    }
    case 'PRODUCT': {
      const { count } = await supabaseAdmin
        .from('Product')
        .select('*', { count: 'exact', head: true })
        .eq('organizationId', organizationId)
        .is('deletedAt', null);
      return count ?? 0;
    }
    case 'TRANSACTION': {
      const { count } = await supabaseAdmin
        .from('SalesEntry')
        .select('*', { count: 'exact', head: true })
        .eq('organizationId', organizationId)
        .gte('createdAt', startOfCurrentMonthIso());
      return count ?? 0;
    }
    default:
      return 0;
  }
}

export interface CanCreateResult {
  allowed: boolean;
  feature: LimitCodeValue;
  limit: number | null;
  currentUsage: number;
  remaining: number | null;
}

export async function canCreate(organizationId: string, resource: ResourceTypeValue): Promise<CanCreateResult> {
  const limitCode = RESOURCE_TO_LIMIT_CODE[resource];
  const [limit, currentUsage] = await Promise.all([getLimit(organizationId, limitCode), getUsage(organizationId, resource)]);

  if (limit === null) {
    return { allowed: true, feature: limitCode, limit: null, currentUsage, remaining: null };
  }

  const remaining = Math.max(limit - currentUsage, 0);
  return { allowed: currentUsage < limit, feature: limitCode, limit, currentUsage, remaining };
}

export interface TenantEntitlementSummary {
  plan: { id: string; code: string | null; name: string; tier: string } | null;
  subscription: {
    status: TenantSubscription['status'] | 'legacy';
    trialEnd: string | null;
    currentPeriodEnd: string | null;
  };
  features: Partial<Record<FeatureCodeValue, boolean>>;
  limits: Partial<Record<LimitCodeValue, { limit: number | null; usage: number; remaining: number | null; isOverridden: boolean }>>;
}

const LIMIT_CODE_TO_RESOURCE: Partial<Record<LimitCodeValue, ResourceTypeValue>> = {
  [LimitCode.USERS]: 'USER',
  [LimitCode.BRANCHES]: 'BRANCH',
  [LimitCode.PRODUCTS]: 'PRODUCT',
  [LimitCode.MONTHLY_TRANSACTIONS]: 'TRANSACTION',
};

/** One-call snapshot for the frontend — avoids the UI making a dozen round trips for each feature/limit it wants to show. */
export async function getTenantEntitlementSummary(organizationId: string): Promise<TenantEntitlementSummary> {
  const ctx = await getActiveSubscription(organizationId);

  if (!ctx) {
    return {
      plan: null,
      subscription: { status: 'expired', trialEnd: null, currentPeriodEnd: null },
      features: {},
      limits: {},
    };
  }

  const features: Partial<Record<FeatureCodeValue, boolean>> = {};
  await Promise.all(
    WIRED_FEATURE_CODES.map(async (code) => {
      features[code] = ctx.isLegacyUnlimited ? true : await hasFeature(organizationId, code);
    }),
  );

  const limits: Partial<Record<LimitCodeValue, { limit: number | null; usage: number; remaining: number | null; isOverridden: boolean }>> = {};
  await Promise.all(
    WIRED_LIMIT_CODES.map(async (code) => {
      if (code === LimitCode.STORAGE_GB) {
        // Bytes-based, not a row-count resource — doesn't fit the
        // ResourceType/canCreate model the other limits use.
        const { value: limitGB, isOverridden } = ctx.isLegacyUnlimited
          ? { value: null, isOverridden: false }
          : await getLimitWithSource(organizationId, LimitCode.STORAGE_GB);
        const usageGB = await getStorageUsageGB(organizationId);
        const remaining = limitGB === null ? null : Math.max(Math.round((limitGB - usageGB) * 100) / 100, 0);
        limits[code] = { limit: limitGB, usage: usageGB, remaining, isOverridden };
        return;
      }
      const resource = LIMIT_CODE_TO_RESOURCE[code];
      if (!resource) return;
      const [result, { isOverridden }] = await Promise.all([
        canCreate(organizationId, resource),
        getLimitWithSource(organizationId, code),
      ]);
      limits[code] = { limit: result.limit, usage: result.currentUsage, remaining: result.remaining, isOverridden };
    }),
  );

  return {
    plan: ctx.plan ? { id: ctx.plan.id, code: ctx.plan.code ?? null, name: ctx.plan.name, tier: ctx.plan.tier } : null,
    subscription: {
      status: ctx.isLegacyUnlimited ? 'legacy' : (ctx.subscription?.status ?? 'expired'),
      trialEnd: ctx.subscription?.trialEnd ?? null,
      currentPeriodEnd: ctx.subscription?.currentPeriodEnd ?? null,
    },
    features,
    limits,
  };
}

export { FeatureCode, LimitCode };

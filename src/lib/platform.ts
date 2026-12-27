// Lightweight client helpers for the platform (super_admin) console — mirrors src/lib/shops.ts's pattern.
import type { Organization, PlatformPlan } from './types';
import type { DomainState } from './domains';

export interface ApiResult<T = unknown> {
  ok: boolean;
  status: number;
  success?: boolean;
  data?: T;
  error?: string;
  message?: string;
}

export interface OrganizationWithCounts extends Organization {
  userCount: number;
  shopCount: number;
  productCount?: number;
  saleCount?: number;
  lastSaleAt?: string | null;
  lastSeenAt?: string | null;
  adminEmails?: string[];
  /** What the workspace is actually billed on. Limits come from this, not from planTier. */
  subscription?: { planName: string | null; status: string; trialEnd: string | null; currentPeriodEnd: string | null } | null;
}

/** How a workspace is being used: in use (a sale or sign-in in the last 30 days), quiet, or never used (no products and no sales). */
export type WorkspaceUsage = 'active' | 'quiet' | 'unused';

const ACTIVE_DAYS = 30;

export function workspaceUsage(org: OrganizationWithCounts, now: number = Date.now()): WorkspaceUsage {
  if (!org.productCount && !org.saleCount) return 'unused';
  const latest = Math.max(org.lastSaleAt ? Date.parse(org.lastSaleAt) : 0, org.lastSeenAt ? Date.parse(org.lastSeenAt) : 0);
  return latest && now - latest <= ACTIVE_DAYS * 86_400_000 ? 'active' : 'quiet';
}

export interface WorkspaceFilter {
  /** Matches name, slug, custom domain, id or an admin's email. */
  query?: string;
  status?: Organization['status'] | 'all';
  plan?: Organization['planTier'] | 'all';
  usage?: WorkspaceUsage | 'all';
}

export function filterWorkspaces(orgs: OrganizationWithCounts[], filter: WorkspaceFilter, now: number = Date.now()): OrganizationWithCounts[] {
  const q = filter.query?.trim().toLowerCase() ?? '';
  return orgs.filter((org) => {
    if (filter.status && filter.status !== 'all' && org.status !== filter.status) return false;
    if (filter.plan && filter.plan !== 'all' && org.planTier !== filter.plan) return false;
    if (filter.usage && filter.usage !== 'all' && workspaceUsage(org, now) !== filter.usage) return false;
    if (!q) return true;
    return [org.name, org.slug, org.customDomain, org.id, ...(org.adminEmails ?? [])]
      .some((v) => typeof v === 'string' && v.toLowerCase().includes(q));
  });
}

export interface PlatformOverview {
  totalOrganizations: number;
  organizationsByStatus: Record<Organization['status'], number>;
  totalUsers: number;
  totalShops: number;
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
    return { ok: res.ok, status: res.status, success: json?.success, data: json?.data as T, error: json?.error, message: json?.message };
  } catch (err: unknown) {
    return { ok: false, status: 0, success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function getPlatformOverview(token?: string | null) {
  return request<PlatformOverview>('/api/platform/overview', token);
}

export interface PlatformCapacity {
  totalTenants: number;
  totalUsers: number;
  totalShops: number;
  totalProducts: number;
  monthlyTransactions: number;
  totalStorageBytes: number;
  /** The VPS's shared disk; null where it can't be read. */
  serverDisk: { totalBytes: number; freeBytes: number; usedBytes: number; usedPercent: number } | null;
  tenantsNearingLimit: Array<{
    organizationId: string;
    organizationName: string;
    limitCode: string;
    threshold: number;
    notifiedAt: string;
  }>;
}

export function getPlatformCapacity(token?: string | null) {
  return request<PlatformCapacity>('/api/platform/capacity', token);
}

export function listPlatformOrganizations(token?: string | null, opts: { includeDeleted?: boolean } = {}) {
  const qs = opts.includeDeleted ? '?includeDeleted=true' : '';
  return request<OrganizationWithCounts[]>(`/api/platform/organizations${qs}`, token);
}

export function updatePlatformOrganization(
  token: string | null | undefined,
  id: string,
  payload: { name?: string; status?: Organization['status']; planTier?: Organization['planTier'] },
) {
  return request<Organization>(`/api/platform/organizations/${encodeURIComponent(id)}`, token, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

/** Soft delete by default; { purge: true, confirm: "<slug>" } permanently removes all tenant data. */
export function deletePlatformOrganization(
  token: string | null | undefined,
  id: string,
  opts: { purge?: boolean; confirm?: string } = {},
) {
  const qs = opts.purge ? '?purge=true' : '';
  return request<Organization | null>(`/api/platform/organizations/${encodeURIComponent(id)}${qs}`, token, {
    method: 'DELETE',
    ...(opts.purge ? { body: JSON.stringify({ confirm: opts.confirm ?? '' }) } : {}),
  });
}

export function restorePlatformOrganization(token: string | null | undefined, id: string) {
  return request<Organization>(`/api/platform/organizations/${encodeURIComponent(id)}/restore`, token, {
    method: 'POST',
  });
}

export function getPlatformOrgDomain(token: string | null | undefined, id: string) {
  return request<DomainState>(`/api/platform/organizations/${encodeURIComponent(id)}/domain`, token);
}

export function setPlatformOrgDomain(token: string | null | undefined, id: string, domain: string) {
  return request<DomainState>(`/api/platform/organizations/${encodeURIComponent(id)}/domain`, token, {
    method: 'POST',
    body: JSON.stringify({ domain }),
  });
}

export function removePlatformOrgDomain(token: string | null | undefined, id: string) {
  return request<null>(`/api/platform/organizations/${encodeURIComponent(id)}/domain`, token, {
    method: 'DELETE',
  });
}

export interface PlatformSettingsData {
  selfSignupEnabled: boolean;
  allowAllMobileLogins: boolean;
  /** App builds older than this versionCode must update before use. 0 = no minimum. */
  minAppVersionCode: number;
  /** The same for iOS, whose build numbers are unrelated to Android's. */
  minIosVersionCode: number;
  /** The build live on Google Play, recorded by hand. 0 = not recorded. */
  playLiveVersionCode: number;
}

export function getPlatformSelfSignupEnabled(token?: string | null) {
  return request<PlatformSettingsData>('/api/platform/settings', token);
}

export function setPlatformSelfSignupEnabled(token: string | null | undefined, selfSignupEnabled: boolean) {
  return request<PlatformSettingsData>('/api/platform/settings', token, {
    method: 'PATCH',
    body: JSON.stringify({ selfSignupEnabled }),
  });
}

export function setPlatformAllowAllMobileLogins(token: string | null | undefined, allowAllMobileLogins: boolean) {
  return request<PlatformSettingsData>('/api/platform/settings', token, {
    method: 'PATCH',
    body: JSON.stringify({ allowAllMobileLogins }),
  });
}

export function setPlatformMinAppVersionCode(token: string | null | undefined, minAppVersionCode: number, confirmAheadOfPlay = false) {
  return request<PlatformSettingsData>('/api/platform/settings', token, {
    method: 'PATCH',
    body: JSON.stringify({ minAppVersionCode, confirmAheadOfPlay }),
  });
}

export function setPlatformPlayLiveVersionCode(token: string | null | undefined, playLiveVersionCode: number) {
  return request<PlatformSettingsData>('/api/platform/settings', token, {
    method: 'PATCH',
    body: JSON.stringify({ playLiveVersionCode }),
  });
}

export function setPlatformMinIosVersionCode(token: string | null | undefined, minIosVersionCode: number) {
  return request<PlatformSettingsData>('/api/platform/settings', token, {
    method: 'PATCH',
    body: JSON.stringify({ minIosVersionCode }),
  });
}

export function listPlatformPlans(token?: string | null) {
  return request<PlatformPlan[]>('/api/platform/plans', token);
}

export interface CreatePlatformPlanInput {
  tier: 'starter' | 'business' | 'pro' | 'enterprise';
  code?: string;
  name: string;
  description?: string;
  monthlyPriceKobo: number;
  annualPriceKobo: number;
  monthlyPriceUSD?: number | null;
  annualPriceUSD?: number | null;
  maxShops?: number | null;
  maxUsers?: number | null;
  displayOrder?: number;
}

export function createPlatformPlan(token: string | null | undefined, payload: CreatePlatformPlanInput) {
  return request<PlatformPlan>('/api/platform/plans', token, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updatePlatformPlan(
  token: string | null | undefined,
  id: string,
  payload: Partial<Pick<PlatformPlan, 'name' | 'description' | 'maxShops' | 'maxUsers' | 'isActive' | 'displayOrder'>>,
) {
  return request<PlatformPlan>(`/api/platform/plans/${encodeURIComponent(id)}`, token, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

/** Mint any MISSING Paystack plan codes for a plan created before PAYSTACK_SECRET_KEY was configured. Never touches an existing code. */
export function syncPlatformPlanBilling(token: string | null | undefined, id: string) {
  return request<PlatformPlan>(`/api/platform/plans/${encodeURIComponent(id)}/sync-billing`, token, {
    method: 'POST',
  });
}

export interface PlanEntitlementRow {
  id: string;
  planId: string;
  code: string;
  limitValue: number | null;
  enabled: boolean;
}

export function getPlanEntitlements(token: string | null | undefined, planId: string) {
  return request<PlanEntitlementRow[]>(`/api/platform/plans/${encodeURIComponent(planId)}/entitlements`, token);
}

export function updatePlanEntitlements(
  token: string | null | undefined,
  planId: string,
  patches: { code: string; enabled?: boolean; limitValue?: number | null }[],
) {
  return request<PlanEntitlementRow[]>(`/api/platform/plans/${encodeURIComponent(planId)}/entitlements`, token, {
    method: 'PATCH',
    body: JSON.stringify({ patches }),
  });
}

export interface OrgEntitlementOverrideRow {
  id: string;
  organizationId: string;
  code: string;
  limitValue: number | null;
  enabled: boolean;
}

export interface EffectiveLimit {
  limit: number | null;
  usage: number;
  remaining: number | null;
  isOverridden: boolean;
}

export interface OrgEntitlementsResponse {
  overrides: OrgEntitlementOverrideRow[];
  effective: Partial<Record<string, EffectiveLimit>>;
  /** Whether each feature is on for this workspace right now (plan plus any override). */
  features: Partial<Record<string, boolean>>;
}

export function getOrgEntitlementOverrides(token: string | null | undefined, organizationId: string) {
  return request<OrgEntitlementsResponse>(`/api/platform/organizations/${encodeURIComponent(organizationId)}/entitlements`, token);
}

export function updateOrgEntitlementOverrides(
  token: string | null | undefined,
  organizationId: string,
  patches: ({ code: string; limitValue: number | null } | { code: string; enabled: boolean })[],
) {
  return request<OrgEntitlementOverrideRow[]>(`/api/platform/organizations/${encodeURIComponent(organizationId)}/entitlements`, token, {
    method: 'PATCH',
    body: JSON.stringify({ patches }),
  });
}

export function resetOrgEntitlementOverride(token: string | null | undefined, organizationId: string, code: string) {
  return request<void>(`/api/platform/organizations/${encodeURIComponent(organizationId)}/entitlements`, token, {
    method: 'DELETE',
    body: JSON.stringify({ code }),
  });
}

export function getOrganizationSubscription(token: string | null | undefined, organizationId: string) {
  return request<unknown>(`/api/platform/organizations/${encodeURIComponent(organizationId)}/subscription`, token);
}

export type SubscriptionAction =
  | { action: 'assignPlan'; planId: string; status?: string; billingInterval?: 'monthly' | 'annually' | null }
  | { action: 'extendTrial'; extraDays: number }
  | { action: 'suspend' }
  | { action: 'reactivate' }
  | { action: 'setExempt'; exempt: boolean };

export function manageOrganizationSubscription(token: string | null | undefined, organizationId: string, body: SubscriptionAction) {
  return request<unknown>(`/api/platform/organizations/${encodeURIComponent(organizationId)}/subscription`, token, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

// ── Tenant people / logins (customer support) ──────────────────────────────

export interface PlatformOrgMembership {
  portalUserId: string;
  shopId: string | null;
  shopName: string | null;
  position: string | null;
  isActive: boolean;
  mobileAccess: boolean;
  lastLogin: string | null;
}

export interface PlatformOrgUser {
  id: string;
  name: string;
  email: string;
  role: string;
  phone: string | null;
  createdAt: string;
  emailVerified: boolean;
  memberships: PlatformOrgMembership[];
}

export interface PlatformOrgUserPatch {
  email?: string;
  name?: string;
  phone?: string | null;
  emailVerified?: boolean;
  password?: string;
  mobileAccess?: boolean;
  isActive?: boolean;
}

export function listOrganizationUsers(token: string | null | undefined, organizationId: string) {
  return request<PlatformOrgUser[]>(`/api/platform/organizations/${encodeURIComponent(organizationId)}/users`, token);
}

export function updateOrganizationUser(
  token: string | null | undefined,
  organizationId: string,
  userId: string,
  patch: PlatformOrgUserPatch,
) {
  return request<PlatformOrgUser>(`/api/platform/organizations/${encodeURIComponent(organizationId)}/users`, token, {
    method: 'PATCH',
    body: JSON.stringify({ userId, ...patch }),
  });
}

export function removeOrganizationUser(token: string | null | undefined, organizationId: string, userId: string) {
  return request<{ deactivated: boolean }>(
    `/api/platform/organizations/${encodeURIComponent(organizationId)}/users?userId=${encodeURIComponent(userId)}`,
    token,
    { method: 'DELETE' },
  );
}

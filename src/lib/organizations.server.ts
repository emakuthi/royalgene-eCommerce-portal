import 'server-only';
import { supabaseAdmin } from './supabase-client';
import { DEV_TENANT_SLUG } from './tenant';
import { removeCustomDomain } from './domains.server';
import type { Organization } from './types';
import logger from './logger';

/**
 * The grandfathered "tenant #1" row every pre-existing RoyalGene record was
 * backfilled onto (see 20260818_02). It's also whatever the bare apex resolves
 * to (DEV_TENANT_SLUG). It must never be soft-deleted or purged.
 */
export const DEFAULT_ORGANIZATION_ID = '00000000-0000-0000-0000-000000000001';

export function isDefaultOrganization(org: Pick<Organization, 'id' | 'slug'>): boolean {
  return org.id === DEFAULT_ORGANIZATION_ID || org.slug === DEV_TENANT_SLUG;
}

export async function getOrganizationBySlug(slug: string): Promise<Organization | null> {
  const { data, error } = await supabaseAdmin
    .from('Organization')
    .select('*')
    .eq('slug', slug)
    .maybeSingle();
  if (error || !data) return null;
  return data as Organization;
}

export async function getOrganizationById(id: string): Promise<Organization | null> {
  const { data, error } = await supabaseAdmin
    .from('Organization')
    .select('*')
    .eq('id', id)
    .maybeSingle();
  if (error || !data) return null;
  return data as Organization;
}

export async function isSlugAvailable(slug: string): Promise<boolean> {
  const { data } = await supabaseAdmin
    .from('Organization')
    .select('id')
    .eq('slug', slug)
    .maybeSingle();
  return !data;
}

export interface CreateOrganizationInput {
  name: string;
  slug: string;
  createdBy?: string | null;
}

const TRIAL_DAYS = 14;

export async function createOrganization(input: CreateOrganizationInput): Promise<Organization> {
  const now = new Date().toISOString();
  const trialEndsAt = new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await supabaseAdmin
    .from('Organization')
    .insert([{
      name: input.name,
      slug: input.slug,
      status: 'pending_verification',
      planTier: 'free',
      trialEndsAt,
      createdBy: input.createdBy ?? null,
      createdAt: now,
      updatedAt: now,
    }])
    .select('*')
    .single();

  if (error || !data) {
    throw new Error(error?.message || 'Failed to create organization');
  }

  await createTrialSubscription(data.id, trialEndsAt);

  return data as Organization;
}

/** The plan every new workspace's free trial runs on — email and Google sign-ups alike. */
export const TRIAL_PLAN_TIER = 'starter';

/**
 * New tenants get Starter-level entitlements during their trial (changed from
 * Professional on 2026-10-19, once the app went public) — TenantSubscription.planId
 * points at Starter while Organization.planTier stays 'free' so the existing
 * middleware trial-lockout logic (which only ever reads Organization) is
 * unaffected. Fails soft: a missing Starter plan (e.g. seed migration not run
 * yet) must never block signup — it just means entitlements resolve to "no
 * plan" (blocked creation, not blocked signup) until an admin seeds plans.
 */
async function createTrialSubscription(organizationId: string, trialEndsAt: string): Promise<void> {
  const { data: trialPlan } = await supabaseAdmin.from('PlatformPlan').select('id').eq('tier', TRIAL_PLAN_TIER).maybeSingle();
  const now = new Date().toISOString();

  const { error } = await supabaseAdmin.from('TenantSubscription').insert([{
    organizationId,
    planId: trialPlan?.id ?? null,
    status: 'trialing',
    trialStart: now,
    trialEnd: trialEndsAt,
    createdAt: now,
    updatedAt: now,
  }]);

  if (error) {
    logger.warn('[organizations] failed to create trial TenantSubscription', { error: error.message, organizationId });
  }
}

export async function activateOrganization(organizationId: string): Promise<void> {
  await supabaseAdmin
    .from('Organization')
    .update({ status: 'active', updatedAt: new Date().toISOString() })
    .eq('id', organizationId)
    .eq('status', 'pending_verification');
}

export interface OrganizationWithCounts extends Organization {
  userCount: number;
  shopCount: number;
  /** How much the workspace is used, so test and abandoned ones stand out on /platform. */
  productCount: number;
  saleCount: number;
  lastSaleAt: string | null;
  /** Latest sign-in on the web or activity on a phone, by any of its staff. */
  lastSeenAt: string | null;
  /** The workspace admins' emails, for search. */
  adminEmails: string[];
  /** What the workspace is actually billed on. Limits come from this, not from planTier. */
  subscription: OrganizationSubscriptionSummary | null;
}

export interface OrganizationSubscriptionSummary {
  planName: string | null;
  status: string;
  trialEnd: string | null;
  currentPeriodEnd: string | null;
}

/** Platform-admin view: every organization, with per-org user/shop counts. */
export async function listOrganizations(opts: { includeDeleted?: boolean } = {}): Promise<OrganizationWithCounts[]> {
  let query = supabaseAdmin
    .from('Organization')
    .select('*')
    .order('createdAt', { ascending: false });

  if (!opts.includeDeleted) query = query.is('deletedAt', null);

  const { data: orgs, error } = await query;

  if (error || !orgs) return [];

  const subscriptions = await subscriptionsByOrganization((orgs as Organization[]).map((o) => o.id));

  const withCounts = await Promise.all(
    (orgs as Organization[]).map(async (org) => {
      const [users, { count: shopCount }, { count: productCount }, { count: saleCount }, lastSale, lastDevice] = await Promise.all([
        supabaseAdmin.from('User').select('id, email, role').eq('organizationId', org.id),
        supabaseAdmin.from('Shop').select('*', { count: 'exact', head: true }).eq('organizationId', org.id),
        supabaseAdmin.from('Product').select('*', { count: 'exact', head: true }).eq('organizationId', org.id),
        supabaseAdmin.from('SalesEntry').select('*', { count: 'exact', head: true }).eq('organizationId', org.id).is('deletedAt', null),
        supabaseAdmin.from('SalesEntry').select('createdAt').eq('organizationId', org.id).is('deletedAt', null)
          .order('createdAt', { ascending: false }).limit(1).maybeSingle(),
        supabaseAdmin.from('Device').select('lastActiveAt').eq('organizationId', org.id).not('lastActiveAt', 'is', null)
          .order('lastActiveAt', { ascending: false }).limit(1).maybeSingle(),
      ]);
      const userRows = (users.data ?? []) as { id: string; email: string | null; role: string | null }[];
      const lastLogin = userRows.length
        ? await supabaseAdmin.from('PortalUser').select('lastLogin').in('userId', userRows.map((u) => u.id))
          .not('lastLogin', 'is', null).order('lastLogin', { ascending: false }).limit(1).maybeSingle()
        : { data: null };
      return {
        ...org,
        userCount: userRows.length,
        shopCount: shopCount ?? 0,
        productCount: productCount ?? 0,
        saleCount: saleCount ?? 0,
        lastSaleAt: (lastSale.data as { createdAt?: string } | null)?.createdAt ?? null,
        lastSeenAt: latestOf(
          (lastLogin.data as { lastLogin?: string } | null)?.lastLogin,
          (lastDevice.data as { lastActiveAt?: string } | null)?.lastActiveAt,
        ),
        adminEmails: userRows.filter((u) => u.role === 'admin' && u.email).map((u) => u.email as string),
        subscription: subscriptions.get(org.id) ?? null,
      };
    }),
  );

  return withCounts;
}

async function subscriptionsByOrganization(organizationIds: string[]): Promise<Map<string, OrganizationSubscriptionSummary>> {
  const byOrg = new Map<string, OrganizationSubscriptionSummary>();
  if (!organizationIds.length) return byOrg;
  const [{ data: subs }, { data: plans }] = await Promise.all([
    supabaseAdmin.from('TenantSubscription').select('organizationId, planId, status, trialEnd, currentPeriodEnd').in('organizationId', organizationIds),
    supabaseAdmin.from('PlatformPlan').select('id, name'),
  ]);
  const planName = new Map(((plans ?? []) as { id: string; name: string }[]).map((p) => [p.id, p.name]));
  for (const sub of (subs ?? []) as { organizationId: string; planId: string | null; status: string; trialEnd: string | null; currentPeriodEnd: string | null }[]) {
    byOrg.set(sub.organizationId, {
      planName: sub.planId ? planName.get(sub.planId) ?? null : null,
      status: sub.status,
      trialEnd: sub.trialEnd,
      currentPeriodEnd: sub.currentPeriodEnd,
    });
  }
  return byOrg;
}

function latestOf(...dates: (string | null | undefined)[]): string | null {
  const known = dates.filter((d): d is string => Boolean(d) && !Number.isNaN(Date.parse(d as string)));
  return known.length ? known.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a)) : null;
}

export async function updateOrganizationStatus(
  organizationId: string,
  status: Organization['status'],
): Promise<Organization | null> {
  const { data, error } = await supabaseAdmin
    .from('Organization')
    .update({ status, updatedAt: new Date().toISOString() })
    .eq('id', organizationId)
    .select('*')
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data as Organization | null;
}

export async function updateOrganizationPlan(
  organizationId: string,
  planTier: Organization['planTier'],
): Promise<Organization | null> {
  const { data, error } = await supabaseAdmin
    .from('Organization')
    .update({ planTier, updatedAt: new Date().toISOString() })
    .eq('id', organizationId)
    .select('*')
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data as Organization | null;
}

/** Platform admin: edit a tenant's mutable profile fields (currently just the display name). */
export async function updateOrganizationDetails(
  organizationId: string,
  patch: { name?: string },
): Promise<Organization | null> {
  const update: Record<string, unknown> = { updatedAt: new Date().toISOString() };
  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (name.length < 2 || name.length > 100) throw new Error('Name must be 2–100 characters');
    update.name = name;
  }
  const { data, error } = await supabaseAdmin
    .from('Organization')
    .update(update)
    .eq('id', organizationId)
    .select('*')
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data as Organization | null;
}

/**
 * Soft-delete: mark cancelled + deletedAt, and release the tenant's custom
 * domain (frees it on Vercel and clears customDomain so the slug/host can be
 * reused). Reversible via restoreOrganization. The default tenant is protected.
 */
export async function softDeleteOrganization(organizationId: string): Promise<Organization | null> {
  const { data: existing } = await supabaseAdmin
    .from('Organization')
    .select('id, slug')
    .eq('id', organizationId)
    .maybeSingle();
  if (!existing) return null;
  if (isDefaultOrganization(existing as Organization)) {
    throw new Error('The default workspace cannot be deleted');
  }

  // Best-effort: detach the custom domain from Vercel + the org row.
  try {
    await removeCustomDomain(organizationId);
  } catch (err) {
    logger.warn('[organizations] softDelete: removeCustomDomain failed (continuing)', {
      organizationId,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  const { data, error } = await supabaseAdmin
    .from('Organization')
    .update({ status: 'cancelled', deletedAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
    .eq('id', organizationId)
    .select('*')
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data as Organization | null;
}

/** Undo a soft-delete: clear deletedAt and set the org back to active. */
export async function restoreOrganization(organizationId: string): Promise<Organization | null> {
  const { data, error } = await supabaseAdmin
    .from('Organization')
    .update({ status: 'active', deletedAt: null, updatedAt: new Date().toISOString() })
    .eq('id', organizationId)
    .not('deletedAt', 'is', null)
    .select('*')
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data as Organization | null;
}

/**
 * Hard purge: permanently deletes the org row. Every tenant-scoped table
 * cascades from the Organization FK (see 20260829_01) so this one DELETE
 * removes all of the tenant's data. Only permitted on an already
 * soft-deleted org, and never the default tenant. Irreversible.
 */
export async function purgeOrganization(
  organizationId: string,
  confirmSlug: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const { data: existing } = await supabaseAdmin
    .from('Organization')
    .select('id, slug, deletedAt')
    .eq('id', organizationId)
    .maybeSingle();
  if (!existing) return { ok: false, error: 'Organization not found' };
  if (isDefaultOrganization(existing as Organization)) {
    return { ok: false, error: 'The default workspace cannot be deleted' };
  }
  if (!(existing as Organization).deletedAt) {
    return { ok: false, error: 'Soft-delete the tenant before purging it' };
  }
  if (confirmSlug !== (existing as Organization).slug) {
    return { ok: false, error: 'Confirmation does not match the workspace slug' };
  }

  const { error } = await supabaseAdmin.from('Organization').delete().eq('id', organizationId);
  if (error) {
    // Most likely an ON DELETE RESTRICT FK still in place — the 20260829_01
    // migration hasn't been run against this database yet.
    logger.error('[organizations] purge failed', { organizationId, error: error.message });
    return {
      ok: false,
      error: `Purge failed: ${error.message}. Ensure migration 20260829_01 has been run.`,
    };
  }
  return { ok: true };
}

export interface PlatformOverview {
  totalOrganizations: number;
  organizationsByStatus: Record<Organization['status'], number>;
  totalUsers: number;
  totalShops: number;
}

/** Platform-wide stats, cross-tenant — for the super_admin overview tiles. */
export async function getPlatformOverview(): Promise<PlatformOverview> {
  // Soft-deleted workspaces are out of the table, so they stay out of the totals too.
  const { data: orgs } = await supabaseAdmin.from('Organization').select('id, status').is('deletedAt', null);
  const organizationsByStatus: Record<Organization['status'], number> = {
    pending_verification: 0,
    active: 0,
    suspended: 0,
    cancelled: 0,
  };
  for (const row of (orgs ?? []) as Array<{ status: Organization['status'] }>) {
    organizationsByStatus[row.status] = (organizationsByStatus[row.status] ?? 0) + 1;
  }

  const liveIds = ((orgs ?? []) as Array<{ id: string }>).map((o) => o.id);
  const [{ count: totalUsers }, { count: totalShops }] = liveIds.length
    ? await Promise.all([
      supabaseAdmin.from('User').select('*', { count: 'exact', head: true }).in('organizationId', liveIds),
      supabaseAdmin.from('Shop').select('*', { count: 'exact', head: true }).in('organizationId', liveIds),
    ])
    : [{ count: 0 }, { count: 0 }];

  return {
    totalOrganizations: orgs?.length ?? 0,
    organizationsByStatus,
    totalUsers: totalUsers ?? 0,
    totalShops: totalShops ?? 0,
  };
}

/** Slugs are subdomain labels: lowercase alphanumeric + hyphens, 3-63 chars, no leading/trailing hyphen. */
const SLUG_PATTERN = /^[a-z0-9]([a-z0-9-]{1,61}[a-z0-9])?$/;

export function isValidSlug(slug: string): boolean {
  return SLUG_PATTERN.test(slug);
}

export function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63);
}

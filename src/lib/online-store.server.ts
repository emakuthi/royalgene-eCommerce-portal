import { randomUUID } from 'crypto';
import { supabaseAdmin } from '@/lib/supabase-client';
import { FeatureCode, hasFeature } from '@/lib/entitlements/entitlement-service.server';
import { starterProfile, validateStoreProfile, withDefaults, type StoreProfile } from '@/lib/online-store-profile';

/**
 * A workspace's online store: the website the storefront (royalgene-eCommerce)
 * serves for it at <slug>.<STORE_ROOT_DOMAIN> or at its own domain. The
 * storefront reads Organization.storeEnabled/storeDomain and the workspace's
 * Settings rows; this is where the owner edits them.
 */

export const STORE_ROOT_DOMAIN = (process.env.STORE_ROOT_DOMAIN || 'store.royalgenegroup.co.ke').toLowerCase();

const PROFILE_KEY = 'store_profile';
const WHATSAPP_KEY = 'whatsapp_number';

export interface OnlineStore {
  /** Whether the workspace's plan (or a platform override) includes the online store. */
  allowed: boolean;
  enabled: boolean;
  /** https://<slug>.store.royalgenegroup.co.ke — always works once the store is on. */
  storeAddress: string;
  /** The workspace's own domain, e.g. "shop.co.ke" (no www.), or null. */
  domain: string | null;
  profile: StoreProfile;
  /** What's still missing before the store can go live ([] when ready). */
  profileProblems: string[];
  whatsappNumber: string;
  onlineOrdersShopId: string | null;
}

interface OrgRow {
  slug: string;
  name: string | null;
  tagline: string | null;
  logoUrl: string | null;
  storeEnabled: boolean | null;
  storeDomain: string | null;
  onlineOrdersShopId: string | null;
}

async function readOrg(orgId: string): Promise<OrgRow> {
  const { data, error } = await supabaseAdmin
    .from('Organization')
    .select('slug, name, tagline, logoUrl, storeEnabled, storeDomain, onlineOrdersShopId')
    .eq('id', orgId)
    .single();
  if (error || !data) throw new Error(error?.message || 'Workspace not found');
  return data as OrgRow;
}

async function readSetting(orgId: string, key: string): Promise<{ id: string; value: string } | null> {
  const { data, error } = await supabaseAdmin
    .from('Settings')
    .select('id, value')
    .eq('organizationId', orgId)
    .eq('key', key)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as { id: string; value: string } | null) ?? null;
}

async function writeSetting(orgId: string, key: string, value: string): Promise<void> {
  const existing = await readSetting(orgId, key);
  const { error } = await supabaseAdmin.from('Settings').upsert(
    { id: existing?.id ?? randomUUID(), organizationId: orgId, key, value, updated_at: new Date().toISOString() },
    { onConflict: 'id' },
  );
  if (error) throw new Error(error.message);
}

function parseJson(value: string | undefined): unknown {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/** The profile the storefront shows: the saved one, filled in from the workspace's name and logo. */
function effectiveProfile(org: OrgRow, saved: string | undefined): StoreProfile {
  // Logos uploaded to the workspace may be inline data; the store needs a real image address.
  const logoUrl = org.logoUrl && /^https:\/\//.test(org.logoUrl) ? org.logoUrl : null;
  return withDefaults(parseJson(saved), starterProfile({ ...org, logoUrl }));
}

export async function getOnlineStore(orgId: string): Promise<OnlineStore> {
  const [org, allowed, profileRow, whatsappRow] = await Promise.all([
    readOrg(orgId),
    hasFeature(orgId, FeatureCode.ONLINE_STORE),
    readSetting(orgId, PROFILE_KEY),
    readSetting(orgId, WHATSAPP_KEY),
  ]);
  const profile = effectiveProfile(org, profileRow?.value);
  return {
    allowed,
    enabled: Boolean(org.storeEnabled),
    storeAddress: `https://${org.slug}.${STORE_ROOT_DOMAIN}`,
    domain: org.storeDomain,
    profile,
    profileProblems: validateStoreProfile(profile).errors,
    whatsappNumber: whatsappRow?.value ?? '',
    onlineOrdersShopId: org.onlineOrdersShopId,
  };
}

const HOSTNAME = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const PHONE = /^\+?[0-9 ()-]{7,20}$/;

/** "https://WWW.Shop.co.ke/" → "shop.co.ke"; null for an empty value; throws on anything that isn't a domain. */
export function normalizeStoreDomain(input: unknown): string | null {
  if (input === null || input === undefined) return null;
  if (typeof input !== 'string') throw new OnlineStoreError('Enter a domain like shop.co.ke');
  const host = input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/\.$/, '')
    .replace(/^www\./, '');
  if (!host) return null;
  if (!HOSTNAME.test(host)) throw new OnlineStoreError('Enter a domain like shop.co.ke');
  // Our own domains are handed out by address (<slug>.store…), never claimed as a custom domain.
  if (host === 'royalgenegroup.co.ke' || host.endsWith('.royalgenegroup.co.ke')) {
    throw new OnlineStoreError(`Your store already has <name>.${STORE_ROOT_DOMAIN}; enter a domain you own.`);
  }
  return host;
}

export class OnlineStoreError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly problems: string[] = [],
  ) {
    super(message);
    this.name = 'OnlineStoreError';
  }
}

export interface OnlineStorePatch {
  enabled?: boolean;
  domain?: string | null;
  profile?: unknown;
  whatsappNumber?: string;
}

/** Apply an owner's changes. Throws OnlineStoreError for anything they need to fix. */
export async function updateOnlineStore(orgId: string, patch: OnlineStorePatch): Promise<OnlineStore> {
  const current = await getOnlineStore(orgId);

  let profile = current.profile;
  if (patch.profile !== undefined) {
    const { profile: checked, errors } = validateStoreProfile(patch.profile);
    // Turning the store on (or keeping it on) needs a complete profile; a draft may be saved while it's off.
    const willBeOn = patch.enabled ?? current.enabled;
    if (errors.length && willBeOn) throw new OnlineStoreError(errors[0], 400, errors);
    profile = errors.length ? withDefaults(patch.profile, current.profile) : checked;
  }

  if (patch.whatsappNumber !== undefined) {
    const n = patch.whatsappNumber.trim();
    if (n && !PHONE.test(n)) throw new OnlineStoreError('Enter a valid WhatsApp number, e.g. +254 726 532 387');
  }

  const orgChanges: Record<string, unknown> = {};
  if (patch.domain !== undefined) orgChanges.storeDomain = normalizeStoreDomain(patch.domain);
  if (patch.enabled !== undefined && patch.enabled !== current.enabled) {
    if (patch.enabled) {
      if (!current.allowed) {
        throw new OnlineStoreError('Your plan does not include an online store. Upgrade, or contact us to add it.', 403);
      }
      const problems = validateStoreProfile(profile).errors;
      if (problems.length) throw new OnlineStoreError(`Before going live: ${problems[0]}`, 400, problems);
    }
    orgChanges.storeEnabled = patch.enabled;
  }

  if (patch.profile !== undefined) await writeSetting(orgId, PROFILE_KEY, JSON.stringify(profile));
  if (patch.whatsappNumber !== undefined) await writeSetting(orgId, WHATSAPP_KEY, patch.whatsappNumber.trim());
  if (Object.keys(orgChanges).length) {
    const { error } = await supabaseAdmin.from('Organization').update(orgChanges).eq('id', orgId);
    if (error) {
      if (error.code === '23505') throw new OnlineStoreError('That domain is already used by another store.', 409);
      if (error.code === '23514') throw new OnlineStoreError('Enter a domain like shop.co.ke');
      throw new Error(error.message);
    }
  }
  return getOnlineStore(orgId);
}

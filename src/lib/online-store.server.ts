import { randomUUID } from 'crypto';
import { supabaseAdmin } from '@/lib/supabase-client';
import { getOnlineStoreAccess, type OnlineStoreAccess } from '@/lib/entitlements/entitlement-service.server';
import { getAddonPrice, isAddonTrialing, readStoreAddon } from '@/lib/store-addon.server';
import { isPlatformMpesaFor, isPlatformPaybillFor } from '@/lib/platform-mpesa.server';
import { mergeProfile, starterProfile, validateStoreProfile, withDefaults, type StoreProfile } from '@/lib/online-store-profile';
import { isMpesaEnabled } from '@/lib/mpesa-payments.server';
import { checkDomain, SERVER_IP } from '@/lib/domains.server';
import { dnsRecordName, wwwRecordName } from '@/lib/domains';

/**
 * A workspace's online store: the website the storefront (royalgene-eCommerce)
 * serves for it at <slug>.<STORE_ROOT_DOMAIN> or at its own domain. The
 * storefront reads Organization.storeEnabled/storeDomain and the workspace's
 * Settings rows; this is where the owner edits them.
 */

export const STORE_ROOT_DOMAIN = (process.env.STORE_ROOT_DOMAIN || 'store.royalgenegroup.co.ke').toLowerCase();

const PROFILE_KEY = 'store_profile';
const WHATSAPP_KEY = 'whatsapp_number';
const METHODS_KEY = 'payment_methods';
const DETAILS_KEY = 'payment_details';

/**
 * How shoppers pay, in the shapes the storefront's checkout and order pages
 * read (Settings payment_methods / payment_details):
 * - M-Pesa: with the workspace's Daraja keys (Settings → Integrations) the
 *   checkout sends a prompt to the shopper's phone; without them, or if the
 *   prompt fails, the order page shows these Paybill/Till details.
 * - Bank / card: the order page shows the bank details and asks the shopper to get in touch.
 * - Neither: shoppers send the order by WhatsApp or email and pay as agreed.
 */
export interface StorePayments {
  mpesaEnabled: boolean;
  mpesa: { instructions: string; businessName: string; businessPhone: string; paybillNumber: string; accountNumber: string; additionalInfo: string };
  bankEnabled: boolean;
  bank: { instructions: string; bankName: string; accountNumber: string; accountHolder: string; bankCode: string; swiftCode: string; additionalInfo: string };
  /** The workspace's Daraja keys are saved and active, so the checkout can prompt the shopper's phone. */
  promptsAvailable: boolean;
}

const EMPTY_MPESA: StorePayments['mpesa'] = { instructions: '', businessName: '', businessPhone: '', paybillNumber: '', accountNumber: '', additionalInfo: '' };
const EMPTY_BANK: StorePayments['bank'] = { instructions: '', bankName: '', accountNumber: '', accountHolder: '', bankCode: '', swiftCode: '', additionalInfo: '' };

/** Keeps only the known string fields, trimmed and capped. */
function pickStrings<T extends Record<string, string>>(shape: T, input: unknown): T {
  const src = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const out = { ...shape };
  for (const k of Object.keys(shape) as (keyof T)[]) {
    const v = src[k as string];
    if (typeof v === 'string') out[k] = v.trim().slice(0, 300) as T[keyof T];
  }
  return out;
}

/** How the website is paid for, and what the owner can buy (the online store add-on). */
export interface OnlineStoreAddonInfo {
  /** See OnlineStoreAccess: exempt, included and addon may go live. */
  access: OnlineStoreAccess;
  /** The add-on is for sale (its price is set up). */
  onSale: boolean;
  /** The one free trial hasn't been used yet. */
  trialAvailable: boolean;
  trialDays: number;
  /** In the free trial, with nothing paid yet. */
  trialing: boolean;
  trialEnd: string | null;
  paidThrough: string | null;
  interval: 'monthly' | 'annually' | null;
  /** A card subscription renews it by itself. */
  renewsByCard: boolean;
  /** M-Pesa is paid by a prompt from RoyalTrack's Paybill (POST /api/portal/billing/mpesa) rather than Paystack. */
  mpesaPrompt: boolean;
  /** ...and can also be paid from the owner's own M-Pesa menu with an account no. */
  mpesaPaybill: boolean;
  /** Prices in major units (KES), not cents. */
  monthlyPrice: number;
  annualPrice: number;
  currency: string;
}

export interface OnlineStore {
  /** Whether the workspace's plan, the add-on or a platform switch lets the website go live. */
  allowed: boolean;
  /** Paid for (the add-on outside its trial, the plan, or a platform switch): its own domain needs this. */
  paid: boolean;
  addon: OnlineStoreAddonInfo;
  enabled: boolean;
  /** https://<slug>.store.royalgenegroup.co.ke — always works once the store is on. */
  storeAddress: string;
  /** The workspace's own domain, e.g. "shop.co.ke" (no www.), or null. */
  domain: string | null;
  /**
   * For the own domain: the DNS records to set, and whether it reaches our server yet.
   * The VPS then issues its certificate within minutes (scripts/vps/custom-domains.sh).
   */
  domainSetup: {
    /** The A record's name at the registrar: "@" for the domain itself, "shop" for shop.myshop.co.ke. */
    aName: string;
    aRecord: string;
    /** The www. record's name: "www", or "www.shop" for a sub-address. */
    wwwName: string;
    wwwCname: string;
    connected: boolean;
    /** Where public DNS sends the domain while it isn't connected. */
    pointsTo: string[];
    /** The records go through Cloudflare's proxy; they must be "DNS only". */
    proxied: boolean;
  } | null;
  profile: StoreProfile;
  /** What's still missing before the store can go live ([] when ready). */
  profileProblems: string[];
  whatsappNumber: string;
  onlineOrdersShopId: string | null;
  payments: StorePayments;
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
  const org = await readOrg(orgId);
  const [access, addonRow, price, profileRow, whatsappRow, methodsRow, detailsRow, promptsAvailable, domainCheck] = await Promise.all([
    getOnlineStoreAccess(orgId),
    readStoreAddon(orgId),
    getAddonPrice(),
    readSetting(orgId, PROFILE_KEY),
    readSetting(orgId, WHATSAPP_KEY),
    readSetting(orgId, METHODS_KEY),
    readSetting(orgId, DETAILS_KEY),
    isMpesaEnabled(orgId).catch(() => false),
    org.storeDomain ? checkDomain(org.storeDomain).catch(() => null) : Promise.resolve(null),
  ]);
  const profile = effectiveProfile(org, profileRow?.value);
  const methods = (parseJson(methodsRow?.value) ?? {}) as { mpesa?: { enabled?: boolean }; card?: { enabled?: boolean } };
  const details = (parseJson(detailsRow?.value) ?? {}) as { mpesa?: unknown; card?: unknown };
  return {
    allowed: access === 'exempt' || access === 'included' || access === 'addon',
    paid: access === 'exempt' || access === 'included' || (access === 'addon' && !isAddonTrialing(addonRow)),
    addon: {
      access,
      onSale: Boolean(price),
      trialAvailable: Boolean(price && price.trialDays > 0) && !addonRow,
      trialDays: price?.trialDays ?? 0,
      trialing: isAddonTrialing(addonRow),
      trialEnd: addonRow?.trialEnd ?? null,
      paidThrough: addonRow?.paidThrough ?? null,
      interval: addonRow?.interval ?? null,
      renewsByCard: Boolean(addonRow?.paystackPlanCode),
      mpesaPrompt: isPlatformMpesaFor(orgId),
      mpesaPaybill: isPlatformPaybillFor(orgId),
      monthlyPrice: (price?.monthlyPriceKobo ?? 0) / 100,
      annualPrice: (price?.annualPriceKobo ?? 0) / 100,
      currency: price?.currency ?? 'KES',
    },
    enabled: Boolean(org.storeEnabled),
    storeAddress: `https://${org.slug}.${STORE_ROOT_DOMAIN}`,
    domain: org.storeDomain,
    domainSetup: org.storeDomain
      ? {
          aName: dnsRecordName(org.storeDomain),
          aRecord: SERVER_IP,
          wwwName: wwwRecordName(org.storeDomain),
          wwwCname: org.storeDomain,
          connected: Boolean(domainCheck?.reaches),
          pointsTo: domainCheck?.reaches ? [] : (domainCheck?.addresses ?? []),
          proxied: Boolean(domainCheck?.proxied),
        }
      : null,
    profile,
    profileProblems: validateStoreProfile(profile).errors,
    whatsappNumber: whatsappRow?.value ?? '',
    onlineOrdersShopId: org.onlineOrdersShopId,
    payments: {
      mpesaEnabled: Boolean(methods.mpesa?.enabled),
      mpesa: pickStrings(EMPTY_MPESA, details.mpesa),
      bankEnabled: Boolean(methods.card?.enabled),
      bank: pickStrings(EMPTY_BANK, details.card),
      promptsAvailable,
    },
  };
}

/** Saves how shoppers pay, keeping anything else stored in those settings (titles, descriptions). */
async function writePayments(orgId: string, input: unknown): Promise<void> {
  const src = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const mpesa = pickStrings(EMPTY_MPESA, src.mpesa);
  const bank = pickStrings(EMPTY_BANK, src.bank);
  const mpesaEnabled = src.mpesaEnabled === true;
  const bankEnabled = src.bankEnabled === true;
  if (mpesaEnabled && !mpesa.paybillNumber && !mpesa.businessPhone && !(await isMpesaEnabled(orgId).catch(() => false))) {
    throw new OnlineStoreError('Add your Paybill or Till number (or M-Pesa keys in Settings → Integrations) to take M-Pesa.');
  }
  if (bankEnabled && (!bank.bankName || !bank.accountNumber)) {
    throw new OnlineStoreError('Add the bank name and account number to take bank payments.');
  }
  const [methodsRow, detailsRow] = await Promise.all([readSetting(orgId, METHODS_KEY), readSetting(orgId, DETAILS_KEY)]);
  const methods = (parseJson(methodsRow?.value) ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const details = (parseJson(detailsRow?.value) ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const nextMethods = {
    ...methods,
    mpesa: { title: 'M-Pesa', description: 'Pay with M-Pesa', ...methods.mpesa, enabled: mpesaEnabled },
    card: { title: 'Bank transfer', description: 'Pay by bank transfer', ...methods.card, enabled: bankEnabled },
  };
  const nextDetails = { ...details, mpesa: { ...details.mpesa, ...mpesa }, card: { ...details.card, ...bank } };
  await writeSetting(orgId, METHODS_KEY, JSON.stringify(nextMethods));
  await writeSetting(orgId, DETAILS_KEY, JSON.stringify(nextDetails));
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
  payments?: unknown;
}

/** Apply an owner's changes. Throws OnlineStoreError for anything they need to fix. */
export async function updateOnlineStore(orgId: string, patch: OnlineStorePatch): Promise<OnlineStore> {
  const current = await getOnlineStore(orgId);

  let profile = current.profile;
  if (patch.profile !== undefined) {
    // An older app that doesn't send every section keeps the saved values of the ones it leaves out
    const incoming = mergeProfile(current.profile, patch.profile);
    const { profile: checked, errors } = validateStoreProfile(incoming);
    // Turning the store on (or keeping it on) needs a complete profile; a draft may be saved while it's off.
    const willBeOn = patch.enabled ?? current.enabled;
    if (errors.length && willBeOn) throw new OnlineStoreError(errors[0], 400, errors);
    profile = errors.length ? withDefaults(incoming, current.profile) : checked;
  }

  if (patch.whatsappNumber !== undefined) {
    const n = patch.whatsappNumber.trim();
    if (n && !PHONE.test(n)) throw new OnlineStoreError('Enter a valid WhatsApp number, e.g. +254 7XX XXX XXX');
  }

  const orgChanges: Record<string, unknown> = {};
  if (patch.domain !== undefined) {
    const storeDomain = normalizeStoreDomain(patch.domain);
    // Removing a domain is always fine; adding or changing one needs the store paid for
    if (storeDomain && storeDomain !== current.domain && !current.paid) {
      throw new OnlineStoreError('Pay for the online store to use your own domain.', 403);
    }
    orgChanges.storeDomain = storeDomain;
  }
  if (patch.enabled !== undefined && patch.enabled !== current.enabled) {
    if (patch.enabled) {
      if (!current.allowed) {
        throw new OnlineStoreError('Start the free trial or pay for the online store to switch your website on.', 403);
      }
      const problems = validateStoreProfile(profile).errors;
      if (problems.length) throw new OnlineStoreError(`Before going live: ${problems[0]}`, 400, problems);
    }
    orgChanges.storeEnabled = patch.enabled;
  }

  if (patch.payments !== undefined) await writePayments(orgId, patch.payments);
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

/**
 * The online store's profile (brand, business details, socials, delivery),
 * edited here and shown by the storefront (royalgene-eCommerce).
 * Keep in step with the storefront's src/lib/store-profile.ts: this is a copy
 * of its types, defaults and validation, so both sides accept the same profile.
 */

export interface StoreProfile {
  brand: {
    /** Main brand colour, #RRGGBB */
    primaryColor: string;
    /** Logo mark image URL (site path or Supabase Storage URL) */
    logoUrl: string;
    /** Wordmark next to the logo, e.g. "RoyalGene" */
    wordmark: string;
    /** Small line under the wordmark, e.g. "Collection" */
    tagline: string;
  };
  business: {
    /** Name used in sentences, policies and page titles */
    name: string;
    email: string;
    /** Display format, e.g. "+254 726 532 387" */
    phone: string;
    /** City/area shown publicly, e.g. "Nairobi, Kenya" */
    location: string;
    /** Optional street/building address */
    address: string;
    /** Opening hours, one line per entry, e.g. "Mon – Sat: 9 AM – 6 PM" */
    hours: string;
  };
  social: {
    instagram: string;
    facebook: string;
    tiktok: string;
  };
  delivery: {
    /** Lowest delivery fee in KES; 0 means delivery is free */
    fromKES: number;
  };
}

export const DEFAULT_STORE_PROFILE: StoreProfile = {
  brand: {
    primaryColor: '#DC1F5C',
    logoUrl: '/logo-mark.png',
    wordmark: 'RoyalGene',
    tagline: 'Collection',
  },
  business: {
    name: 'Royal Gene Collection',
    email: 'royalgenecollections@gmail.com',
    phone: '+254 726 532 387',
    location: 'Nairobi, Kenya',
    address: '',
    hours: 'Mon – Sat: 9 AM – 6 PM\nSunday: 10 AM – 4 PM',
  },
  social: {
    instagram: 'https://instagram.com/royalgenecollection',
    facebook: 'https://facebook.com/royalgenecollection',
    tiktok: '',
  },
  delivery: {
    fromKES: 100,
  },
};

// ---------------------------------------------------------------------------
// Validation

const HEX = /^#[0-9a-f]{6}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^\+?[0-9 ()-]{7,20}$/;

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function httpsUrl(value: unknown): string | null {
  const v = text(value, 300);
  if (!v) return '';
  try {
    const u = new URL(v);
    return u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

/** A site path ("/logo-mark.png") or an https image URL */
function imageUrl(value: unknown): string | null {
  const v = text(value, 500);
  if (v.startsWith('/') && !v.startsWith('//')) return v;
  return httpsUrl(v) || null;
}

/**
 * Validate an admin-submitted profile. Unknown keys are dropped; anything
 * invalid is reported so the admin sees exactly what to fix.
 */
export function validateStoreProfile(input: unknown): { profile: StoreProfile; errors: string[] } {
  const src = (input && typeof input === 'object' ? input : {}) as Record<string, Record<string, unknown>>;
  const brand = src.brand ?? {};
  const business = src.business ?? {};
  const social = src.social ?? {};
  const delivery = src.delivery ?? {};
  const errors: string[] = [];

  const primaryColor = text(brand.primaryColor, 7);
  if (!HEX.test(primaryColor)) errors.push('Brand colour must be a hex colour like #DC1F5C.');

  const logoUrl = imageUrl(brand.logoUrl);
  if (!logoUrl) errors.push('Logo must be an uploaded image or a site path.');

  const wordmark = text(brand.wordmark, 30);
  if (!wordmark) errors.push('Logo text is required.');

  const name = text(business.name, 80);
  if (!name) errors.push('Business name is required.');

  const email = text(business.email, 120);
  if (!EMAIL.test(email)) errors.push('Enter a valid email address.');

  const phone = text(business.phone, 20);
  if (!PHONE.test(phone)) errors.push('Enter a valid phone number, e.g. +254 726 532 387.');

  const location = text(business.location, 80);
  if (!location) errors.push('Location is required, e.g. Nairobi, Kenya.');

  const socials = { instagram: httpsUrl(social.instagram), facebook: httpsUrl(social.facebook), tiktok: httpsUrl(social.tiktok) };
  for (const [k, v] of Object.entries(socials)) {
    if (v === null) errors.push(`${k[0].toUpperCase()}${k.slice(1)} link must start with https://`);
  }

  const fromKES = Number(delivery.fromKES);
  if (!Number.isFinite(fromKES) || fromKES < 0 || fromKES > 100000) errors.push('Delivery fee must be between 0 and 100,000.');

  return {
    errors,
    profile: {
      brand: { primaryColor: primaryColor.toUpperCase(), logoUrl: logoUrl || '', wordmark, tagline: text(brand.tagline, 30) },
      business: {
        name,
        email,
        phone,
        location,
        address: text(business.address, 160),
        hours: text(business.hours, 160),
      },
      social: { instagram: socials.instagram || '', facebook: socials.facebook || '', tiktok: socials.tiktok || '' },
      delivery: { fromKES: Math.round(fromKES) },
    },
  };
}

/**
 * Read a stored (possibly older or partial) profile. Each stored field is kept
 * only if it is valid on its own, so one bad value can't break the site.
 */
export function withDefaults(stored: unknown, base: StoreProfile = DEFAULT_STORE_PROFILE): StoreProfile {
  const s = (stored && typeof stored === 'object' ? stored : {}) as Record<string, Record<string, unknown> | undefined>;
  // A new store's starting profile may itself be incomplete (no phone yet):
  // a stored field is kept when it adds no problem of its own.
  const known = new Set(validateStoreProfile(base).errors);
  let result: StoreProfile = base;
  for (const section of Object.keys(base) as (keyof StoreProfile)[]) {
    for (const field of Object.keys(base[section])) {
      const value = s[section]?.[field];
      if (value === undefined) continue;
      const candidate = { ...result, [section]: { ...result[section], [field]: value } };
      const { profile, errors } = validateStoreProfile(candidate);
      if (errors.every((e) => known.has(e))) result = { ...result, [section]: { ...result[section], [field]: profile[section][field as never] } };
    }
  }
  return result;
}

/**
 * Where a store without a saved profile starts: its RoyalTrack business name
 * and logo, and nothing that belongs to another store.
 */
export function starterProfile(org: { name?: string | null; tagline?: string | null; logoUrl?: string | null }): StoreProfile {
  const name = (org.name ?? '').trim().slice(0, 80) || 'Our store';
  return {
    brand: { primaryColor: '#2563EB', logoUrl: org.logoUrl?.trim() || '', wordmark: name.slice(0, 30), tagline: (org.tagline ?? '').trim().slice(0, 30) },
    business: { name, email: '', phone: '', location: 'Kenya', address: '', hours: '' },
    social: { instagram: '', facebook: '', tiktok: '' },
    delivery: { fromKES: DEFAULT_STORE_PROFILE.delivery.fromKES },
  };
}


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
    /** Display format, e.g. "+254 7XX XXX XXX" */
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
  content: {
    /** One or two sentences on what the store sells: search results, home page, footer */
    description: string;
    /** What the home page title says after the store name, e.g. "Women's Dresses & Shoes in Kenya" */
    title: string;
    /** The kind of shop, for search engines (a schema.org type from STORE_TYPES) */
    storeType: string;
    /** Days after delivery a shopper may return an item; 0 = only faulty or wrong items */
    returnDays: number;
  };
  marketing: {
    /** Google Ads "order placed" conversion, "AW-123456789/AbC-dEf"; empty = no Google Ads tag */
    googleAdsConversion: string;
    /** Google Ads "add to cart" conversion in the same account; empty = not counted */
    googleAdsAddToCart: string;
    /** Google Ads "begin checkout" conversion in the same account; empty = not counted */
    googleAdsBeginCheckout: string;
    /** Extra Google tag loaded on every page: Analytics "G-…" or an Ads "AW-…" account; empty = none */
    googleTagId: string;
    /** Google Search Console HTML-tag verification code */
    googleVerification: string;
  };
}

/** Kinds of shop a store can be, as schema.org types with the name owners see */
export const STORE_TYPES: { value: string; label: string }[] = [
  { value: 'Store', label: 'General shop' },
  { value: 'ClothingStore', label: 'Clothing & fashion' },
  { value: 'ShoeStore', label: 'Shoes' },
  { value: 'JewelryStore', label: 'Jewellery & accessories' },
  { value: 'HealthAndBeautyBusiness', label: 'Beauty & cosmetics' },
  { value: 'ElectronicsStore', label: 'Electronics & phones' },
  { value: 'ComputerStore', label: 'Computers' },
  { value: 'GroceryStore', label: 'Groceries & supermarket' },
  { value: 'HardwareStore', label: 'Hardware & building' },
  { value: 'HomeGoodsStore', label: 'Home & kitchen' },
  { value: 'FurnitureStore', label: 'Furniture' },
  { value: 'BookStore', label: 'Books & stationery' },
  { value: 'SportingGoodsStore', label: 'Sports' },
  { value: 'ToyStore', label: 'Toys & baby' },
  { value: 'PetStore', label: 'Pets' },
  { value: 'AutoPartsStore', label: 'Motor spares' },
];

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
    phone: '',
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
  content: {
    description: 'Dresses, shoes and premium fabrics, curated for women who dress with intent.',
    title: "Women's Dresses & Shoes in Kenya",
    storeType: 'ClothingStore',
    returnDays: 7,
  },
  marketing: {
    googleAdsConversion: '',
    googleAdsAddToCart: '',
    googleAdsBeginCheckout: '',
    googleTagId: '',
    googleVerification: '',
  },
};

// ---------------------------------------------------------------------------
// Validation

const HEX = /^#[0-9a-f]{6}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CONTACT_IN_TEXT = /[^\s@]+@[^\s@]+\.[a-z]{2,}|https?:\/\/|www\./i;
const PHONE = /^\+?[0-9 ()-]{7,20}$/;
const ADS_CONVERSION = /^AW-\d{6,15}\/[\w-]{4,40}$/;
const GOOGLE_TAG = /^(G|AW|GT)-[A-Z0-9]{4,20}$/;
const VERIFICATION = /^[\w-]{10,100}$/;

/** The Search Console code, also when the whole <meta ... content="..."> tag is pasted */
function verificationCode(value: unknown): string {
  const v = text(value, 300);
  return /content=["']([^"']+)["']/i.exec(v)?.[1]?.trim() ?? v;
}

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
  const content = src.content ?? {};
  const marketing = src.marketing ?? {};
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
  if (!PHONE.test(phone)) errors.push('Enter a valid phone number, e.g. +254 7XX XXX XXX.');

  const location = text(business.location, 80);
  if (!location) errors.push('Location is required, e.g. Nairobi, Kenya.');

  const socials = { instagram: httpsUrl(social.instagram), facebook: httpsUrl(social.facebook), tiktok: httpsUrl(social.tiktok) };
  for (const [k, v] of Object.entries(socials)) {
    if (v === null) errors.push(`${k[0].toUpperCase()}${k.slice(1)} link must start with https://`);
  }

  const fromKES = Number(delivery.fromKES);
  if (!Number.isFinite(fromKES) || fromKES < 0 || fromKES > 100000) errors.push('Delivery fee must be between 0 and 100,000.');

  const storeType = text(content.storeType, 40) || 'Store';
  if (!STORE_TYPES.some((t) => t.value === storeType)) errors.push('Choose what kind of shop this is.');

  // The title and description go into the browser tab and Google results; contact details belong in the business section.
  for (const [label, value] of [['Store title', content.title], ['Store description', content.description]] as const) {
    if (CONTACT_IN_TEXT.test(text(value, 300))) errors.push(`${label} shouldn't contain an email address or web link.`);
  }

  const returnDays = Number(content.returnDays ?? 0);
  if (!Number.isInteger(returnDays) || returnDays < 0 || returnDays > 90) errors.push('Returns window must be 0 to 90 days.');

  const googleAdsConversion = text(marketing.googleAdsConversion, 60);
  if (googleAdsConversion && !ADS_CONVERSION.test(googleAdsConversion)) {
    errors.push('Google Ads conversion must look like AW-123456789/AbCdEf.');
  }
  const googleAdsAddToCart = text(marketing.googleAdsAddToCart, 60);
  if (googleAdsAddToCart && !ADS_CONVERSION.test(googleAdsAddToCart)) {
    errors.push('Add to cart conversion must look like AW-123456789/AbCdEf.');
  }
  const googleAdsBeginCheckout = text(marketing.googleAdsBeginCheckout, 60);
  if (googleAdsBeginCheckout && !ADS_CONVERSION.test(googleAdsBeginCheckout)) {
    errors.push('Begin checkout conversion must look like AW-123456789/AbCdEf.');
  }
  // The store loads one Google tag, so every conversion has to be in that one Ads account
  const adsAccounts = new Set(
    [googleAdsConversion, googleAdsAddToCart, googleAdsBeginCheckout].filter((c) => ADS_CONVERSION.test(c)).map((c) => c.split('/')[0]),
  );
  if (adsAccounts.size > 1) errors.push('All Google Ads conversions must be from the same account (the same AW-… number).');
  const googleTagId = text(marketing.googleTagId, 30).toUpperCase();
  if (googleTagId && !GOOGLE_TAG.test(googleTagId)) errors.push('Google tag ID must look like G-ABC123XYZ or AW-123456789.');
  const googleVerification = verificationCode(marketing.googleVerification);
  if (googleVerification && !VERIFICATION.test(googleVerification)) errors.push('Enter the Google verification code (the content="…" value).');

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
      content: {
        description: text(content.description, 300),
        title: text(content.title, 70),
        storeType,
        returnDays: Number.isInteger(returnDays) ? returnDays : 0,
      },
      marketing: { googleAdsConversion, googleAdsAddToCart, googleAdsBeginCheckout, googleTagId, googleVerification },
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
    content: { description: '', title: '', storeType: 'Store', returnDays: 0 },
    marketing: { googleAdsConversion: '', googleAdsAddToCart: '', googleAdsBeginCheckout: '', googleTagId: '', googleVerification: '' },
  };
}

/**
 * A profile change from an older client (one that doesn't know about every
 * section or field) keeps the current values of the ones it leaves out.
 */
export function mergeProfile(current: StoreProfile, input: unknown): Record<string, unknown> {
  const src = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const merged: Record<string, unknown> = { ...current };
  for (const key of Object.keys(current) as (keyof StoreProfile)[]) {
    const value = src[key];
    if (value === undefined) continue;
    // Field by field too, so fields added after the client was built (e.g. Ads codes) survive its save
    merged[key] = value && typeof value === 'object' && !Array.isArray(value) ? { ...current[key], ...value } : value;
  }
  return merged;
}

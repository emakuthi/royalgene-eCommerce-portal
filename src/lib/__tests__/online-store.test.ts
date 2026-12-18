import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/supabase-client', () => ({ supabaseAdmin: {} }));
vi.mock('@/lib/entitlements/entitlement-service.server', () => ({ FeatureCode: { ONLINE_STORE: 'ONLINE_STORE' }, hasFeature: vi.fn() }));

describe('normalizeStoreDomain', () => {
  it('keeps just the domain, lowercased and without www', async () => {
    const { normalizeStoreDomain } = await import('../online-store.server');
    expect(normalizeStoreDomain('https://WWW.MyShop.co.ke/products?x=1')).toBe('myshop.co.ke');
    expect(normalizeStoreDomain('shop.example.com.')).toBe('shop.example.com');
    expect(normalizeStoreDomain('  ')).toBeNull();
    expect(normalizeStoreDomain(null)).toBeNull();
  });

  it('refuses things that are not a domain, and our own domains', async () => {
    const { normalizeStoreDomain } = await import('../online-store.server');
    for (const bad of ['myshop', 'my shop.co.ke', '-shop.co.ke', 'shop.co.ke:8080x', 'royalgenegroup.co.ke', 'other.store.royalgenegroup.co.ke']) {
      expect(() => normalizeStoreDomain(bad), bad).toThrow();
    }
  });
});

describe('store profile content (kept in step with the storefront)', () => {
  it("a save from an app that doesn't know the newer sections keeps them", async () => {
    const { DEFAULT_STORE_PROFILE, mergeProfile, validateStoreProfile } = await import('@/lib/online-store-profile');
    const saved = {
      ...DEFAULT_STORE_PROFILE,
      business: { ...DEFAULT_STORE_PROFILE.business, phone: '+254 700 000 000' },
      content: { ...DEFAULT_STORE_PROFILE.content, description: 'Fresh fruit daily.', returnDays: 3 },
      marketing: { ...DEFAULT_STORE_PROFILE.marketing, googleAdsConversion: 'AW-123456789/AbCdEf' },
    };
    const { content: _c, marketing: _m, ...fromOldApp } = { ...saved, business: { ...saved.business, name: 'Renamed' } };
    const { profile, errors } = validateStoreProfile(mergeProfile(saved, fromOldApp));
    expect(errors).toEqual([]);
    expect(profile.business.name).toBe('Renamed');
    expect(profile.content).toMatchObject({ description: 'Fresh fruit daily.', returnDays: 3 });
    expect(profile.marketing.googleAdsConversion).toBe('AW-123456789/AbCdEf');
  });

  it('takes add to cart and begin checkout conversions only from the same Ads account', async () => {
    const { DEFAULT_STORE_PROFILE, validateStoreProfile } = await import('@/lib/online-store-profile');
    const marketing = {
      googleAdsConversion: 'AW-123456789/Order',
      googleAdsAddToCart: 'AW-123456789/Cart',
      googleAdsBeginCheckout: 'AW-123456789/Checkout',
      googleTagId: 'G-ABC123XYZ',
      googleVerification: '',
    };
    const base = { ...DEFAULT_STORE_PROFILE, business: { ...DEFAULT_STORE_PROFILE.business, phone: '+254 700 000 000' } };
    const ok = validateStoreProfile({ ...base, marketing });
    expect(ok.errors).toEqual([]);
    expect(ok.profile.marketing).toEqual(marketing);
    const mixed = validateStoreProfile({ ...base, marketing: { ...marketing, googleAdsAddToCart: 'AW-999999999/Cart' } });
    expect(mixed.errors).toContain('All Google Ads conversions must be from the same account (the same AW-… number).');
    const badTag = validateStoreProfile({ ...base, marketing: { ...marketing, googleTagId: 'UA-1234-1' } });
    expect(badTag.errors).toContain('Google tag ID must look like G-ABC123XYZ or AW-123456789.');
  });

  it('a save from an app that knows fewer marketing fields keeps the newer ones', async () => {
    const { DEFAULT_STORE_PROFILE, mergeProfile } = await import('@/lib/online-store-profile');
    const saved = {
      ...DEFAULT_STORE_PROFILE,
      marketing: { ...DEFAULT_STORE_PROFILE.marketing, googleAdsConversion: 'AW-123456789/Order', googleAdsAddToCart: 'AW-123456789/Cart' },
    };
    const merged = mergeProfile(saved, { marketing: { googleAdsConversion: 'AW-123456789/Order2', googleVerification: '' } });
    expect(merged.marketing).toMatchObject({ googleAdsConversion: 'AW-123456789/Order2', googleAdsAddToCart: 'AW-123456789/Cart' });
  });

  it('keeps contact details out of the title and description', async () => {
    const { DEFAULT_STORE_PROFILE, validateStoreProfile } = await import('@/lib/online-store-profile');
    const withContent = (content: Record<string, unknown>) => ({
      ...DEFAULT_STORE_PROFILE,
      business: { ...DEFAULT_STORE_PROFILE.business, phone: '+254 700 000 000' },
      content: { ...DEFAULT_STORE_PROFILE.content, ...content },
    });
    expect(validateStoreProfile(withContent({ title: 'shop@mailinator.com' })).errors).toContain("Store title shouldn't contain an email address or web link.");
    expect(validateStoreProfile(withContent({ description: 'See www.myshop.co.ke' })).errors).toContain("Store description shouldn't contain an email address or web link.");
    expect(validateStoreProfile(withContent({ title: 'Dresses & Shoes in Nairobi' })).errors).toEqual([]);
  });
});

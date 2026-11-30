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

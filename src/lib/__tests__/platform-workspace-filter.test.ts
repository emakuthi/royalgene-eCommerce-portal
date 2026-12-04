import { describe, expect, it } from 'vitest';
import { filterWorkspaces, workspaceUsage, type OrganizationWithCounts } from '../platform';

const NOW = Date.parse('2026-12-04T10:00:00Z');
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString();

const org = (over: Partial<OrganizationWithCounts>): OrganizationWithCounts => ({
  id: 'id', name: 'Shop', slug: 'shop', status: 'active', planTier: 'starter', customDomain: null,
  userCount: 1, shopCount: 1, productCount: 0, saleCount: 0, lastSaleAt: null, lastSeenAt: null, adminEmails: [],
  ...over,
} as OrganizationWithCounts);

const mart = org({ id: 'a40bdd56', name: 'Baraka Mini Mart', slug: 'showcase-mart', productCount: 40, saleCount: 120, lastSaleAt: daysAgo(2), adminEmails: ['royaltrack.mart@mailinator.com'] });
const quiet = org({ id: 'q1', name: 'Mama Njeri Boutique', slug: 'njeri', planTier: 'free', productCount: 5, saleCount: 1, lastSaleAt: daysAgo(90), lastSeenAt: daysAgo(60) });
const review = org({ id: 'r1', name: 'Play Review', slug: 'play-review', planTier: 'free', status: 'pending_verification', adminEmails: ['emakuthi+playreview@gmail.com'] });

describe('workspaceUsage', () => {
  it('is unused with no products and no sales, whatever the logins', () => {
    expect(workspaceUsage(org({ lastSeenAt: daysAgo(1) }), NOW)).toBe('unused');
  });

  it('is active after a sale or a sign-in in the last 30 days, quiet otherwise', () => {
    expect(workspaceUsage(mart, NOW)).toBe('active');
    expect(workspaceUsage(org({ productCount: 3, lastSeenAt: daysAgo(10) }), NOW)).toBe('active');
    expect(workspaceUsage(quiet, NOW)).toBe('quiet');
    expect(workspaceUsage(org({ productCount: 3 }), NOW)).toBe('quiet');
  });
});

describe('filterWorkspaces', () => {
  const all = [mart, quiet, review];

  it('searches name, address, id and admin email, ignoring case', () => {
    expect(filterWorkspaces(all, { query: 'baraka' }, NOW)).toEqual([mart]);
    expect(filterWorkspaces(all, { query: 'SHOWCASE' }, NOW)).toEqual([mart]);
    expect(filterWorkspaces(all, { query: 'playreview@' }, NOW)).toEqual([review]);
    expect(filterWorkspaces(all, { query: 'q1' }, NOW)).toEqual([quiet]);
  });

  it('filters by status, plan and usage together', () => {
    expect(filterWorkspaces(all, { plan: 'free' }, NOW)).toEqual([quiet, review]);
    expect(filterWorkspaces(all, { plan: 'free', usage: 'unused' }, NOW)).toEqual([review]);
    expect(filterWorkspaces(all, { status: 'pending_verification' }, NOW)).toEqual([review]);
    expect(filterWorkspaces(all, { query: '', status: 'all', plan: 'all', usage: 'all' }, NOW)).toEqual(all);
  });
});

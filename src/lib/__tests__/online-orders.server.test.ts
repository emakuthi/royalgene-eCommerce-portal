import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('../supabase-db', () => ({ syncProductStockFromShopStocks: vi.fn(async () => undefined) }));
vi.mock('../currency.server', () => ({ getOrgCurrency: async () => ({ currency: 'KES' }) }));
vi.mock('../variant-stock.server', () => ({
  validateVariantRemoval: async () => ({ needsVariant: false }),
  decrementCell: async () => ({ ok: true, remaining: 0 }),
}));
const deleteSales = vi.fn(async (_org: string, ids: string[]) => ({ deleted: ids, notFound: [], failed: [] }));
vi.mock('../sale-delete.server', () => ({ deleteSalesInOrg: (org: string, ids: string[]) => deleteSales(org, ids) }));
vi.mock('../shop-stock.server', () => ({
  adjustShopStock: async (id: string, delta: number) => {
    const row = db.ShopStock.find((r) => r.id === id)!;
    const before = Number(row.quantity);
    row.quantity = Math.max(0, before + delta);
    return { ok: true, before, after: row.quantity };
  },
}));

type Row = Record<string, unknown>;
let db: Record<string, Row[]>;

/** Just enough of the PostgREST builder for the queries online-orders.server makes. */
function query(table: string) {
  const preds: Array<(r: Row) => boolean> = [];
  let patch: Row | null = null;
  let limit = Infinity;
  const rows = () => (db[table] ??= []).filter((r) => preds.every((p) => p(r))).slice(0, limit);
  const q: Record<string, unknown> = {
    select: () => q,
    order: () => q,
    limit: (n: number) => { limit = n; return q; },
    eq: (c: string, v: unknown) => { preds.push((r) => r[c] === v); return q; },
    neq: (c: string, v: unknown) => { preds.push((r) => r[c] !== v); return q; },
    is: (c: string, v: null) => { preds.push((r) => (r[c] ?? null) === v); return q; },
    not: (c: string, _op: string, _v: null) => { preds.push((r) => r[c] != null); return q; },
    in: (c: string, vs: unknown[]) => { preds.push((r) => vs.includes(r[c])); return q; },
    gte: (c: string, v: string) => { preds.push((r) => new Date(String(r[c])) >= new Date(v)); return q; },
    ilike: (c: string, v: string) => { preds.push((r) => String(r[c] ?? '').toLowerCase() === v.toLowerCase()); return q; },
    or: (expr: string) => {
      const alts = expr.split(',').map((a) => a.split('.'));
      preds.push((r) => alts.some(([c, , v]) => r[c] === v));
      return q;
    },
    update: (p: Row) => { patch = p; return q; },
    insert: async (newRows: Row[]) => { (db[table] ??= []).push(...newRows.map((r) => ({ ...r }))); return { error: null }; },
    maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
    then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: run(), error: null, count: rows().length }).then(resolve),
  };
  function run(): Row[] {
    const matched = rows();
    if (patch) for (const r of matched) Object.assign(r, patch);
    return matched;
  }
  return q;
}

vi.mock('../supabase-client', () => ({ supabaseAdmin: { from: (t: string) => query(t) } }));

import { syncOnlineOrderSales, setOrderStatus } from '../online-orders.server';

const ORG = 'org-1';
const SINCE = '2026-11-30T08:00:00.000Z';
const order = (over: Row = {}): Row => ({
  id: '11111111-1111-4111-8111-111111111111',
  organizationId: ORG,
  orderNumber: 'RG-1001',
  guestName: 'Amina',
  guestPhone: '0712000000',
  items: [{ productId: 'p-1', productName: 'Red dress', quantity: 2, price: 1500, size: '', color: '' }],
  total: 3000,
  status: 'pending',
  paymentMethod: 'mpesa',
  paymentStatus: 'completed',
  createdAt: '2026-11-30T09:00:00+00:00',
  saleRecordedAt: null,
  ...over,
});

beforeEach(() => {
  deleteSales.mockClear();
  db = {
    Organization: [{ id: ORG, onlineOrdersShopId: 'shop-online', onlineOrdersSince: SINCE }],
    Product: [{ id: 'p-1', organizationId: ORG, name: 'Red dress', sku: 'RD-1', costPrice: 900, kind: 'product', deletedAt: null }],
    ShopStock: [
      { id: 'ss-online', organizationId: ORG, shopId: 'shop-online', productId: 'p-1', quantity: 5, deletedAt: null },
      { id: 'ss-town', organizationId: ORG, shopId: 'shop-town', productId: 'p-1', quantity: 9, deletedAt: null },
    ],
    PortalUser: [{ id: 'pu-1', organizationId: ORG, shopId: 'shop-online' }],
    Order: [order()],
    SalesEntry: [],
    StockTransaction: [],
  };
});

describe('website orders become sales', () => {
  it('records a paid order in the online shop and takes its stock off', async () => {
    expect(await syncOnlineOrderSales()).toEqual({ recorded: 1, reversed: 0 });
    expect(db.SalesEntry).toHaveLength(1);
    expect(db.SalesEntry[0]).toMatchObject({
      organizationId: ORG, shopId: 'shop-online', portalUserId: 'pu-1', productId: 'p-1', quantity: 2,
      unitPrice: 1500, totalAmount: 3000, baseAmount: 3000, costPrice: 900, currency: 'KES',
      paymentMethod: 'M-Pesa', customerName: 'Amina', notes: 'Website order RG-1001',
      saleGroupId: '11111111-1111-4111-8111-111111111111',
    });
    expect(db.ShopStock[0].quantity).toBe(3);
    expect(db.StockTransaction[0]).toMatchObject({ shopStockId: 'ss-online', quantity: -2, reason: 'Website order' });
    expect(db.Order[0].saleRecordedAt).toBeTruthy();
    expect(db.Order[0].saleShopId).toBe('shop-online');
  });

  it('records an order once, however often it runs', async () => {
    await syncOnlineOrderSales();
    await syncOnlineOrderSales(ORG);
    expect(db.SalesEntry).toHaveLength(1);
  });

  it('leaves unpaid orders and orders placed before the shop was picked alone', async () => {
    db.Order = [order({ paymentStatus: 'pending' }), order({ id: 'o-old', createdAt: '2026-11-29T09:00:00+00:00' })];
    expect(await syncOnlineOrderSales()).toEqual({ recorded: 0, reversed: 0 });
    expect(db.SalesEntry).toHaveLength(0);
  });

  it('does nothing for a workspace that has not picked an online shop', async () => {
    db.Organization[0].onlineOrdersShopId = null;
    expect(await syncOnlineOrderSales()).toEqual({ recorded: 0, reversed: 0 });
  });

  it('takes the stock from another shop when the online shop is short', async () => {
    db.ShopStock[0].quantity = 1;
    await syncOnlineOrderSales();
    expect(db.SalesEntry[0].shopId).toBe('shop-town');
    expect(db.ShopStock[1].quantity).toBe(7);
  });

  it('still records the sale, with a note, when no shop has the stock', async () => {
    db.ShopStock.forEach((r) => { r.quantity = 0; });
    await syncOnlineOrderSales();
    expect(db.SalesEntry[0].shopId).toBe('shop-online');
    expect(db.StockTransaction).toHaveLength(0);
    expect(String(db.Order[0].saleNote)).toMatch(/not enough stock/);
  });

  it('gives the stock back when a recorded order is cancelled', async () => {
    await syncOnlineOrderSales();
    const saleId = db.SalesEntry[0].id;
    const result = await setOrderStatus(ORG, '11111111-1111-4111-8111-111111111111', 'cancelled');
    expect(result.ok).toBe(true);
    expect(deleteSales).toHaveBeenCalledWith(ORG, [saleId]);
    expect(db.Order[0].saleRecordedAt).toBeNull();
    // Cancelled stays cancelled: the next run doesn't record it again.
    await syncOnlineOrderSales();
    expect(db.SalesEntry).toHaveLength(1);
  });

  it('refuses an unknown status', async () => {
    expect(await setOrderStatus(ORG, 'x', 'lost')).toMatchObject({ ok: false, status: 400 });
  });
});

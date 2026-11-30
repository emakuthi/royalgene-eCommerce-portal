import 'server-only';
import { v4 as uuidv4 } from 'uuid';
import { supabaseAdmin } from './supabase-client';
import { syncProductStockFromShopStocks } from './supabase-db';
import { adjustShopStock } from './shop-stock.server';
import { decrementCell, validateVariantRemoval } from './variant-stock.server';
import { deleteSalesInOrg } from './sale-delete.server';
import { getOrgCurrency } from './currency.server';
import { isValidClientId } from './sync/syncable-entities';
import logger from './logger';

/**
 * Orders placed on a workspace's own website (the royalgene-eCommerce
 * storefront writes them to the shared "Order" table). The workspace picks the
 * shop that fulfils them; from then on each paid order becomes sales in that
 * shop, which takes the stock off and puts it in reports and on the phones.
 * Only orders placed after the shop was picked count, so orders someone already
 * entered by hand before aren't recorded twice. A recorded order that is
 * cancelled (or whose payment fails) later has its sales deleted, which gives
 * the stock back.
 */

export const ORDER_STATUSES = ['pending', 'processing', 'shipped', 'delivered', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export interface OnlineOrderItem {
  productId: string;
  productName: string;
  productImage: string | null;
  quantity: number;
  size: string | null;
  color: string | null;
  price: number;
}

export interface OnlineOrder {
  id: string;
  orderNumber: string;
  customerName: string | null;
  customerPhone: string | null;
  customerEmail: string | null;
  deliveryAddress: string | null;
  items: OnlineOrderItem[];
  total: number;
  status: string;
  paymentMethod: string | null;
  paymentStatus: string;
  paymentReference: string | null;
  createdAt: string;
  /** When its sales were recorded; null while it hasn't been (unpaid, or placed before the shop was picked). */
  saleRecordedAt: string | null;
  saleShopId: string | null;
  /** What didn't go to plan while recording (e.g. no stock found), for the admin. */
  saleNote: string | null;
}

export interface OnlineOrderSettings {
  shopId: string | null;
  /** Orders placed from this moment are recorded as sales. */
  since: string | null;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

function parseJson(v: unknown): unknown {
  if (typeof v !== 'string') return v;
  try {
    return JSON.parse(v);
  } catch {
    return null;
  }
}

function mapItems(raw: unknown): OnlineOrderItem[] {
  const items = parseJson(raw);
  if (!Array.isArray(items)) return [];
  return items.map((i: Record<string, unknown>) => ({
    productId: String(i.productId ?? ''),
    productName: str(i.productName) ?? 'Item',
    productImage: str(i.productImage),
    quantity: num(i.quantity),
    size: str(i.size),
    color: str(i.color),
    price: num(i.price),
  }));
}

export function mapOrder(row: Record<string, unknown>): OnlineOrder {
  const address = (parseJson(row.shippingAddress) ?? {}) as Record<string, unknown>;
  const place = [address.street, address.city, address.state].map(str).filter(Boolean).join(', ');
  return {
    id: String(row.id),
    orderNumber: String(row.orderNumber ?? row.id),
    customerName: str(row.guestName) ?? str(address.name),
    customerPhone: str(row.guestPhone) ?? str(address.phone),
    customerEmail: str(row.guestEmail) ?? str(address.email),
    deliveryAddress: place || null,
    items: mapItems(row.items),
    total: num(row.total),
    status: String(row.status ?? 'pending'),
    paymentMethod: str(row.paymentMethod),
    paymentStatus: String(row.paymentStatus ?? 'pending'),
    paymentReference: str(row.mpesaReceiptNumber) ?? str(row.paymentReference),
    createdAt: String(row.createdAt),
    saleRecordedAt: str(row.saleRecordedAt),
    saleShopId: str(row.saleShopId),
    saleNote: str(row.saleNote),
  };
}

export async function getOnlineOrderSettings(organizationId: string): Promise<OnlineOrderSettings> {
  const { data } = await supabaseAdmin
    .from('Organization')
    .select('onlineOrdersShopId, onlineOrdersSince')
    .eq('id', organizationId)
    .maybeSingle();
  return { shopId: str(data?.onlineOrdersShopId), since: str(data?.onlineOrdersSince) };
}

/** Picks the shop that fulfils website orders (null stops recording). The start time is kept when only the shop changes. */
export async function setOnlineOrdersShop(
  organizationId: string,
  shopId: string | null,
): Promise<{ ok: true; settings: OnlineOrderSettings } | { ok: false; error: string }> {
  if (shopId) {
    const { data: shop } = await supabaseAdmin
      .from('Shop')
      .select('id')
      .eq('id', shopId)
      .eq('organizationId', organizationId)
      .is('deletedAt', null)
      .maybeSingle();
    if (!shop) return { ok: false, error: 'Shop not found' };
  }
  const current = await getOnlineOrderSettings(organizationId);
  const since = shopId ? current.since ?? new Date().toISOString() : null;
  const { error } = await supabaseAdmin
    .from('Organization')
    .update({ onlineOrdersShopId: shopId, onlineOrdersSince: since })
    .eq('id', organizationId);
  if (error) return { ok: false, error: error.message };
  return { ok: true, settings: { shopId, since } };
}

export async function listOnlineOrders(organizationId: string, limit = 200): Promise<OnlineOrder[]> {
  const { data, error } = await supabaseAdmin
    .from('Order')
    .select('*')
    .eq('organizationId', organizationId)
    .order('createdAt', { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  return ((data ?? []) as Record<string, unknown>[]).map(mapOrder);
}

/** Whether this workspace takes website orders at all (so the apps show the Online orders screen). */
export async function hasOnlineStore(organizationId: string): Promise<boolean> {
  const { data: org } = await supabaseAdmin.from('Organization').select('storeEnabled').eq('id', organizationId).maybeSingle();
  if ((org as { storeEnabled?: boolean } | null)?.storeEnabled) return true;
  const { count } = await supabaseAdmin
    .from('Order')
    .select('id', { count: 'exact', head: true })
    .eq('organizationId', organizationId);
  return (count ?? 0) > 0;
}

/** Moves an order along (processing, shipped, delivered, cancelled), then records or reverses its sales to match. */
export async function setOrderStatus(
  organizationId: string,
  orderId: string,
  status: string,
): Promise<{ ok: true; order: OnlineOrder } | { ok: false; status: number; error: string }> {
  if (!(ORDER_STATUSES as readonly string[]).includes(status)) {
    return { ok: false, status: 400, error: `status must be one of ${ORDER_STATUSES.join(', ')}` };
  }
  const { data, error } = await supabaseAdmin
    .from('Order')
    .update({ status, updatedAt: new Date().toISOString() })
    .eq('id', orderId)
    .eq('organizationId', organizationId)
    .select('*')
    .maybeSingle();
  if (error) return { ok: false, status: 500, error: error.message };
  if (!data) return { ok: false, status: 404, error: 'Order not found' };
  await syncOnlineOrderSales(organizationId);
  const { data: fresh } = await supabaseAdmin.from('Order').select('*').eq('id', orderId).maybeSingle();
  return { ok: true, order: mapOrder((fresh ?? data) as Record<string, unknown>) };
}

interface StockRow {
  id: string;
  shopId: string;
  productId: string;
  quantity: number;
}

/**
 * Where to take an item's stock from: the online shop's own row first, then any
 * shop that has enough. Each shop can hold its own Product row for an item
 * (SKU is unique per shop), so rows of same-SKU products count too.
 */
async function stockRowsFor(organizationId: string, productId: string): Promise<{ rows: StockRow[]; product: Record<string, unknown> | null }> {
  const { data: product } = await supabaseAdmin
    .from('Product')
    .select('id, name, sku, costPrice, kind')
    .eq('id', productId)
    .eq('organizationId', organizationId)
    .maybeSingle();
  if (!product) return { rows: [], product: null };
  let productIds = [productId];
  const sku = str(product.sku);
  if (sku) {
    const { data: same } = await supabaseAdmin
      .from('Product')
      .select('id')
      .eq('organizationId', organizationId)
      .ilike('sku', sku.replace(/[\\%_]/g, (c) => `\\${c}`))
      .is('deletedAt', null);
    productIds = [...new Set([productId, ...((same ?? []) as { id: string }[]).map((p) => p.id)])];
  }
  const { data: rows } = await supabaseAdmin
    .from('ShopStock')
    .select('id, shopId, productId, quantity')
    .eq('organizationId', organizationId)
    .in('productId', productIds)
    .is('deletedAt', null);
  return {
    rows: ((rows ?? []) as StockRow[]).map((r) => ({ ...r, quantity: num(r.quantity) })),
    product: product as Record<string, unknown>,
  };
}

async function hasEnough(row: StockRow, item: OnlineOrderItem): Promise<{ ok: boolean; variant: boolean }> {
  const check = await validateVariantRemoval(row.id, item.size, item.color, item.quantity);
  if (check.needsVariant) return { ok: check.error == null, variant: true };
  return { ok: row.quantity >= item.quantity, variant: false };
}

async function pickStock(rows: StockRow[], shopId: string, item: OnlineOrderItem): Promise<{ row: StockRow; variant: boolean } | null> {
  const ordered = [...rows.filter((r) => r.shopId === shopId && r.productId === item.productId), ...rows.filter((r) => r.shopId === shopId && r.productId !== item.productId), ...rows.filter((r) => r.shopId !== shopId).sort((a, b) => b.quantity - a.quantity)];
  for (const row of ordered) {
    const enough = await hasEnough(row, item);
    if (enough.ok) return { row, variant: enough.variant };
  }
  return null;
}

/** A PortalUser to file the sales under: someone at that shop, else anyone in the workspace. */
async function salesPortalUserId(organizationId: string, shopId: string): Promise<string | null> {
  const { data: atShop } = await supabaseAdmin.from('PortalUser').select('id').eq('shopId', shopId).limit(1).maybeSingle();
  if (atShop?.id) return atShop.id as string;
  const { data: anyone } = await supabaseAdmin.from('PortalUser').select('id').eq('organizationId', organizationId).limit(1).maybeSingle();
  return (anyone?.id as string) ?? null;
}

async function recordOrder(organizationId: string, order: OnlineOrder, shopId: string): Promise<void> {
  // Claim it first, so two runs at once can't both record the same order.
  const now = new Date().toISOString();
  const { data: claimed } = await supabaseAdmin
    .from('Order')
    .update({ saleRecordedAt: now, saleShopId: shopId })
    .eq('id', order.id)
    .eq('organizationId', organizationId)
    .is('saleRecordedAt', null)
    .select('id');
  if (!claimed || claimed.length === 0) return;

  const notes: string[] = [];
  const portalUserId = await salesPortalUserId(organizationId, shopId);
  if (!portalUserId) {
    await supabaseAdmin.from('Order').update({ saleRecordedAt: null, saleShopId: null, saleNote: 'No staff account in this workspace to record the sale under.' }).eq('id', order.id);
    return;
  }
  const { currency } = await getOrgCurrency(organizationId);
  const groupId = isValidClientId(order.id) ? order.id : uuidv4();
  const customerName = order.customerName;
  const customerPhone = order.customerPhone;
  // The labels the app and portal record, so the payment-method charts add website sales in.
  const paymentMethod = order.paymentMethod === 'mpesa' ? 'M-Pesa' : order.paymentMethod === 'card' ? 'Card' : 'Online';

  for (const item of order.items) {
    if (!item.productId || item.quantity <= 0) continue;
    const { rows, product } = await stockRowsFor(organizationId, item.productId);
    if (!product) {
      notes.push(`${item.productName}: product no longer exists, not recorded`);
      continue;
    }
    const isMenu = product.kind === 'menu';
    const picked = isMenu ? null : await pickStock(rows, shopId, item);
    if (!isMenu && !picked) notes.push(`${item.productName}: not enough stock in any shop, sale recorded without taking stock off`);
    const saleShopId = picked?.row.shopId ?? shopId;
    const saleProductId = picked?.row.productId ?? item.productId;
    const totalAmount = item.price * item.quantity;
    const cost = product.costPrice == null ? null : num(product.costPrice);
    const saleId = uuidv4();
    const { error } = await supabaseAdmin.from('SalesEntry').insert([{
      id: saleId,
      organizationId,
      shopId: saleShopId,
      portalUserId,
      productId: saleProductId,
      quantity: item.quantity,
      unitPrice: item.price,
      totalAmount,
      currency,
      exchangeRate: 1,
      baseAmount: totalAmount,
      costPrice: cost,
      paymentMethod,
      customerName,
      customerPhone,
      notes: `Website order ${order.orderNumber}`,
      size: picked?.variant ? item.size : null,
      color: picked?.variant ? item.color : null,
      saleGroupId: groupId,
      entryDate: order.createdAt,
      createdAt: order.createdAt,
      updatedAt: now,
    }]);
    if (error) {
      logger.error('Online order sale insert failed', { orderId: order.id, error: error.message });
      notes.push(`${item.productName}: couldn't record the sale (${error.message})`);
      continue;
    }

    if (picked) {
      if (picked.variant) {
        const dec = await decrementCell(picked.row.id, item.size ?? '', item.color ?? '', item.quantity);
        if (!dec.ok) notes.push(`${item.productName}: ${dec.error}`);
      } else {
        const moved = await adjustShopStock(picked.row.id, -item.quantity, 'clamp');
        if (!moved.ok) notes.push(`${item.productName}: stock changed while recording, check its count`);
      }
      await supabaseAdmin.from('StockTransaction').insert([{
        id: uuidv4(),
        organizationId,
        shopStockId: picked.row.id,
        portalUserId,
        type: 'subtract',
        quantity: -item.quantity,
        reason: 'Website order',
        reference: saleId,
        size: picked.variant ? item.size : null,
        color: picked.variant ? item.color : null,
        createdAt: now,
      }]);
      await syncProductStockFromShopStocks(saleProductId);
    }
  }

  await supabaseAdmin.from('Order').update({ saleNote: notes.length ? notes.join('\n') : null }).eq('id', order.id);
  logger.info('Online order recorded as sales', { organizationId, orderId: order.id, shopId, problems: notes.length });
}

async function reverseOrder(organizationId: string, order: OnlineOrder): Promise<void> {
  const { data: claimed } = await supabaseAdmin
    .from('Order')
    .update({ saleRecordedAt: null })
    .eq('id', order.id)
    .eq('organizationId', organizationId)
    .not('saleRecordedAt', 'is', null)
    .select('id');
  if (!claimed || claimed.length === 0) return;
  const { data: sales } = await supabaseAdmin
    .from('SalesEntry')
    .select('id')
    .eq('organizationId', organizationId)
    .eq('saleGroupId', order.id)
    .is('deletedAt', null);
  const ids = ((sales ?? []) as { id: string }[]).map((s) => s.id);
  const outcome = await deleteSalesInOrg(organizationId, ids, null);
  await supabaseAdmin
    .from('Order')
    .update({ saleNote: outcome.failed.length ? `Couldn't undo ${outcome.failed.length} sale(s); delete them in Sales.` : `Sales removed: order ${order.status === 'cancelled' ? 'cancelled' : 'payment failed'}.` })
    .eq('id', order.id);
  logger.info('Online order sales reversed', { organizationId, orderId: order.id, deleted: outcome.deleted.length });
}

/**
 * Records paid orders as sales and undoes cancelled ones, for one workspace or
 * (from the scheduled job) every workspace that has picked an online shop.
 */
export async function syncOnlineOrderSales(organizationId?: string): Promise<{ recorded: number; reversed: number }> {
  let orgs = supabaseAdmin
    .from('Organization')
    .select('id, onlineOrdersShopId, onlineOrdersSince')
    .not('onlineOrdersShopId', 'is', null);
  if (organizationId) orgs = orgs.eq('id', organizationId);
  const { data: rows, error } = await orgs;
  if (error) throw new Error(error.message);

  let recorded = 0;
  let reversed = 0;
  for (const org of (rows ?? []) as Array<{ id: string; onlineOrdersShopId: string; onlineOrdersSince: string | null }>) {
    const { data: toRecord } = await supabaseAdmin
      .from('Order')
      .select('*')
      .eq('organizationId', org.id)
      .eq('paymentStatus', 'completed')
      .neq('status', 'cancelled')
      .is('saleRecordedAt', null)
      .gte('createdAt', org.onlineOrdersSince ?? new Date().toISOString())
      .limit(100);
    for (const row of (toRecord ?? []) as Record<string, unknown>[]) {
      try {
        await recordOrder(org.id, mapOrder(row), org.onlineOrdersShopId);
        recorded++;
      } catch (err) {
        logger.error('Online order recording failed', { orderId: row.id, error: err instanceof Error ? err.message : String(err) });
      }
    }

    const { data: toReverse } = await supabaseAdmin
      .from('Order')
      .select('*')
      .eq('organizationId', org.id)
      .not('saleRecordedAt', 'is', null)
      .or('status.eq.cancelled,paymentStatus.eq.failed')
      .limit(100);
    for (const row of (toReverse ?? []) as Record<string, unknown>[]) {
      try {
        await reverseOrder(org.id, mapOrder(row));
        reversed++;
      } catch (err) {
        logger.error('Online order reversal failed', { orderId: row.id, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }
  return { recorded, reversed };
}

/** The workspace's active shops, for the "record website orders in" picker. */
async function shopChoices(organizationId: string): Promise<Array<{ id: string; name: string }>> {
  const { data } = await supabaseAdmin
    .from('Shop')
    .select('id, name')
    .eq('organizationId', organizationId)
    .eq('isActive', true)
    .is('deletedAt', null)
    .order('name');
  return ((data ?? []) as Array<{ id: string; name: string }>).map((s) => ({ id: s.id, name: s.name }));
}

/** GET for the portal and mobile routes: records anything due first, so the list is current. */
export async function onlineOrdersPayload(organizationId: string) {
  await syncOnlineOrderSales(organizationId).catch((err) =>
    logger.warn('Online order sync on open failed', { organizationId, error: err instanceof Error ? err.message : String(err) }),
  );
  const [orders, settings, shops] = await Promise.all([
    listOnlineOrders(organizationId),
    getOnlineOrderSettings(organizationId),
    shopChoices(organizationId),
  ]);
  return { orders, settings, shops };
}

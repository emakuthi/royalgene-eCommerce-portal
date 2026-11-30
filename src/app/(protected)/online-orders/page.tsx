'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { useHydratedAuth } from '@/lib/hooks';
import { useBranding } from '@/lib/branding-context';
import { formatMoney } from '@/lib/currency';
import { toast } from 'sonner';
import PortalHeader from '@/components/portal/PortalHeader';
import { Globe, CheckCircle2, AlertTriangle, Clock } from 'lucide-react';

interface OrderItem { productId: string; productName: string; quantity: number; size: string | null; color: string | null; price: number }
interface Order {
  id: string; orderNumber: string; customerName: string | null; customerPhone: string | null; customerEmail: string | null;
  deliveryAddress: string | null; items: OrderItem[]; total: number; status: string; paymentMethod: string | null;
  paymentStatus: string; paymentReference: string | null; createdAt: string;
  saleRecordedAt: string | null; saleShopId: string | null; saleNote: string | null;
}
interface Settings { shopId: string | null; since: string | null }
interface Shop { id: string; name: string }

const STATUSES = ['pending', 'processing', 'shipped', 'delivered', 'cancelled'];
const FILTERS = [
  { key: 'open', label: 'To fulfil', match: (o: Order) => ['pending', 'processing', 'shipped'].includes(o.status) },
  { key: 'delivered', label: 'Delivered', match: (o: Order) => o.status === 'delivered' },
  { key: 'cancelled', label: 'Cancelled', match: (o: Order) => o.status === 'cancelled' },
  { key: 'all', label: 'All', match: () => true },
] as const;

const selectCls = 'rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 px-2 py-1.5 text-sm';
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export default function OnlineOrdersPage() {
  const { token } = useHydratedAuth();
  const currency = useBranding().branding.currency;
  const [orders, setOrders] = useState<Order[]>([]);
  const [settings, setSettings] = useState<Settings>({ shopId: null, since: null });
  const [shops, setShops] = useState<Shop[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['key']>('open');
  const [busy, setBusy] = useState<string | null>(null);

  const headers = useCallback(() => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }), [token]);

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const json = await fetch('/api/portal/online-orders', { headers: headers(), cache: 'no-store' }).then(r => r.json());
      if (!json?.success) throw new Error(json?.error || 'Could not load orders');
      setOrders(json.data.orders ?? []);
      setSettings(json.data.settings ?? { shopId: null, since: null });
      setShops(json.data.shops ?? []);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not load orders');
    } finally {
      setLoading(false);
    }
  }, [token, headers]);

  useEffect(() => { void load(); }, [load]);

  const shopName = (id: string | null) => shops.find(s => s.id === id)?.name ?? 'a shop';

  const saveShop = async (shopId: string) => {
    setBusy('settings');
    try {
      const json = await fetch('/api/portal/online-orders/settings', { method: 'PUT', headers: headers(), body: JSON.stringify({ shopId: shopId || null }) }).then(r => r.json());
      if (!json?.success) throw new Error(json?.error || 'Could not save');
      toast.success(shopId ? `Paid website orders now go to ${shopName(shopId)}` : 'Website orders are no longer recorded as sales');
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setBusy(null);
    }
  };

  const setStatus = async (order: Order, status: string) => {
    setBusy(order.id);
    try {
      const json = await fetch(`/api/portal/online-orders/${order.id}`, { method: 'PATCH', headers: headers(), body: JSON.stringify({ status }) }).then(r => r.json());
      if (!json?.success) throw new Error(json?.error || 'Could not update the order');
      setOrders(prev => prev.map(o => (o.id === order.id ? json.data : o)));
      toast.success(`Order ${order.orderNumber} is ${status}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not update the order');
    } finally {
      setBusy(null);
    }
  };

  const shown = useMemo(() => orders.filter(FILTERS.find(f => f.key === filter)!.match), [orders, filter]);

  /** Whether this order is (or will be) a sale, in words. */
  const saleLine = (o: Order): { icon: React.ReactNode; text: string; tone: string } => {
    if (o.saleRecordedAt) return { icon: <CheckCircle2 className="h-4 w-4" />, text: `Recorded as a sale in ${shopName(o.saleShopId)}`, tone: 'text-green-700 dark:text-green-400' };
    if (o.status === 'cancelled') return { icon: <Clock className="h-4 w-4" />, text: 'Cancelled: not a sale', tone: 'text-gray-500' };
    if (o.paymentStatus !== 'completed') return { icon: <Clock className="h-4 w-4" />, text: o.paymentStatus === 'failed' ? 'Payment failed: not a sale' : 'Becomes a sale once it is paid', tone: 'text-gray-500' };
    if (!settings.shopId) return { icon: <AlertTriangle className="h-4 w-4" />, text: 'Paid. Pick the online shop above to record website sales.', tone: 'text-amber-700 dark:text-amber-400' };
    if (settings.since && new Date(o.createdAt) < new Date(settings.since)) return { icon: <Clock className="h-4 w-4" />, text: 'Placed before website sales were turned on: record it by hand if needed', tone: 'text-gray-500' };
    return { icon: <Clock className="h-4 w-4" />, text: 'Paid: being recorded as a sale', tone: 'text-gray-500' };
  };

  return (
    <>
      <PortalHeader backHref="/dashboard" title="Online orders" description="Orders from your website. Paid orders become sales in your online shop." breadcrumbs={[{ label: 'Portal', href: '/portal' }, { label: 'Online orders' }]} />

      <div className="px-4 sm:px-6 py-4 space-y-4">
        <Card>
          <CardContent className="p-4 space-y-2">
            <div className="flex flex-wrap items-center gap-3">
              <Globe className="h-5 w-5 text-blue-600 dark:text-blue-400" />
              <label htmlFor="online-shop" className="font-medium">Record paid website orders as sales in</label>
              <select id="online-shop" value={settings.shopId ?? ''} disabled={busy === 'settings'} onChange={e => void saveShop(e.target.value)} className={selectCls}>
                <option value="">Don&apos;t record them</option>
                {shops.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
            <p className="text-sm text-gray-500">
              {settings.shopId && settings.since
                ? `Orders paid since ${when(settings.since)} take their stock off ${shopName(settings.shopId)} (or another shop that has it) and show in sales and reports. Cancelling an order gives the stock back.`
                : 'Until you pick a shop, website orders don’t change your stock or sales. Only orders placed after you pick one are recorded, so orders you already entered by hand aren’t counted twice.'}
            </p>
          </CardContent>
        </Card>

        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Filter orders">
          {FILTERS.map(f => (
            <button key={f.key} role="tab" aria-selected={filter === f.key} onClick={() => setFilter(f.key)}
              className={`rounded-full px-3 py-1 text-sm border ${filter === f.key ? 'bg-blue-600 border-blue-600 text-white' : 'border-gray-300 dark:border-gray-700 text-gray-700 dark:text-gray-300'}`}>
              {f.label} ({orders.filter(f.match).length})
            </button>
          ))}
        </div>

        {loading ? (
          <p className="text-sm text-gray-500 py-8 text-center">Loading orders…</p>
        ) : shown.length === 0 ? (
          <p className="text-sm text-gray-500 py-8 text-center">{orders.length === 0 ? 'No website orders yet.' : 'No orders here.'}</p>
        ) : (
          <div className="space-y-3">
            {shown.map(o => {
              const sale = saleLine(o);
              return (
                <Card key={o.id}>
                  <CardContent className="p-4 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="font-semibold">Order {o.orderNumber}</div>
                        <div className="text-xs text-gray-500">{when(o.createdAt)}</div>
                        <div className="text-sm mt-1">{[o.customerName, o.customerPhone].filter(Boolean).join(' · ') || 'Guest'}</div>
                        {o.deliveryAddress && <div className="text-xs text-gray-500">{o.deliveryAddress}</div>}
                      </div>
                      <div className="text-right">
                        <div className="font-semibold">{formatMoney(o.total, currency, { decimals: 0 })}</div>
                        <div className="text-xs text-gray-500">
                          {o.paymentMethod === 'mpesa' ? 'M-Pesa' : o.paymentMethod ? cap(o.paymentMethod) : 'Payment'} · {o.paymentStatus === 'completed' ? 'Paid' : cap(o.paymentStatus)}
                          {o.paymentReference ? ` · ${o.paymentReference}` : ''}
                        </div>
                        <select aria-label={`Status of order ${o.orderNumber}`} value={o.status} disabled={busy === o.id} onChange={e => void setStatus(o, e.target.value)} className={`${selectCls} mt-2`}>
                          {STATUSES.map(s => <option key={s} value={s}>{cap(s)}</option>)}
                        </select>
                      </div>
                    </div>
                    <ul className="text-sm divide-y divide-gray-100 dark:divide-gray-800">
                      {o.items.map((i, idx) => (
                        <li key={idx} className="flex justify-between gap-3 py-1">
                          <span className="min-w-0 truncate">{i.quantity} × {i.productName}{[i.size, i.color].filter(Boolean).length ? ` (${[i.size, i.color].filter(Boolean).join(', ')})` : ''}</span>
                          <span className="shrink-0 text-gray-500">{formatMoney(i.price * i.quantity, currency, { decimals: 0 })}</span>
                        </li>
                      ))}
                    </ul>
                    <div className={`flex items-center gap-2 text-sm ${sale.tone}`}>{sale.icon}<span>{sale.text}</span></div>
                    {o.saleNote && <p className="text-xs text-amber-700 dark:text-amber-400 whitespace-pre-line">{o.saleNote}</p>}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}

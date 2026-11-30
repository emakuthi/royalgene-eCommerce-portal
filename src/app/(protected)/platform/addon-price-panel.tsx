'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

type View = {
  name: string;
  monthlyPrice: number;
  annualPrice: number;
  currency: string;
  trialDays: number;
  paystackMonthly: boolean;
  paystackAnnual: boolean;
  counts: { trialing: number; paying: number; renewingByCard: number };
};

async function call(token: string | null | undefined, method: string, body?: unknown) {
  const res = await fetch('/api/platform/addon', {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  }).catch(() => null);
  const json = res ? await res.json().catch(() => ({})) : {};
  return { ok: !!res?.ok && json?.success !== false, data: json?.data as View | undefined, error: json?.error as string | undefined };
}

/**
 * The online store add-on's price and free trial. A new price applies to new
 * payments; card subscribers already paying keep their price when they renew.
 */
export function AddonPricePanel({ token }: { token: string | null | undefined }) {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [monthly, setMonthly] = useState('');
  const [annual, setAnnual] = useState('');
  const [trialDays, setTrialDays] = useState('');
  const [busy, setBusy] = useState(false);

  const show = (v: View) => {
    setView(v);
    setMonthly(String(v.monthlyPrice));
    setAnnual(String(v.annualPrice));
    setTrialDays(String(v.trialDays));
  };

  useEffect(() => {
    if (!token) return;
    void call(token, 'GET').then((r) => (r.ok && r.data ? show(r.data) : setError(r.error || 'Could not load the add-on')));
  }, [token]);

  if (error) return <p className="text-sm text-red-600">{error}</p>;
  if (!view) return <Loader2 className="h-4 w-4 animate-spin text-gray-400" />;

  const changed =
    monthly !== String(view.monthlyPrice) || annual !== String(view.annualPrice) || trialDays !== String(view.trialDays);
  const priceChanged = monthly !== String(view.monthlyPrice) || annual !== String(view.annualPrice);
  const valid = [monthly, annual].every((v) => /^\d+$/.test(v) && Number(v) > 0) && /^\d+$/.test(trialDays) && Number(trialDays) <= 90;

  const save = async () => {
    setBusy(true);
    const r = await call(token, 'PUT', { monthlyPrice: Number(monthly), annualPrice: Number(annual), trialDays: Number(trialDays) });
    setBusy(false);
    if (r.ok && r.data) {
      show(r.data);
      toast.success('Online store price saved');
    } else {
      toast.error(r.error || 'Could not save the price');
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <label className="space-y-1 text-sm">
          <span className="text-gray-600 dark:text-gray-300">Monthly ({view.currency})</span>
          <Input inputMode="numeric" value={monthly} onChange={(e) => setMonthly(e.target.value.trim())} disabled={busy} />
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-gray-600 dark:text-gray-300">Yearly ({view.currency})</span>
          <Input inputMode="numeric" value={annual} onChange={(e) => setAnnual(e.target.value.trim())} disabled={busy} />
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-gray-600 dark:text-gray-300">Free trial (days, 0 = none)</span>
          <Input inputMode="numeric" value={trialDays} onChange={(e) => setTrialDays(e.target.value.trim())} disabled={busy} />
        </label>
      </div>
      {priceChanged && (
        <p className="text-xs text-amber-700 dark:text-amber-300">
          New payments use the new price. Workspaces whose card already renews the add-on keep paying their current price.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={busy || !changed || !valid} onClick={save}>
          {busy ? 'Saving…' : 'Save'}
        </Button>
        {changed && (
          <Button variant="outline" disabled={busy} onClick={() => show(view)}>
            Undo
          </Button>
        )}
        <span className="text-xs text-gray-500 dark:text-gray-400">
          {view.counts.trialing} on free trial · {view.counts.paying} paying ({view.counts.renewingByCard} by card)
        </span>
      </div>
    </div>
  );
}

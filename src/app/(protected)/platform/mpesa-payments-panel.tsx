'use client';

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';

type Payment = {
  id: string;
  organizationName: string | null;
  purpose: 'plan' | 'addon';
  billingInterval: 'monthly' | 'annually';
  phone: string;
  amount: number;
  accountReference: string;
  status: 'pending' | 'success' | 'failed' | 'cancelled';
  resultDesc: string | null;
  mpesaReceipt: string | null;
  appliedAt: string | null;
  createdAt: string;
};

const STATUS_STYLE: Record<Payment['status'], string> = {
  success: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300',
  pending: 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300',
  failed: 'bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300',
  cancelled: 'bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300',
};

/** 2547XXXXXXXX → 07XX XXX 678: enough to match a payer, not the whole number. */
const maskPhone = (p: string) => (p.length === 12 ? `0${p.slice(3, 5)}XX XXX ${p.slice(9)}` : p);

/**
 * Plan and online store payments made by M-Pesa prompt to RoyalTrack's own
 * Paybill, newest first. A paid one that isn't applied needs a look.
 */
export function MpesaPaymentsPanel({ token }: { token: string | null | undefined }) {
  const [data, setData] = useState<{ environment: 'sandbox' | 'production' | null; payments: Payment[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    fetch('/api/platform/mpesa-payments', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' })
      .then((r) => r.json())
      .then((json) => (json?.success ? setData(json.data) : setError(json?.error || 'Could not load M-Pesa payments')))
      .catch(() => setError('Could not load M-Pesa payments'));
  }, [token]);

  if (error) return <p className="text-sm text-red-600">{error}</p>;
  if (!data) return <Loader2 className="h-4 w-4 animate-spin text-gray-400" />;

  return (
    <div className="space-y-3">
      <p className="text-sm text-gray-600 dark:text-gray-300">
        {data.environment === 'production'
          ? 'Live: M-Pesa plan payments go to the RoyalTrack Paybill.'
          : data.environment === 'sandbox'
            ? 'Sandbox test keys: only the workspaces in PLATFORM_MPESA_SANDBOX_ORGS get the prompt (no real money); everyone else still pays through Paystack.'
            : 'The Paybill keys (PLATFORM_MPESA_*) are not set on the server, so M-Pesa payments still go through Paystack.'}
      </p>
      {data.payments.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">No M-Pesa payments yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-gray-500 dark:text-gray-400">
                <th className="py-2 pr-3 font-medium">When</th>
                <th className="py-2 pr-3 font-medium">Workspace</th>
                <th className="py-2 pr-3 font-medium">For</th>
                <th className="py-2 pr-3 font-medium">KES</th>
                <th className="py-2 pr-3 font-medium">Phone</th>
                <th className="py-2 pr-3 font-medium">Status</th>
                <th className="py-2 font-medium">M-Pesa receipt</th>
              </tr>
            </thead>
            <tbody>
              {data.payments.map((p) => (
                <tr key={p.id} className="border-t border-gray-100 dark:border-gray-800 align-top">
                  <td className="py-2 pr-3 whitespace-nowrap">{new Date(p.createdAt).toLocaleString('en-KE', { dateStyle: 'medium', timeStyle: 'short' })}</td>
                  <td className="py-2 pr-3">{p.organizationName ?? '—'}</td>
                  <td className="py-2 pr-3 whitespace-nowrap">
                    {p.purpose === 'plan' ? 'Plan' : 'Online store'} · {p.billingInterval === 'annually' ? 'year' : 'month'}
                  </td>
                  <td className="py-2 pr-3">{p.amount.toLocaleString('en-KE')}</td>
                  <td className="py-2 pr-3 whitespace-nowrap">{maskPhone(p.phone)}</td>
                  <td className="py-2 pr-3">
                    <span className={`rounded px-1.5 py-0.5 text-xs ${STATUS_STYLE[p.status]}`}>{p.status}</span>
                    {p.status === 'success' && !p.appliedAt && <span className="ml-1 text-xs text-red-600">not applied</span>}
                    {p.status !== 'success' && p.resultDesc && <div className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{p.resultDesc}</div>}
                  </td>
                  <td className="py-2 font-mono text-xs">{p.mpesaReceipt ?? `acc ${p.accountReference}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

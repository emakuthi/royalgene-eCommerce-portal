'use client';

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';

type Payment = {
  id: string;
  organizationName: string | null;
  purpose: 'plan' | 'addon';
  channel: 'stk' | 'paybill';
  billingInterval: 'monthly' | 'annually';
  phone: string | null;
  amount: number;
  paidAmount: number | null;
  submittedReceipt: string | null;
  accountReference: string;
  status: 'pending' | 'success' | 'failed' | 'cancelled';
  resultDesc: string | null;
  mpesaReceipt: string | null;
  appliedAt: string | null;
  createdAt: string;
};

type Unapplied = {
  id: string;
  transId: string;
  billRefNumber: string | null;
  amount: number;
  payerName: string | null;
  note: string | null;
  createdAt: string;
};

type PanelData = {
  environment: 'sandbox' | 'production' | null;
  paybillNumber: string | null;
  paybillReady: boolean;
  payments: Payment[];
  unapplied: Unapplied[];
};

const STATUS_STYLE: Record<Payment['status'], string> = {
  success: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300',
  pending: 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300',
  failed: 'bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300',
  cancelled: 'bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300',
};

/** 2547XXXXXXXX → 07XX XXX 678: enough to match a payer, not the whole number. */
const maskPhone = (p: string | null) => (!p ? '—' : p.length === 12 ? `0${p.slice(3, 5)}XX XXX ${p.slice(9)}` : p);
const when = (iso: string) => new Date(iso).toLocaleString('en-KE', { dateStyle: 'medium', timeStyle: 'short' });

/**
 * Plan and online store payments to RoyalTrack's own Paybill, by prompt or
 * from the payer's M-Pesa menu, newest first. A paid one that isn't applied
 * needs a look, and so does Paybill money that matched nothing.
 */
export function MpesaPaymentsPanel({ token }: { token: string | null | undefined }) {
  const [data, setData] = useState<PanelData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [registering, setRegistering] = useState(false);
  const [reload, setReload] = useState(0);

  const registerUrls = async () => {
    setRegistering(true);
    try {
      const res = await fetch('/api/platform/mpesa-payments/register-urls', { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
      const json = await res.json();
      if (json?.success) toast.success(`Safaricom: ${json.data?.response?.ResponseDescription ?? 'registered'}`);
      else toast.error(json?.error || 'Could not register the Paybill URLs');
    } catch {
      toast.error('Could not register the Paybill URLs');
    } finally {
      setRegistering(false);
    }
  };

  useEffect(() => {
    if (!token) return;
    fetch('/api/platform/mpesa-payments', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' })
      .then((r) => r.json())
      .then((json) => (json?.success ? setData(json.data) : setError(json?.error || 'Could not load M-Pesa payments')))
      .catch(() => setError('Could not load M-Pesa payments'));
  }, [token, reload]);

  const review = async (p: Payment, action: 'confirm' | 'reject', receipt?: string) => {
    try {
      const res = await fetch(`/api/platform/mpesa-payments/${p.id}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, receipt }),
      });
      const json = await res.json();
      if (json?.success) {
        toast.success(action === 'confirm' ? `Confirmed: ${p.organizationName ?? 'workspace'} extended` : 'Rejected; the payer was emailed');
        setReload((n) => n + 1);
      } else {
        toast.error(json?.error || 'Could not update the payment');
      }
    } catch {
      toast.error('Could not update the payment');
    }
  };

  if (error) return <p className="text-sm text-red-600">{error}</p>;
  if (!data) return <Loader2 className="h-4 w-4 animate-spin text-gray-400" />;

  const toReview = data.payments.filter((p) => p.channel === 'paybill' && p.status === 'pending' && p.submittedReceipt).length;

  return (
    <div className="space-y-3">
      {toReview > 0 && (
        <p role="status" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
          {toReview === 1 ? '1 Paybill payment is' : `${toReview} Paybill payments are`} waiting for you. Check the code against the Paybill statement, then Confirm or Reject it below.
        </p>
      )}
      <p className="text-sm text-gray-600 dark:text-gray-300">
        {data.environment === 'production'
          ? 'Live: M-Pesa plan payments go to the RoyalTrack Paybill.'
          : data.environment === 'sandbox'
            ? 'Sandbox test keys: only the workspaces in PLATFORM_MPESA_SANDBOX_ORGS get the prompt (no real money); everyone else still pays through Paystack.'
            : 'The Paybill keys (PLATFORM_MPESA_*) are not set on the server, so M-Pesa payments still go through Paystack.'}
      </p>
      {data.environment && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-gray-600 dark:text-gray-300">
          {data.paybillReady ? (
            <>
              <span>
                Payers can also pay to Paybill {data.paybillNumber} from their own M-Pesa menu. Once Safaricom has C2B on for the app, those confirm
                themselves; until then the payer sends the M-Pesa code and you confirm it below.
              </span>
              <Button size="sm" variant="outline" disabled={registering} onClick={registerUrls}>{registering ? 'Registering…' : 'Register with Safaricom'}</Button>
            </>
          ) : (
            <span>Payers can also pay from their own M-Pesa menu to Paybill {data.paybillNumber} and give the M-Pesa code. Check each code against the Paybill statement, then Confirm it below to extend their plan.</span>
          )}
        </div>
      )}
      {data.unapplied.length > 0 && (
        <div className="rounded-md border border-amber-200 dark:border-amber-900/50 p-3">
          <p className="text-sm font-medium text-amber-800 dark:text-amber-200 mb-2">Paybill payments that extended nothing</p>
          <ul className="space-y-1 text-sm">
            {data.unapplied.map((u) => (
              <li key={u.id} className="flex flex-wrap gap-x-3">
                <span className="whitespace-nowrap">{when(u.createdAt)}</span>
                <span>KES {u.amount.toLocaleString('en-KE')}</span>
                <span className="font-mono text-xs">{u.transId} · acc {u.billRefNumber || '—'}</span>
                {u.payerName && <span>{u.payerName}</span>}
                <span className="text-gray-500 dark:text-gray-400">{u.note}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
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
                  <td className="py-2 pr-3 whitespace-nowrap">{when(p.createdAt)}</td>
                  <td className="py-2 pr-3">{p.organizationName ?? '—'}</td>
                  <td className="py-2 pr-3 whitespace-nowrap">
                    {p.purpose === 'plan' ? 'Plan' : 'Online store'} · {p.billingInterval === 'annually' ? 'year' : 'month'}
                    <div className="text-xs text-gray-500 dark:text-gray-400">{p.channel === 'paybill' ? 'Paybill' : 'Prompt'}</div>
                  </td>
                  <td className="py-2 pr-3">
                    {p.amount.toLocaleString('en-KE')}
                    {p.paidAmount !== null && p.paidAmount !== p.amount && <div className="text-xs text-gray-500 dark:text-gray-400">paid {p.paidAmount.toLocaleString('en-KE')}</div>}
                  </td>
                  <td className="py-2 pr-3 whitespace-nowrap">{maskPhone(p.phone)}</td>
                  <td className="py-2 pr-3">
                    <span className={`rounded px-1.5 py-0.5 text-xs ${STATUS_STYLE[p.status]}`}>{p.status}</span>
                    {p.status === 'success' && !p.appliedAt && <span className="ml-1 text-xs text-red-600">not applied</span>}
                    {p.status !== 'success' && p.resultDesc && <div className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{p.resultDesc}</div>}
                    {p.channel === 'paybill' && p.status === 'pending' && <ReviewControls payment={p} onReview={review} />}
                  </td>
                  <td className="py-2 font-mono text-xs">
                    {p.mpesaReceipt ?? (p.status === 'pending' ? <span className="text-gray-500 dark:text-gray-400">acc {p.accountReference}</span> : '—')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** Confirm (with the code the payer gave, or one read off the statement) or reject a Paybill payment. */
function ReviewControls({ payment, onReview }: { payment: Payment; onReview: (p: Payment, action: 'confirm' | 'reject', receipt?: string) => Promise<void> }) {
  const [code, setCode] = useState(payment.submittedReceipt ?? '');
  const [busy, setBusy] = useState(false);
  const run = async (action: 'confirm' | 'reject') => {
    setBusy(true);
    await onReview(payment, action, action === 'confirm' ? code : undefined);
    setBusy(false);
  };
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
      <input
        value={code}
        onChange={(e) => setCode(e.target.value.toUpperCase())}
        placeholder="M-Pesa code"
        maxLength={14}
        className="w-28 rounded border border-gray-200 dark:border-gray-700 bg-transparent px-1.5 py-0.5 font-mono text-xs"
      />
      <Button size="sm" disabled={busy || code.trim().length < 10} onClick={() => run('confirm')}>Confirm</Button>
      {payment.submittedReceipt && <Button size="sm" variant="outline" disabled={busy} onClick={() => run('reject')}>Reject</Button>}
    </div>
  );
}

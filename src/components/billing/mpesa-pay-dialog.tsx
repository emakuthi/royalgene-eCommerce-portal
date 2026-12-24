'use client';

import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Copy, Loader2, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { getMpesaPayment, startMpesaPayment, submitMpesaCode, type PlatformMpesaPayment } from '@/lib/billing';

const POLL_MS = 3000;
/** Someone paying from their own menu takes a minute or more; no need to ask as often. */
const PAYBILL_POLL_MS = 5000;

type Mode = 'stk' | 'paybill';

/**
 * Pays one period of a plan or the online store add-on to RoyalTrack's
 * Paybill: either the admin enters their number and approves the prompt on
 * their phone, or (with `paybill`) they get the Paybill number, an account
 * no. and the amount to pay from their own M-Pesa menu, then give the code
 * from their M-Pesa SMS. Either way this waits until the payment is
 * confirmed (by M-Pesa, or by us checking the code) and then says so.
 */
export default function MpesaPayDialog({
  token,
  purpose,
  planId,
  interval,
  title,
  amountLabel,
  paybill = false,
  onClose,
  onPaid,
}: {
  token: string | null;
  purpose: 'plan' | 'addon';
  planId?: string;
  interval: 'monthly' | 'annually';
  title: string;
  /** e.g. "KES 1,500 for one month" */
  amountLabel: string;
  /** Offer paying from the M-Pesa menu as well as the prompt. */
  paybill?: boolean;
  onClose: () => void;
  /** Called once the plan or add-on has been extended. */
  onPaid: () => void;
}) {
  const [mode, setMode] = useState<Mode>('stk');
  const [phone, setPhone] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [payment, setPayment] = useState<PlatformMpesaPayment | null>(null);
  const paidNotified = useRef(false);

  useEffect(() => {
    if (!payment || payment.status !== 'pending') return;
    const timer = setTimeout(async () => {
      const res = await getMpesaPayment(token, payment.id);
      if (res.success && res.data) setPayment(res.data);
      else setPayment({ ...payment }); // try again on the next tick
    }, payment.channel === 'paybill' ? PAYBILL_POLL_MS : POLL_MS);
    return () => clearTimeout(timer);
  }, [payment, token]);

  useEffect(() => {
    if (payment?.status === 'success' && !paidNotified.current) {
      paidNotified.current = true;
      onPaid();
    }
  }, [payment, onPaid]);

  const start = async (channel: Mode) => {
    setSending(true);
    setError(null);
    const res = await startMpesaPayment(token, { purpose, planId, interval, channel, ...(channel === 'stk' ? { phone } : {}) });
    setSending(false);
    if (res.success && res.data) setPayment(res.data);
    else setError(res.error || (channel === 'stk' ? 'M-Pesa couldn\'t send the prompt. Try again.' : 'Couldn\'t get the Paybill details. Try again.'));
  };

  const switchTo = (next: Mode) => {
    setMode(next);
    setPayment(null);
    setError(null);
    if (next === 'paybill') start('paybill');
  };

  const status = payment?.status;
  const showChooser = paybill && status !== 'success';
  return (
    <Dialog open onOpenChange={(o: boolean) => !o && onClose()} fullWidth maxWidth="xs">
      <DialogContent>
        <DialogHeader><DialogTitle sx={{ px: 0 }}>{title}</DialogTitle></DialogHeader>
        <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">{amountLabel}</p>

        {showChooser && (
          <div className="mt-3 inline-flex rounded-md border border-gray-200 dark:border-gray-800 p-0.5" role="tablist">
            {([['stk', 'Prompt my phone'], ['paybill', 'Pay via Paybill']] as const).map(([m, label]) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={mode === m}
                disabled={sending}
                onClick={() => mode !== m && switchTo(m)}
                className={`rounded px-2.5 py-1 text-xs ${mode === m ? 'bg-gray-900 text-white dark:bg-gray-100 dark:text-gray-900' : 'text-gray-600 dark:text-gray-300'}`}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {mode === 'stk' && !payment && (
          <form
            className="mt-4 space-y-3"
            onSubmit={(e) => { e.preventDefault(); if (!sending && phone.trim()) start('stk'); }}
          >
            <div>
              <label className="block text-xs text-gray-500 mb-1">M-Pesa phone number</label>
              <Input inputMode="tel" autoComplete="tel" placeholder="07XX XXX XXX" value={phone} onChange={(e) => setPhone(e.target.value)} autoFocus />
            </div>
            {error && <p className="text-sm text-red-600">{error}</p>}
            <p className="text-xs text-gray-500 dark:text-gray-400">
              You&apos;ll get an M-Pesa prompt on this phone. Enter your PIN to pay.
            </p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
              <Button type="submit" disabled={sending || !phone.trim()}>{sending ? 'Sending…' : 'Send prompt'}</Button>
            </div>
          </form>
        )}

        {mode === 'paybill' && !payment && (
          <div className="mt-4 space-y-3">
            {error ? (
              <>
                <p className="text-sm text-red-600">{error}</p>
                <div className="flex justify-end gap-2">
                  <Button variant="outline" onClick={onClose}>Close</Button>
                  <Button onClick={() => start('paybill')} disabled={sending}>Try again</Button>
                </div>
              </>
            ) : (
              <p className="flex items-center gap-2 text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin" /> Getting the Paybill details…</p>
            )}
          </div>
        )}

        {status === 'pending' && payment?.channel === 'paybill' && (
          <PaybillDetails token={token} payment={payment} onUpdate={setPayment} />
        )}

        {status === 'pending' && payment?.channel !== 'paybill' && (
          <div className="mt-4 space-y-3">
            <p className="flex items-start gap-2 text-sm">
              <Loader2 className="h-4 w-4 mt-0.5 shrink-0 animate-spin" />
              <span>Check your phone and enter your M-Pesa PIN. Waiting for M-Pesa…</span>
            </p>
            <p className="text-xs text-gray-500 dark:text-gray-400">Account no. {payment?.accountReference}</p>
          </div>
        )}

        {status === 'success' && (
          <div className="mt-4 space-y-3">
            <p className="flex items-start gap-2 rounded-md p-3 text-sm bg-emerald-50 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-200">
              <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0" />
              <span>
                Payment received{payment?.mpesaReceipt ? ` · M-Pesa ${payment.mpesaReceipt}` : ''}.{' '}
                {purpose === 'plan' ? 'Your plan is active.' : 'Your online store is active.'} Thank you!
              </span>
            </p>
            <div className="flex justify-end"><Button onClick={onClose}>Done</Button></div>
          </div>
        )}

        {(status === 'failed' || status === 'cancelled') && (
          <div className="mt-4 space-y-3">
            <p className="flex items-start gap-2 rounded-md p-3 text-sm bg-amber-50 text-amber-800 dark:bg-amber-900/30 dark:text-amber-200">
              <XCircle className="h-4 w-4 mt-0.5 shrink-0" />
              <span>{status === 'cancelled' ? 'The prompt was cancelled. You have not been charged.' : payment?.resultDesc || 'The payment didn\'t go through.'}</span>
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" onClick={onClose}>Close</Button>
              {paybill && <Button variant="outline" onClick={() => switchTo('paybill')}>Pay via Paybill instead</Button>}
              <Button onClick={() => { setPayment(null); setError(null); }}>Try again</Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function PaybillDetails({ token, payment, onUpdate }: { token: string | null; payment: PlatformMpesaPayment; onUpdate: (p: PlatformMpesaPayment) => void }) {
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);
  const due = payment.amount - (payment.paidAmount ?? 0);
  const sendCode = async () => {
    setSubmitting(true);
    setCodeError(null);
    const res = await submitMpesaCode(token, payment.id, code);
    setSubmitting(false);
    if (res.success && res.data) onUpdate(res.data);
    else setCodeError(res.error || 'Couldn\'t send the code. Try again.');
  };
  const rows: [string, string][] = [
    ['Business no.', payment.paybillNumber ?? '—'],
    ['Account no.', payment.accountReference],
    ['Amount', `KES ${due.toLocaleString('en-KE')}`],
  ];
  const copy = (value: string) => {
    navigator.clipboard?.writeText(value).then(() => toast.success('Copied'), () => {});
  };
  return (
    <div className="mt-4 space-y-3">
      <ol className="list-decimal pl-5 text-sm text-gray-700 dark:text-gray-200 space-y-0.5">
        <li>Open M-Pesa, then Lipa na M-Pesa → Pay Bill.</li>
        <li>Enter the business no., account no. and amount below.</li>
        <li>Enter your PIN and send.</li>
      </ol>
      <dl className="rounded-md border border-gray-200 dark:border-gray-800 divide-y divide-gray-100 dark:divide-gray-800">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-center justify-between gap-3 px-3 py-2">
            <dt className="text-xs text-gray-500 dark:text-gray-400">{label}</dt>
            <dd className="flex items-center gap-1.5 font-mono text-sm font-semibold">
              {value}
              {label !== 'Amount' && value !== '—' && (
                <button type="button" aria-label={`Copy ${label}`} onClick={() => copy(value)} className="text-gray-400 hover:text-gray-700 dark:hover:text-gray-200">
                  <Copy className="h-3.5 w-3.5" />
                </button>
              )}
            </dd>
          </div>
        ))}
      </dl>
      {payment.paidAmount ? <p className="text-xs text-amber-700 dark:text-amber-300">{payment.resultDesc}</p> : null}
      {payment.submittedReceipt ? (
        <>
          <p className="flex items-start gap-2 text-sm">
            <Loader2 className="h-4 w-4 mt-0.5 shrink-0 animate-spin" />
            <span>We got M-Pesa code <span className="font-mono font-semibold">{payment.submittedReceipt}</span> and are checking it. This changes by itself once it&apos;s confirmed.</span>
          </p>
          <p className="text-xs text-gray-500 dark:text-gray-400">You can close this window. We&apos;ll email you when your payment is confirmed.</p>
        </>
      ) : (
        <form
          className="space-y-2"
          onSubmit={(e) => { e.preventDefault(); if (!submitting && code.trim()) sendCode(); }}
        >
          <label className="block text-xs text-gray-500">Paid? Enter the M-Pesa code from your SMS</label>
          <div className="flex gap-2">
            <Input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="e.g. TLK1ABC234" maxLength={14} autoCapitalize="characters" className="font-mono" />
            <Button type="submit" disabled={submitting || !code.trim()}>{submitting ? 'Sending…' : 'I\'ve paid'}</Button>
          </div>
          {codeError && <p className="text-sm text-red-600">{codeError}</p>}
          <p className="text-xs text-gray-500 dark:text-gray-400">Use this exact account no. so we can match your payment.</p>
        </form>
      )}
    </div>
  );
}

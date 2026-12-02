'use client';

import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { getMpesaPayment, startMpesaPayment, type PlatformMpesaPayment } from '@/lib/billing';

const POLL_MS = 3000;

/**
 * Pays one period of a plan or the online store add-on with an M-Pesa prompt
 * from RoyalTrack's Paybill: the admin enters their number, approves the
 * prompt on their phone, and this waits until the payment settles.
 */
export default function MpesaPayDialog({
  token,
  purpose,
  planId,
  interval,
  title,
  amountLabel,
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
  onClose: () => void;
  /** Called once the plan or add-on has been extended. */
  onPaid: () => void;
}) {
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
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [payment, token]);

  useEffect(() => {
    if (payment?.status === 'success' && !paidNotified.current) {
      paidNotified.current = true;
      onPaid();
    }
  }, [payment, onPaid]);

  const send = async () => {
    setSending(true);
    setError(null);
    const res = await startMpesaPayment(token, { purpose, planId, interval, phone });
    setSending(false);
    if (res.success && res.data) setPayment(res.data);
    else setError(res.error || 'M-Pesa couldn\'t send the prompt. Try again.');
  };

  const status = payment?.status;
  return (
    <Dialog open onOpenChange={(o: boolean) => !o && onClose()} fullWidth maxWidth="xs">
      <DialogContent>
        <DialogHeader><DialogTitle sx={{ px: 0 }}>{title}</DialogTitle></DialogHeader>
        <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">{amountLabel}</p>

        {!payment && (
          <form
            className="mt-4 space-y-3"
            onSubmit={(e) => { e.preventDefault(); if (!sending && phone.trim()) send(); }}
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

        {status === 'pending' && (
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
              <span>Paid{payment?.mpesaReceipt ? ` · M-Pesa ${payment.mpesaReceipt}` : ''}. Thank you!</span>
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
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={onClose}>Close</Button>
              <Button onClick={() => { setPayment(null); setError(null); }}>Try again</Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

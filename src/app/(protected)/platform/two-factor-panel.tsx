'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

type Setup = { pendingSecret: string; secret: string; qrDataUrl: string };

async function call(token: string | null | undefined, method: string, body?: unknown) {
  const res = await fetch('/api/platform/two-factor', {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  }).catch(() => null);
  const json = res ? await res.json().catch(() => ({})) : {};
  return { ok: !!res?.ok && json?.success !== false, data: json?.data, error: json?.error as string | undefined };
}

/**
 * Two-step sign-in for this platform account: once on, every sign-in (web or
 * app) also asks for the 6-digit code from an authenticator app.
 */
export function TwoFactorPanel({ token }: { token: string | null | undefined }) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [disabling, setDisabling] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    void call(token, 'GET').then((r) => (r.ok ? setEnabled(!!r.data?.enabled) : setError(r.error || 'Could not load')));
  }, [token]);

  if (error) return <p className="text-sm text-red-600">{error}</p>;
  if (enabled === null) return <Loader2 className="h-4 w-4 animate-spin text-gray-400" />;

  const run = async (body: Record<string, unknown>, done: (data: unknown) => void) => {
    setBusy(true);
    const r = await call(token, 'POST', body);
    setBusy(false);
    if (r.ok) done(r.data);
    else toast.error(r.error || 'Something went wrong');
  };

  const codeInput = (
    <Input
      inputMode="numeric"
      autoComplete="one-time-code"
      maxLength={6}
      placeholder="6-digit code"
      value={code}
      onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
      disabled={busy}
      className="w-40 tracking-widest"
    />
  );

  if (enabled) {
    return (
      <div className="space-y-3 text-sm">
        <p className="text-green-700 dark:text-green-400 font-medium">On. Signing in to this account asks for a code from your authenticator app.</p>
        {disabling ? (
          <div className="flex flex-wrap items-center gap-3">
            {codeInput}
            <Button
              variant="destructive"
              disabled={busy || code.length !== 6}
              onClick={() => run({ action: 'disable', code }, () => {
                setEnabled(false); setDisabling(false); setCode('');
                toast.success('Two-step sign-in is off');
              })}
            >
              Turn off
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => { setDisabling(false); setCode(''); }}>Cancel</Button>
          </div>
        ) : (
          <Button variant="outline" onClick={() => setDisabling(true)}>Turn off…</Button>
        )}
      </div>
    );
  }

  if (setup) {
    return (
      <div className="space-y-3 text-sm">
        <p className="text-gray-600 dark:text-gray-300">
          1. In Google Authenticator (or any authenticator app), add an account and scan this code.
        </p>
        <img src={setup.qrDataUrl} alt="Authenticator QR code" className="h-44 w-44 rounded border bg-white p-2" />
        <p className="text-xs text-gray-500 dark:text-gray-400">
          Can&apos;t scan? Enter this key instead: <span className="font-mono break-all select-all">{setup.secret}</span>
        </p>
        <p className="text-gray-600 dark:text-gray-300">2. Enter the code the app shows to finish.</p>
        <div className="flex flex-wrap items-center gap-3">
          {codeInput}
          <Button
            disabled={busy || code.length !== 6}
            onClick={() => run({ action: 'enable', pendingSecret: setup.pendingSecret, code }, () => {
              setEnabled(true); setSetup(null); setCode('');
              toast.success('Two-step sign-in is on');
            })}
          >
            Turn on
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => { setSetup(null); setCode(''); }}>Cancel</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3 text-sm">
      <p className="text-amber-700 dark:text-amber-300">Off. Anyone with this account&apos;s password can open the platform console.</p>
      <Button disabled={busy} onClick={() => run({ action: 'setup' }, (d) => setSetup(d as Setup))}>
        {busy ? 'Starting…' : 'Set up two-step sign-in'}
      </Button>
    </div>
  );
}

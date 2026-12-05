'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export default function DeletionRequestForm() {
  const [email, setEmail] = useState('');
  const [workspace, setWorkspace] = useState('');
  const [scope, setScope] = useState<'account' | 'workspace'>('account');
  const [note, setNote] = useState('');
  const [website, setWebsite] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/account-deletion', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, workspace, scope, note, website }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.success) setDone(true);
      else setError(data.error || 'Something went wrong. Try again.');
    } catch {
      setError('Something went wrong. Try again.');
    }
    setBusy(false);
  };

  if (done) {
    return (
      <div className="rounded-xl border border-green-200 bg-green-50 p-5 text-sm text-green-900 dark:border-green-900 dark:bg-green-950 dark:text-green-100">
        <p className="font-semibold">Request received.</p>
        <p className="mt-1">We&apos;ll email you at {email} to confirm it&apos;s you, then delete your data within 30 days.</p>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div>
        <Label htmlFor="del-email">Email you sign in with *</Label>
        <Input id="del-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required className="mt-1" />
      </div>
      <div>
        <Label htmlFor="del-workspace">Business / workspace name</Label>
        <Input id="del-workspace" value={workspace} onChange={(e) => setWorkspace(e.target.value)} className="mt-1" />
      </div>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">What should we delete?</legend>
        <label className="flex items-start gap-2 text-sm">
          <input type="radio" name="scope" checked={scope === 'account'} onChange={() => setScope('account')} className="mt-1" />
          <span>Only my user account (the business keeps its records)</span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="radio" name="scope" checked={scope === 'workspace'} onChange={() => setScope('workspace')} className="mt-1" />
          <span>My account and my whole business workspace (owners only)</span>
        </label>
      </fieldset>
      <div>
        <Label htmlFor="del-note">Anything else we should know?</Label>
        <textarea
          id="del-note"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={3}
          maxLength={1000}
          className="mt-1 w-full rounded-md border border-[hsl(var(--border))] bg-transparent px-3 py-2 text-sm"
        />
      </div>
      {/* Honeypot: hidden from people, filled by bots */}
      <input type="text" name="website" value={website} onChange={(e) => setWebsite(e.target.value)} tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" />
      {error && <p className="text-sm text-red-600">{error}</p>}
      <Button type="submit" disabled={busy} className="w-full sm:w-auto">{busy ? 'Sending…' : 'Request deletion'}</Button>
    </form>
  );
}

import { NextRequest, NextResponse } from 'next/server';
import { sendEmail } from '@/lib/email/smtp-client';
import logger from '@/lib/logger';
import { DELETION_INBOX } from '@/lib/account-deletion';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function escape(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

/**
 * POST /api/account-deletion { email, workspace?, scope, note?, website? }
 * Public: a RoyalTrack user asks for their account (or whole workspace) to be
 * deleted. The request goes to the support inbox, which checks it with the
 * account's owner before deleting. `website` is a honeypot that people never fill.
 */
export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const email = str(body.email, 200).toLowerCase();
  const workspace = str(body.workspace, 120);
  const note = str(body.note, 1000);
  const scope = body.scope === 'workspace' ? 'workspace' : 'account';

  if (str(body.website, 200)) return NextResponse.json({ success: true }); // bot
  if (!EMAIL.test(email)) {
    return NextResponse.json({ success: false, error: 'Enter the email address you sign in with.' }, { status: 400 });
  }

  const what = scope === 'workspace' ? 'my account and my whole workspace (all its data)' : 'my user account';
  const sent = await sendEmail({
    to: DELETION_INBOX,
    subject: `Account deletion request: ${email}`,
    html: `
      <div style="font-family: sans-serif; max-width: 520px;">
        <h2>RoyalTrack account deletion request</h2>
        <p><strong>Email:</strong> ${escape(email)}</p>
        <p><strong>Workspace:</strong> ${escape(workspace || 'not given')}</p>
        <p><strong>Delete:</strong> ${escape(what)}</p>
        ${note ? `<p><strong>Note:</strong> ${escape(note)}</p>` : ''}
        <p>Confirm with the person from that email address before deleting. Complete within 30 days.</p>
      </div>`.trim(),
    text: `RoyalTrack account deletion request\nEmail: ${email}\nWorkspace: ${workspace || 'not given'}\nDelete: ${what}\n${note ? `Note: ${note}\n` : ''}Confirm with the person from that email address before deleting. Complete within 30 days.`,
  });
  if (!sent.ok) {
    logger.error('[account deletion] request email failed', { error: sent.error });
    return NextResponse.json(
      { success: false, error: `We couldn't send your request. Email ${DELETION_INBOX} instead.` },
      { status: 502 },
    );
  }
  logger.info('[account deletion] request received', { scope });
  return NextResponse.json({ success: true });
}

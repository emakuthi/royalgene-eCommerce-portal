import 'server-only';
import { sendEmail } from './smtp-client';
import type { ReminderCopy } from '../inactivity-reminders';

const PLAY_URL = 'https://play.google.com/store/apps/details?id=com.royalgenegroup.royaltrack';

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Sent by the inactivity reminders when the owner's phone can't get a push notification. */
export async function sendInactivityReminderEmail(opts: {
  to: string;
  name: string | null;
  businessName: string;
  copy: ReminderCopy;
  portalUrl: string;
  unsubscribeUrl: string;
}): Promise<{ ok: boolean; error?: string }> {
  const greeting = opts.name ? `Hi ${escapeHtml(opts.name.split(' ')[0])},` : 'Hi,';
  const html = `
    <div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
      <h2>${escapeHtml(opts.copy.title)}</h2>
      <p>${greeting}</p>
      <p>${escapeHtml(opts.copy.body)}</p>
      <p style="margin: 24px 0;">
        <a href="${PLAY_URL}" style="background: #be185d; color: #fff; padding: 12px 20px; border-radius: 8px; text-decoration: none;">Open the RoyalTrack app</a>
      </p>
      <p>Or sign in on the web: <a href="${escapeHtml(opts.portalUrl)}">${escapeHtml(opts.portalUrl)}</a></p>
      <p style="color: #71717a; font-size: 12px; margin-top: 32px;">
        You're getting this because you own ${escapeHtml(opts.businessName)} on RoyalTrack.
        <a href="${escapeHtml(opts.unsubscribeUrl)}" style="color: #71717a;">Stop these reminders</a>
      </p>
    </div>
  `.trim();

  const text = [
    opts.name ? `Hi ${opts.name.split(' ')[0]},` : 'Hi,',
    '',
    opts.copy.body,
    '',
    `Open the app: ${PLAY_URL}`,
    `Or sign in on the web: ${opts.portalUrl}`,
    '',
    `You're getting this because you own ${opts.businessName} on RoyalTrack. Stop these reminders: ${opts.unsubscribeUrl}`,
  ].join('\n');

  const result = await sendEmail({ to: opts.to, subject: opts.copy.title, html, text });
  return { ok: result.ok, error: result.error };
}

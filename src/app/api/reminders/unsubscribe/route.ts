/**
 * The "Stop these reminders" link in inactivity-reminder emails. GET shows a
 * confirm button and POST turns the reminders off: email scanners open links
 * on their own, so opening the link alone mustn't unsubscribe anyone.
 */
import { NextRequest } from 'next/server';
import { optOutOfReminders, userIdFromUnsubscribeToken } from '@/lib/inactivity-reminders.server';

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function page(title: string, body: string, status = 200) {
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title></head>
<body style="font-family: sans-serif; max-width: 420px; margin: 64px auto; padding: 0 16px; color: #18181b;">
<h2>${title}</h2>${body}</body></html>`;
  return new Response(html, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}

const invalid = () => page('Link not valid', '<p>This link is incomplete or has been changed. Use the link from the email.</p>', 400);

export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get('t') ?? '';
  if (!userIdFromUnsubscribeToken(token)) return invalid();
  return page('Stop reminders?', `
<p>You'll no longer get emails or app notifications reminding you to use RoyalTrack.</p>
<form method="post"><input type="hidden" name="t" value="${escapeHtml(token)}">
<button type="submit" style="background: #be185d; color: #fff; border: 0; padding: 12px 20px; border-radius: 8px; font-size: 16px;">Stop reminders</button>
</form>`);
}

export async function POST(request: NextRequest) {
  const form = await request.formData().catch(() => null);
  const token = String(form?.get('t') ?? '');
  const userId = userIdFromUnsubscribeToken(token);
  if (!userId) return invalid();
  if (!(await optOutOfReminders(userId))) return page('Something went wrong', '<p>Please try again in a moment.</p>', 500);
  return page('Reminders stopped', "<p>You won't get any more reminders. Your RoyalTrack account and records are unchanged.</p>");
}

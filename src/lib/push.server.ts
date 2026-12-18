import 'server-only';
import jwt from 'jsonwebtoken';
import logger from './logger';

/**
 * Push notifications to the Android app through Firebase Cloud Messaging
 * (HTTP v1 API). FIREBASE_SERVICE_ACCOUNT holds the Firebase project's
 * service-account key, as raw JSON or base64 of it; without it nothing is
 * sent and callers fall back to email.
 */

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

export type PushResult = 'sent' | 'invalid-token' | 'failed' | 'not-configured';

function serviceAccount(): ServiceAccount | null {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT?.trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8')) as Partial<ServiceAccount>;
    if (!parsed.project_id || !parsed.client_email || !parsed.private_key) return null;
    return parsed as ServiceAccount;
  } catch {
    logger.error('[push] FIREBASE_SERVICE_ACCOUNT is not valid JSON');
    return null;
  }
}

export function pushConfigured(): boolean {
  return serviceAccount() !== null;
}

let cachedToken: { value: string; expiresAt: number } | null = null;

async function accessToken(sa: ServiceAccount): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.value;
  const assertion = jwt.sign(
    { scope: 'https://www.googleapis.com/auth/firebase.messaging' },
    sa.private_key,
    { algorithm: 'RS256', issuer: sa.client_email, audience: 'https://oauth2.googleapis.com/token', expiresIn: 3600 },
  );
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  const body = (await res.json()) as { access_token?: string; expires_in?: number; error?: string };
  if (!res.ok || !body.access_token) throw new Error(`token exchange failed: ${body.error ?? res.status}`);
  cachedToken = { value: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 };
  return body.access_token;
}

/**
 * Sends one notification to one phone. 'invalid-token' means the app was
 * uninstalled or signed out (the token is dead and should be forgotten).
 */
export async function sendPush(
  token: string,
  message: { title: string; body: string; data?: Record<string, string> },
): Promise<PushResult> {
  const sa = serviceAccount();
  if (!sa) return 'not-configured';
  try {
    const res = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
      method: 'POST',
      headers: { authorization: `Bearer ${await accessToken(sa)}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        message: {
          token,
          notification: { title: message.title, body: message.body },
          data: message.data,
          android: { notification: { channel_id: 'reminders' } },
        },
      }),
    });
    if (res.ok) return 'sent';
    const text = await res.text();
    if (res.status === 404 || text.includes('UNREGISTERED') || (res.status === 400 && text.includes('registration token'))) {
      return 'invalid-token';
    }
    logger.warn('[push] FCM send failed', { status: res.status, body: text.slice(0, 300) });
    return 'failed';
  } catch (err) {
    logger.warn('[push] FCM send error', { error: err instanceof Error ? err.message : String(err) });
    return 'failed';
  }
}

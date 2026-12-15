import 'server-only';
import jwt from 'jsonwebtoken';
import { authenticator } from 'otplib';
import { supabaseAdmin } from './supabase-client';
import { jwtSecret } from './auth.server';
import { decryptSecret, encryptSecret } from './crypto/secret-box.server';
import { jsonResponse } from './apiResponse';
import { recordFailure, throttledResponse, clearThrottle, type ThrottleRule } from './auth-throttle.server';
import type { DeviceInfo } from './device-registry.server';
import logger from './logger';

/**
 * Authenticator-app codes (TOTP) for accounts that switch them on — today the
 * platform super_admin, from the /platform console. Once on, no sign-in path
 * (password or Google/Facebook/Apple, web or app) hands out a session until
 * the code is entered: it gets a TWO_FACTOR_REQUIRED answer with a short-lived
 * challenge instead, and POST /api/{portal,mobile}/auth/2fa trades challenge +
 * code for the normal sign-in response.
 *
 * The secret is stored encrypted (CREDENTIALS_ENCRYPTION_KEY). Lost phone:
 * set "twoFactorEnabled" = false on the User row.
 */

export const TWO_FACTOR_REQUIRED = 'TWO_FACTOR_REQUIRED';
const ISSUER = 'RoyalTrack';
const CHALLENGE_SECONDS = 5 * 60;
const CHALLENGE_PURPOSE = '2fa-challenge';

// One step either side, so a phone clock a little off still works.
const totp = authenticator.clone({ window: 1 });

type ChallengeKind = 'portal' | 'mobile';

interface ChallengePayload {
  purpose: typeof CHALLENGE_PURPOSE;
  userId: string;
  kind: ChallengeKind;
  device?: DeviceInfo;
}

export interface TwoFactorUser {
  id: string;
  twoFactorEnabled?: boolean | null;
  twoFactorSecret?: string | null;
}

export function hasTwoFactor(user: TwoFactorUser | null | undefined): boolean {
  return !!user?.twoFactorEnabled && !!user.twoFactorSecret;
}

export function signChallenge(userId: string, kind: ChallengeKind, device?: DeviceInfo): string {
  const payload: ChallengePayload = { purpose: CHALLENGE_PURPOSE, userId, kind, ...(device ? { device } : {}) };
  return jwt.sign(payload, jwtSecret(), { expiresIn: CHALLENGE_SECONDS });
}

export function readChallenge(token: unknown, kind: ChallengeKind): ChallengePayload | null {
  if (typeof token !== 'string' || !token) return null;
  try {
    const raw = jwt.verify(token, jwtSecret()) as Partial<ChallengePayload>;
    if (raw.purpose !== CHALLENGE_PURPOSE || raw.kind !== kind || typeof raw.userId !== 'string') return null;
    return raw as ChallengePayload;
  } catch {
    return null;
  }
}

/** The answer a sign-in gets instead of a session when the account has 2FA on. */
export function twoFactorRequiredResponse(challenge: string) {
  return jsonResponse({
    success: false,
    error: 'Enter the 6-digit code from your authenticator app.',
    code: TWO_FACTOR_REQUIRED,
    challenge,
  }, 403);
}

function codeRules(userId: string): ThrottleRule[] {
  return [{ key: `2fa:user:${userId}`, max: 5, windowSeconds: 15 * 60, lockSeconds: 15 * 60 }];
}

function matches(code: unknown, encryptedSecret: string): boolean {
  const clean = String(code ?? '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean)) return false;
  try {
    return totp.check(clean, decryptSecret(encryptedSecret));
  } catch (err) {
    logger.warn('[2fa] could not check code', { error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

/**
 * Checks a code against the user's saved secret (or `pendingSecret` while
 * setting up). Wrong codes count toward a 15-minute lock. Returns null when
 * the code is right, otherwise the response to send back.
 */
export async function checkCode(userId: string, code: unknown, pendingSecret?: string): Promise<Response | null> {
  const rules = codeRules(userId);
  const locked = await throttledResponse(rules);
  if (locked) return locked;

  let secret = pendingSecret;
  if (!secret) {
    const { data } = await supabaseAdmin.from('User').select('twoFactorSecret').eq('id', userId).maybeSingle();
    secret = (data?.twoFactorSecret as string | null) ?? undefined;
  }
  if (secret && matches(code, secret)) {
    await clearThrottle(rules[0].key);
    return null;
  }
  return (await recordFailure(rules)) ?? jsonResponse({ success: false, error: 'That code is not right. Try the current one.', code: 'INVALID_CODE' }, 400);
}

/** A fresh secret (encrypted, to keep until confirmed) and what the authenticator app scans. */
export async function newSetup(email: string): Promise<{ pendingSecret: string; secret: string; otpauthUrl: string; qrDataUrl: string }> {
  const secret = totp.generateSecret();
  const otpauthUrl = totp.keyuri(email, ISSUER, secret);
  const qrcode = (await import('qrcode')) as unknown as { toDataURL: (s: string) => Promise<string> };
  return { pendingSecret: encryptSecret(secret), secret, otpauthUrl, qrDataUrl: await qrcode.toDataURL(otpauthUrl) };
}

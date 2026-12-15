import 'server-only';
import type { NextRequest } from 'next/server';
import { supabaseAdmin } from './supabase-client';
import { jsonResponse } from './apiResponse';
import logger from './logger';

/**
 * Brute-force protection for the public sign-in and sign-up endpoints
 * (table "AuthThrottle", migration 20261215_01). A key collects failures in a
 * rolling window; reaching the limit locks it for a while.
 *
 * Fails open: if the table isn't there or the database errors, requests go
 * through (and it's logged) — a broken throttle must never stop people
 * signing in.
 */

export interface ThrottleRule {
  key: string;
  max: number;
  windowSeconds: number;
  lockSeconds: number;
}

const MINUTE = 60;

/** Wrong passwords for one account before it's locked. */
const ACCOUNT_MAX_FAILURES = 5;
/** Wrong passwords from one address (any accounts) before it's locked. */
const IP_MAX_FAILURES = 30;
/** Bad invitation codes from one address. */
const INVITE_MAX_FAILURES = 10;
/** Sign-up attempts from one address in an hour; the one that reaches it is refused. */
const SIGNUP_MAX_PER_HOUR = 10;

/**
 * The visitor's address. nginx sets X-Real-IP from the connection itself, so
 * it comes first; X-Forwarded-For can carry whatever the client sent.
 */
export function clientIp(request: NextRequest): string | null {
  return (
    request.headers.get('x-real-ip')?.trim() ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    null
  );
}

const normalizeEmail = (email: string) => email.trim().toLowerCase();

function ipRule(prefix: string, request: NextRequest, max: number, windowSeconds: number, lockSeconds: number): ThrottleRule[] {
  const ip = clientIp(request);
  return ip ? [{ key: `${prefix}:ip:${ip}`, max, windowSeconds, lockSeconds }] : [];
}

/** Password sign-in: per account and per address, 15-minute window and lock. */
export function loginRules(email: string, request: NextRequest): ThrottleRule[] {
  return [
    { key: loginAccountKey(email), max: ACCOUNT_MAX_FAILURES, windowSeconds: 15 * MINUTE, lockSeconds: 15 * MINUTE },
    ...ipRule('login', request, IP_MAX_FAILURES, 15 * MINUTE, 15 * MINUTE),
  ];
}

export function loginAccountKey(email: string): string {
  return `login:email:${normalizeEmail(email)}`;
}

/** Joining a shop with an invitation code: wrong codes per address. */
export function inviteRules(request: NextRequest): ThrottleRule[] {
  return ipRule('invite', request, INVITE_MAX_FAILURES, 15 * MINUTE, 15 * MINUTE);
}

/** New workspaces: every attempt counts, per address per hour. */
export function signupRules(request: NextRequest): ThrottleRule[] {
  return ipRule('signup', request, SIGNUP_MAX_PER_HOUR, 60 * MINUTE, 60 * MINUTE);
}

/**
 * A 429 to return straight away when any of the rules' keys is locked,
 * otherwise null.
 */
export async function throttledResponse(rules: ThrottleRule[]): Promise<Response | null> {
  if (rules.length === 0) return null;
  try {
    const { data, error } = await supabaseAdmin
      .from('AuthThrottle')
      .select('key, lockedUntil')
      .in('key', rules.map((r) => r.key))
      .gt('lockedUntil', new Date().toISOString());
    if (error) {
      logger.warn('[auth-throttle] check failed, allowing', { error: error.message });
      return null;
    }
    const rows = (data ?? []) as { key: string; lockedUntil: string }[];
    if (rows.length === 0) return null;
    const until = Math.max(...rows.map((r) => new Date(r.lockedUntil).getTime()));
    return lockedResponse(until);
  } catch (err) {
    logger.warn('[auth-throttle] check failed, allowing', { error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/** Counts a failure against every rule; returns the 429 if this one locked a key. */
export async function recordFailure(rules: ThrottleRule[]): Promise<Response | null> {
  let lockedUntil = 0;
  for (const rule of rules) {
    try {
      const { data, error } = await supabaseAdmin.rpc('auth_throttle_fail', {
        p_key: rule.key,
        p_max: rule.max,
        p_window_seconds: rule.windowSeconds,
        p_lock_seconds: rule.lockSeconds,
      });
      if (error) {
        logger.warn('[auth-throttle] record failed', { key: rule.key, error: error.message });
        continue;
      }
      if (typeof data === 'string') {
        logger.warn('[auth-throttle] locked', { key: rule.key, until: data });
        lockedUntil = Math.max(lockedUntil, new Date(data).getTime());
      }
    } catch (err) {
      logger.warn('[auth-throttle] record failed', { key: rule.key, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return lockedUntil ? lockedResponse(lockedUntil) : null;
}

/** Forget an account's failures, e.g. after it signs in or resets its password. */
export async function clearThrottle(key: string): Promise<void> {
  try {
    await supabaseAdmin.from('AuthThrottle').delete().eq('key', key);
  } catch (err) {
    logger.warn('[auth-throttle] clear failed', { key, error: err instanceof Error ? err.message : String(err) });
  }
}

function lockedResponse(untilMs: number): Response {
  const seconds = Math.max(1, Math.ceil((untilMs - Date.now()) / 1000));
  const minutes = Math.ceil(seconds / 60);
  return jsonResponse(
    {
      success: false,
      error: `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
      code: 'TOO_MANY_ATTEMPTS',
      retryAfterSeconds: seconds,
    },
    429,
    { 'Retry-After': String(seconds) },
  );
}

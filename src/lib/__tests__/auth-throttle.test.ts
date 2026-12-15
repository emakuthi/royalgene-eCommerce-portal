import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';

// In-memory "AuthThrottle" table plus an auth_throttle_fail() that behaves
// like the SQL function in migration 20261215_01.
type Row = { key: string; failures: number; windowStart: number; lockedUntil: number | null };
let rows: Map<string, Row>;
let broken = false;

function rpc(_fn: string, a: { p_key: string; p_max: number; p_window_seconds: number; p_lock_seconds: number }) {
  if (broken) return Promise.resolve({ data: null, error: { message: 'relation "AuthThrottle" does not exist' } });
  const now = Date.now();
  const row = rows.get(a.p_key) ?? { key: a.p_key, failures: 0, windowStart: now, lockedUntil: null };
  if (row.windowStart < now - a.p_window_seconds * 1000) { row.failures = 0; row.windowStart = now; }
  row.failures += 1;
  let locked: string | null = null;
  if (row.failures >= a.p_max) {
    row.lockedUntil = now + a.p_lock_seconds * 1000;
    row.failures = 0;
    row.windowStart = now;
    locked = new Date(row.lockedUntil).toISOString();
  }
  rows.set(a.p_key, row);
  return Promise.resolve({ data: locked, error: null });
}

function from() {
  let keys: string[] = [];
  let after = 0;
  const api = {
    select: () => api,
    in: (_c: string, k: string[]) => { keys = k; return api; },
    gt: (_c: string, iso: string) => {
      after = new Date(iso).getTime();
      if (broken) return Promise.resolve({ data: null, error: { message: 'relation "AuthThrottle" does not exist' } });
      const data = keys
        .map((k) => rows.get(k))
        .filter((r): r is Row => !!r && r.lockedUntil !== null && r.lockedUntil > after)
        .map((r) => ({ key: r.key, lockedUntil: new Date(r.lockedUntil as number).toISOString() }));
      return Promise.resolve({ data, error: null });
    },
    delete: () => ({ eq: (_c: string, k: string) => { rows.delete(k); return Promise.resolve({ error: null }); } }),
  };
  return api;
}

vi.mock('../supabase-client', () => ({ supabaseAdmin: { from: () => from(), rpc: (f: string, a: never) => rpc(f, a) } }));

import {
  clearThrottle, clientIp, loginAccountKey, loginRules, recordFailure, signupRules, throttledResponse,
} from '../auth-throttle.server';

const req = (headers: Record<string, string>) => ({ headers: new Headers(headers) }) as unknown as NextRequest;

beforeEach(() => {
  rows = new Map();
  broken = false;
});

describe('auth throttle', () => {
  it('locks an account on the 5th wrong password and answers 429 after that', async () => {
    const rules = loginRules('Owner@Shop.co.ke', req({ 'x-real-ip': '41.90.1.2' }));
    for (let i = 0; i < 4; i++) expect(await recordFailure(rules)).toBeNull();

    const fifth = await recordFailure(rules);
    expect(fifth?.status).toBe(429);
    expect(fifth?.headers.get('Retry-After')).toBe('900');

    const next = await throttledResponse(loginRules('owner@shop.co.ke', req({ 'x-real-ip': '10.0.0.9' })));
    expect(next?.status).toBe(429);
    expect((await next!.json()).code).toBe('TOO_MANY_ATTEMPTS');
  });

  it('locks an address after 30 wrong passwords across different accounts', async () => {
    for (let i = 0; i < 29; i++) await recordFailure(loginRules(`user${i}@x.co.ke`, req({ 'x-real-ip': '41.90.1.2' })));
    expect(await throttledResponse(loginRules('new@x.co.ke', req({ 'x-real-ip': '41.90.1.2' })))).toBeNull();

    expect((await recordFailure(loginRules('user29@x.co.ke', req({ 'x-real-ip': '41.90.1.2' }))))?.status).toBe(429);
    expect((await throttledResponse(loginRules('new@x.co.ke', req({ 'x-real-ip': '41.90.1.2' }))))?.status).toBe(429);
    // Other addresses are unaffected.
    expect(await throttledResponse(loginRules('new@x.co.ke', req({ 'x-real-ip': '41.90.1.3' })))).toBeNull();
  });

  it('a successful sign-in (or reset) clears the account', async () => {
    const rules = loginRules('owner@shop.co.ke', req({}));
    for (let i = 0; i < 4; i++) await recordFailure(rules);
    await clearThrottle(loginAccountKey('OWNER@shop.co.ke'));
    expect(await recordFailure(rules)).toBeNull();
  });

  it('refuses the 10th sign-up from one address in an hour', async () => {
    const rules = signupRules(req({ 'x-real-ip': '41.90.1.2' }));
    for (let i = 0; i < 9; i++) expect(await recordFailure(rules)).toBeNull();
    expect((await recordFailure(rules))?.status).toBe(429);
  });

  it('lets requests through when the table is missing', async () => {
    broken = true;
    const rules = loginRules('owner@shop.co.ke', req({ 'x-real-ip': '41.90.1.2' }));
    expect(await throttledResponse(rules)).toBeNull();
    for (let i = 0; i < 10; i++) expect(await recordFailure(rules)).toBeNull();
  });

  it('prefers the address nginx saw over a client-sent X-Forwarded-For', () => {
    expect(clientIp(req({ 'x-real-ip': '41.90.1.2', 'x-forwarded-for': '1.1.1.1' }))).toBe('41.90.1.2');
    expect(clientIp(req({ 'x-forwarded-for': '1.1.1.1, 2.2.2.2' }))).toBe('1.1.1.1');
    expect(clientIp(req({}))).toBeNull();
  });
});

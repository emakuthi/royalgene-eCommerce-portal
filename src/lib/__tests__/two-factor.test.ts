import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { authenticator } from 'otplib';

process.env.CREDENTIALS_ENCRYPTION_KEY = randomBytes(32).toString('base64');

// The one User row these tests read, and a throttle that counts in memory.
let userRow: Record<string, unknown> | null = null;
const failures = new Map<string, number>();
vi.mock('../supabase-client', () => ({
  supabaseAdmin: {
    from: () => {
      const api = { select: () => api, eq: () => api, maybeSingle: async () => ({ data: userRow, error: null }) };
      return api;
    },
  },
}));
vi.mock('../auth-throttle.server', () => ({
  throttledResponse: async () => null,
  clearThrottle: async (key: string) => { failures.delete(key); },
  recordFailure: async (rules: { key: string; max: number }[]) => {
    const n = (failures.get(rules[0].key) ?? 0) + 1;
    failures.set(rules[0].key, n);
    return n >= rules[0].max ? new Response(null, { status: 429 }) : null;
  },
}));

import { checkCode, hasTwoFactor, newSetup, readChallenge, signChallenge } from '../two-factor.server';
import { encryptSecret } from '../crypto/secret-box.server';

beforeEach(() => {
  failures.clear();
  userRow = null;
});

describe('two-factor', () => {
  it('only counts as on with both the flag and a secret', () => {
    expect(hasTwoFactor({ id: 'u', twoFactorEnabled: true, twoFactorSecret: 'x' })).toBe(true);
    expect(hasTwoFactor({ id: 'u', twoFactorEnabled: true, twoFactorSecret: null })).toBe(false);
    expect(hasTwoFactor({ id: 'u', twoFactorEnabled: false, twoFactorSecret: 'x' })).toBe(false);
  });

  it('a challenge is only good for the kind of sign-in it was made for', () => {
    const c = signChallenge('user-1', 'mobile', { deviceId: 'd1', deviceName: 'Pixel', platform: 'android' } as never);
    expect(readChallenge(c, 'mobile')?.userId).toBe('user-1');
    expect(readChallenge(c, 'mobile')?.device?.deviceId).toBe('d1');
    expect(readChallenge(c, 'portal')).toBeNull();
    expect(readChallenge('not-a-token', 'mobile')).toBeNull();
    expect(readChallenge(undefined, 'mobile')).toBeNull();
  });

  it('a normal sign-in token is not accepted as a challenge', async () => {
    const { signAuthToken } = await import('../auth.server');
    const session = signAuthToken({ userId: 'user-1', organizationId: null, email: 'a@b.c', role: 'super_admin' });
    expect(readChallenge(session, 'portal')).toBeNull();
  });

  it('accepts the current code from the saved secret and refuses others', async () => {
    const secret = authenticator.generateSecret();
    userRow = { twoFactorSecret: encryptSecret(secret) };
    expect(await checkCode('user-1', authenticator.generate(secret))).toBeNull();

    const wrong = await checkCode('user-1', '000000');
    expect(wrong?.status).toBe(400);
    expect((await wrong!.json()).code).toBe('INVALID_CODE');
    expect((await checkCode('user-1', 'abc'))?.status).toBe(400);
  });

  it('locks after 5 wrong codes', async () => {
    userRow = { twoFactorSecret: encryptSecret(authenticator.generateSecret()) };
    for (let i = 0; i < 4; i++) expect((await checkCode('user-1', '000000'))?.status).toBe(400);
    expect((await checkCode('user-1', '000000'))?.status).toBe(429);
  });

  it('setup checks a code against the not-yet-saved secret', async () => {
    const setup = await newSetup('owner@royaltrack.test');
    expect(setup.otpauthUrl).toContain('RoyalTrack');
    expect(setup.qrDataUrl.startsWith('data:image/png;base64,')).toBe(true);
    expect(setup.pendingSecret).not.toContain(setup.secret);
    expect(await checkCode('user-1', authenticator.generate(setup.secret), setup.pendingSecret)).toBeNull();
  });
});

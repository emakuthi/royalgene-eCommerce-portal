import { describe, it, expect, vi } from 'vitest';
import { NextRequest } from 'next/server';

// The account is locked: every sign-in gets the throttle's 429.
vi.mock('@/lib/auth-throttle.server', async () => {
  const { jsonResponse } = await import('@/lib/apiResponse');
  return {
    loginRules: () => [],
    loginAccountKey: () => 'k',
    clearThrottle: async () => {},
    recordFailure: async () => null,
    throttledResponse: async () => jsonResponse(
      { success: false, error: 'Too many attempts. Try again in 15 minutes.', code: 'TOO_MANY_ATTEMPTS' },
      429,
      { 'Retry-After': '900' },
    ),
  };
});
vi.mock('@/lib/supabase-client', () => ({ supabaseAdmin: {} }));
vi.mock('@/lib/activity-tracker', () => ({ trackActivity: async () => null, extractClientIp: () => null, detectDeviceType: () => 'mobile' }));

import { POST } from './route';

const login = (extra: Record<string, unknown>) => POST(new NextRequest('http://localhost/api/mobile/auth/login', {
  method: 'POST',
  body: JSON.stringify({ email: 'owner@shop.co.ke', password: 'x', deviceId: 'd1', ...extra }),
}));

describe('POST /api/mobile/auth/login lockout', () => {
  it('builds that show a 429 get the 429', async () => {
    const res = await login({ appVersion: '1.0.421', platform: 'android' });
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('900');
  });

  it('older builds get the same message as a 403, which they display', async () => {
    for (const appVersion of ['1.0.417', '1.0.418', undefined]) {
      const res = await login({ appVersion, platform: 'android' });
      expect(res.status).toBe(403);
      expect((await res.json()).error).toBe('Too many attempts. Try again in 15 minutes.');
    }
  });

  it('leaves iOS alone', async () => {
    expect((await login({ appVersion: '1.0.3', platform: 'ios' })).status).toBe(429);
  });
});

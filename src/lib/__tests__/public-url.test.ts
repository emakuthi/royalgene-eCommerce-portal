import { describe, expect, it } from 'vitest';
import { publicUrl } from '../urls';

const req = (headers: Record<string, string>) => new Request('https://0.0.0.0:3000/api/x', { headers });

describe('publicUrl', () => {
  it('uses the host the visitor came in on, not the container bind address', () => {
    expect(publicUrl(req({ host: 'portal.elianafashions.co.ke' }), '/login?error=x').toString()).toBe(
      'https://portal.elianafashions.co.ke/login?error=x',
    );
  });

  it('prefers the forwarded host and protocol', () => {
    const r = req({ host: 'internal:3000', 'x-forwarded-host': 'royalgene.royaltrack.royalgenegroup.co.ke', 'x-forwarded-proto': 'https' });
    expect(publicUrl(r, '/api/portal/auth/google/callback').toString()).toBe(
      'https://royalgene.royaltrack.royalgenegroup.co.ke/api/portal/auth/google/callback',
    );
  });

  it('uses http for localhost', () => {
    expect(publicUrl(req({ host: 'localhost:3000' }), '/x').toString()).toBe('http://localhost:3000/x');
  });

  it('falls back to the request URL without a usable host', () => {
    expect(publicUrl(req({ host: '0.0.0.0:3000' }), '/x').toString()).toBe('https://0.0.0.0:3000/x');
  });
});

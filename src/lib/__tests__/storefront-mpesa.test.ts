import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const { state, startStkPayment, isMpesaEnabled } = vi.hoisted(() => ({
  state: { order: null as Record<string, unknown> | null, latest: null as Record<string, unknown> | null },
  startStkPayment: vi.fn(async () => ({ ok: true, payment: { id: 'pay-1', status: 'pending' }, message: 'sent' })),
  isMpesaEnabled: vi.fn(async () => true),
}));

vi.mock('../supabase-client', () => ({
  supabaseAdmin: {
    from: (table: string) => {
      const c: Record<string, unknown> = {
        select: () => c, eq: () => c, order: () => c, limit: () => c,
        maybeSingle: async () => ({ data: table === 'Order' ? state.order : state.latest, error: null }),
      };
      return c;
    },
  },
}));
vi.mock('../mpesa-payments.server', () => ({ startStkPayment, isMpesaEnabled, getStkPayment: vi.fn() }));

import { isStorefrontRequest, startOrderPrompt } from '../storefront-mpesa.server';

beforeEach(() => {
  vi.clearAllMocks();
  state.order = { id: 'o1', organizationId: 'org-1', orderNumber: 'ORD-7', total: 1499.5, paymentStatus: 'pending', status: 'pending' };
  state.latest = null;
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('isStorefrontRequest', () => {
  it('trusts only the exact shared secret, and nothing when it is not set', () => {
    vi.stubEnv('STOREFRONT_SERVICE_SECRET', 's3cret-value');
    expect(isStorefrontRequest('Bearer s3cret-value')).toBe(true);
    expect(isStorefrontRequest('Bearer s3cret-valuX')).toBe(false);
    expect(isStorefrontRequest(null)).toBe(false);
    vi.stubEnv('STOREFRONT_SERVICE_SECRET', '');
    expect(isStorefrontRequest('Bearer ')).toBe(false);
  });
});

describe('startOrderPrompt', () => {
  it('charges the order\'s own total (rounded up), for that store\'s order', async () => {
    const r = await startOrderPrompt('org-1', 'o1', '0712345678');
    expect(r.ok).toBe(true);
    expect(startStkPayment).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-1', orderId: 'o1', amount: 1500, phone: '0712345678' }));
  });

  it('refuses orders that are missing, paid or cancelled, and stores without M-Pesa keys', async () => {
    state.order = null;
    expect(await startOrderPrompt('org-1', 'o1', '0712345678')).toMatchObject({ ok: false, status: 404 });
    state.order = { id: 'o1', total: 10, paymentStatus: 'completed', status: 'pending' };
    expect(await startOrderPrompt('org-1', 'o1', '0712345678')).toMatchObject({ ok: false, code: 'ALREADY_PAID' });
    state.order = { id: 'o1', total: 10, paymentStatus: 'pending', status: 'cancelled' };
    expect(await startOrderPrompt('org-1', 'o1', '0712345678')).toMatchObject({ ok: false, code: 'ORDER_CANCELLED' });
    state.order = { id: 'o1', total: 10, paymentStatus: 'pending', status: 'pending' };
    isMpesaEnabled.mockResolvedValueOnce(false);
    expect(await startOrderPrompt('org-1', 'o1', '0712345678')).toMatchObject({ ok: false, code: 'MPESA_NOT_CONFIGURED' });
    expect(startStkPayment).not.toHaveBeenCalled();
  });

  it('sends one prompt at a time', async () => {
    state.latest = { id: 'pay-0', status: 'pending', createdAt: new Date().toISOString() };
    expect(await startOrderPrompt('org-1', 'o1', '0712345678')).toMatchObject({ ok: false, code: 'PROMPT_PENDING' });
    state.latest = { id: 'pay-0', status: 'pending', createdAt: new Date(Date.now() - 5 * 60_000).toISOString() };
    expect((await startOrderPrompt('org-1', 'o1', '0712345678')).ok).toBe(true);
  });
});

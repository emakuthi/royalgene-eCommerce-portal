import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/integrations/tenant-integration-config.server', () => ({ getMpesaConfig: vi.fn() }));
vi.mock('@/lib/logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { createMpesaClient } from '../mpesa';

const client = () => createMpesaClient({
  consumerKey: 'ck', consumerSecret: 'cs', businessShortCode: '600000', passkey: 'pk', environment: 'sandbox', callbackUrl: 'https://royaltrack.test/cb',
});

/** Sends one prompt against a stubbed Daraja and returns the STK request body. */
async function stkBody(accountReference: string): Promise<Record<string, unknown>> {
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => (String(url).includes('/oauth/')
    ? new Response(JSON.stringify({ access_token: 't', expires_in: 3599 }))
    : new Response(JSON.stringify({ ResponseCode: '0', CheckoutRequestID: 'ws_CO_1' }))));
  vi.stubGlobal('fetch', fetchMock);
  await client().initiateStkPush({ phoneNumber: '0712345678', amount: 10, accountReference, transactionDescription: 'RoyalTrack' });
  const stk = fetchMock.mock.calls.find(([url]) => String(url).includes('stkpush'));
  return JSON.parse(String(stk?.[1]?.body));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('MpesaClient account reference', () => {
  it('keeps a reference that already fits M-Pesa (RoyalTrack plan payments)', async () => {
    expect((await stkBody('RT0B6F4E7A11')).AccountReference).toBe('RT0B6F4E7A11');
  });

  it('still shortens a shop payment id to ORD + digits', async () => {
    expect((await stkBody('0b6f4e7a-1111-2222-3333-444455556666')).AccountReference).toMatch(/^ORD\d{1,9}$/);
  });
});

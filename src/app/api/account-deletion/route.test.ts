import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const sendEmail = vi.fn();
vi.mock('@/lib/email/smtp-client', () => ({ sendEmail: (...a: unknown[]) => sendEmail(...a) }));
vi.mock('@/lib/logger', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

import { POST } from './route';

const post = (body: unknown) => POST(new NextRequest('https://royaltrack.example.test/api/account-deletion', { method: 'POST', body: JSON.stringify(body) }));

beforeEach(() => {
  sendEmail.mockReset();
  sendEmail.mockResolvedValue({ ok: true });
});

describe('POST /api/account-deletion', () => {
  it('emails the request to the support inbox', async () => {
    const res = await post({ email: ' Owner@Mailinator.com ', workspace: 'Shop <b>', scope: 'workspace' });
    expect(res.status).toBe(200);
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: 'admin@royalgenegroup.co.ke', subject: 'Account deletion request: owner@mailinator.com' }));
    const { html, text } = sendEmail.mock.calls[0][0];
    expect(html).toContain('Shop &lt;b&gt;');
    expect(text).toContain('whole workspace');
  });

  it('refuses a request without a valid email', async () => {
    expect((await post({ email: 'nope' })).status).toBe(400);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('quietly drops bot submissions', async () => {
    expect((await post({ email: 'bot@mailinator.com', website: 'spam' })).status).toBe(200);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('points to the inbox when the email cannot be sent', async () => {
    sendEmail.mockResolvedValue({ ok: false, error: 'smtp down' });
    const res = await post({ email: 'owner@mailinator.com' });
    expect(res.status).toBe(502);
    expect((await res.json()).error).toContain('admin@royalgenegroup.co.ke');
  });
});

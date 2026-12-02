import { NextRequest, NextResponse } from 'next/server';
import { handlePlatformMpesaCallback } from '@/lib/platform-mpesa.server';
import logger from '@/lib/logger';

// POST /api/webhooks/platform-mpesa/[token] — Safaricom's STK push result for
// a plan or add-on payment to RoyalTrack's Paybill. The unguessable
// per-payment token in the URL stands in for a signature, which Daraja
// doesn't provide. Always answers "accepted" so Safaricom doesn't keep retrying.
export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const body = await request.json().catch(() => null);
  try {
    const matched = body ? await handlePlatformMpesaCallback(token, body) : false;
    if (!matched) logger.warn('[platform-mpesa] callback did not match an open payment');
  } catch (err) {
    logger.error('[platform-mpesa] callback failed', { error: err instanceof Error ? err.message : String(err) });
  }
  return NextResponse.json({ ResultCode: 0, ResultDesc: 'Accepted' });
}

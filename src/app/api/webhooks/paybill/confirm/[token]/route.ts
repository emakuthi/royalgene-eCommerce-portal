import { NextRequest, NextResponse } from 'next/server';
import { handlePaybillConfirmation, isValidC2BToken } from '@/lib/platform-mpesa.server';
import logger from '@/lib/logger';

// POST /api/webhooks/paybill/confirm/[token] — Safaricom's C2B confirmation
// for a payment made to RoyalTrack's Paybill from the payer's own M-Pesa menu.
// One URL for every payment, so PLATFORM_MPESA_C2B_TOKEN in the path stands in
// for a signature. The account no. finds the plan or add-on payment.
// Always answers "accepted" so Safaricom doesn't keep retrying.
export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!isValidC2BToken(token)) {
    logger.warn('[platform-mpesa] Paybill confirmation with a wrong token');
    return NextResponse.json({ ResultCode: 0, ResultDesc: 'Accepted' });
  }
  const body = await request.json().catch(() => null);
  try {
    const outcome = body ? await handlePaybillConfirmation(body) : 'ignored';
    logger.info('[platform-mpesa] Paybill confirmation', { outcome, ref: body?.BillRefNumber, transId: body?.TransID });
  } catch (err) {
    logger.error('[platform-mpesa] Paybill confirmation failed', { error: err instanceof Error ? err.message : String(err), transId: body?.TransID });
  }
  return NextResponse.json({ ResultCode: 0, ResultDesc: 'Accepted' });
}

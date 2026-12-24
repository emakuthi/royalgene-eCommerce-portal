import { NextRequest, NextResponse } from 'next/server';
import { isValidC2BToken, validatePaybillPayment } from '@/lib/platform-mpesa.server';
import logger from '@/lib/logger';

// POST /api/webhooks/paybill/validate/[token] — Safaricom asking whether to
// accept a payment to RoyalTrack's Paybill (only once they enable validation
// on the short code). Refuses an account no. that looks like ours but isn't
// open, or too little for it; on any error the payment goes through.
export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const accept = { ResultCode: '0', ResultDesc: 'Accepted' };
  if (!isValidC2BToken(token)) return NextResponse.json(accept);
  const body = await request.json().catch(() => null);
  try {
    return NextResponse.json(body ? await validatePaybillPayment(body) : accept);
  } catch (err) {
    logger.error('[platform-mpesa] Paybill validation failed', { error: err instanceof Error ? err.message : String(err) });
    return NextResponse.json(accept);
  }
}

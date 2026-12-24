import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/authorize';
import { jsonResponse, optionsResponse } from '@/lib/apiResponse';
import { getPlatformMpesaPayment, platformPaybillNumber } from '@/lib/platform-mpesa.server';
import logger from '@/lib/logger';

// GET /api/portal/billing/mpesa/[id] — a plan or add-on payment prompt, polled
// by the payer's screen until it settles. Once paid, the plan or add-on has
// been extended by the time this answers.
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = requireAuth(request);
  if (auth instanceof NextResponse) return auth;
  if (!auth.organizationId) return jsonResponse({ success: false, error: 'No organization on this account' }, 400);
  const { id } = await params;
  try {
    const payment = await getPlatformMpesaPayment(auth.organizationId, id);
    if (!payment) return jsonResponse({ success: false, error: 'Payment not found' }, 404);
    return jsonResponse({ success: true, data: { ...payment, paybillNumber: platformPaybillNumber() } });
  } catch (error) {
    logger.error('Platform M-Pesa status error', { error: error instanceof Error ? error.message : String(error) });
    return jsonResponse({ success: false, error: 'Internal server error' }, 500);
  }
}

export function OPTIONS() {
  return optionsResponse('GET,OPTIONS');
}

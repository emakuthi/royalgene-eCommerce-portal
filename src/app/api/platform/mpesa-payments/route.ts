import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/authorize';
import { jsonResponse, optionsResponse } from '@/lib/apiResponse';
import { isPlatformPaybillConfigured, listPlatformMpesaPayments, listUnappliedPaybillPayments, platformMpesaEnvironment, platformPaybillNumber } from '@/lib/platform-mpesa.server';
import logger from '@/lib/logger';

/** GET /api/platform/mpesa-payments — the latest plan and add-on payments to RoyalTrack's Paybill (super_admin). */
export async function GET(request: NextRequest) {
  const auth = requireRole(request, ['super_admin']);
  if (auth instanceof NextResponse) return auth;
  try {
    const limit = Number(request.nextUrl.searchParams.get('limit')) || 50;
    const [payments, unapplied] = await Promise.all([listPlatformMpesaPayments(limit), listUnappliedPaybillPayments(limit)]);
    return jsonResponse({
      success: true,
      data: {
        environment: platformMpesaEnvironment(),
        paybillNumber: platformPaybillNumber(),
        // PLATFORM_MPESA_C2B_TOKEN is set, so payers are offered the Paybill details.
        paybillReady: isPlatformPaybillConfigured(),
        payments,
        unapplied,
      },
    });
  } catch (error) {
    logger.error('Platform M-Pesa list error', { error: error instanceof Error ? error.message : String(error) });
    return jsonResponse({ success: false, error: 'Internal server error' }, 500);
  }
}

export function OPTIONS() {
  return optionsResponse('GET,OPTIONS');
}

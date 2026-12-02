import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/authorize';
import { jsonResponse, optionsResponse } from '@/lib/apiResponse';
import { isPlatformMpesaConfigured, listPlatformMpesaPayments } from '@/lib/platform-mpesa.server';
import logger from '@/lib/logger';

/** GET /api/platform/mpesa-payments — the latest plan and add-on payments to RoyalTrack's Paybill (super_admin). */
export async function GET(request: NextRequest) {
  const auth = requireRole(request, ['super_admin']);
  if (auth instanceof NextResponse) return auth;
  try {
    const payments = await listPlatformMpesaPayments(Number(request.nextUrl.searchParams.get('limit')) || 50);
    return jsonResponse({ success: true, data: { configured: isPlatformMpesaConfigured(), payments } });
  } catch (error) {
    logger.error('Platform M-Pesa list error', { error: error instanceof Error ? error.message : String(error) });
    return jsonResponse({ success: false, error: 'Internal server error' }, 500);
  }
}

export function OPTIONS() {
  return optionsResponse('GET,OPTIONS');
}

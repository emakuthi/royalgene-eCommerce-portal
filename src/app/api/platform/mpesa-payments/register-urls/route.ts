import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/authorize';
import { jsonResponse, optionsResponse } from '@/lib/apiResponse';
import { PlatformMpesaError, registerPaybillUrls } from '@/lib/platform-mpesa.server';
import logger from '@/lib/logger';

/**
 * POST /api/platform/mpesa-payments/register-urls — tells Safaricom where to
 * report payments made to RoyalTrack's Paybill from the payer's own M-Pesa
 * menu (super_admin). Needed once per short code; on production keys
 * Safaricom won't let it be changed again without their support.
 */
export async function POST(request: NextRequest) {
  const auth = requireRole(request, ['super_admin']);
  if (auth instanceof NextResponse) return auth;
  try {
    const result = await registerPaybillUrls();
    logger.info('[platform-mpesa] C2B URLs registered', { response: result.response });
    // The token is in the URLs; show only where they point.
    return jsonResponse({ success: true, data: { response: result.response, confirmationUrl: result.confirmationUrl.replace(/[^/]+$/, '…') } });
  } catch (error) {
    if (error instanceof PlatformMpesaError) return jsonResponse({ success: false, error: error.message, code: error.code }, error.status);
    const message = error instanceof Error ? error.message : String(error);
    logger.error('[platform-mpesa] C2B URL registration failed', { error: message });
    return jsonResponse({ success: false, error: `Safaricom refused: ${message}` }, 502);
  }
}

export function OPTIONS() {
  return optionsResponse('POST,OPTIONS');
}

import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/authorize';
import { jsonResponse, optionsResponse } from '@/lib/apiResponse';
import { isOwnerLevelCaller } from '@/lib/permissions.server';
import { PlatformMpesaError, platformPaybillNumber, startPlatformMpesaPayment } from '@/lib/platform-mpesa.server';
import logger from '@/lib/logger';

// POST /api/portal/billing/mpesa — { purpose: 'plan' | 'addon', planId?, interval, channel?, phone? }
// Sends an M-Pesa prompt from RoyalTrack's Paybill to pay one period of the
// plan (org admin) or the online store add-on (owner-level). With channel
// 'paybill' no prompt is sent: the answer carries the Paybill number and
// account no. to pay from the payer's own M-Pesa menu. Either way the screen
// then polls GET /api/portal/billing/mpesa/<id> until it is paid or not.
// Under /api/portal/billing so a read-only workspace can still pay.
export async function POST(request: NextRequest) {
  const auth = requireAuth(request);
  if (auth instanceof NextResponse) return auth;
  if (!auth.organizationId) return jsonResponse({ success: false, error: 'No organization on this account' }, 400);

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const purpose = body.purpose === 'addon' ? 'addon' : body.purpose === 'plan' || body.purpose === undefined ? 'plan' : null;
  const interval = body.interval === 'annually' ? 'annually' : body.interval === 'monthly' ? 'monthly' : null;
  const channel = body.channel === 'paybill' ? 'paybill' : 'stk';
  if (!purpose || !interval || (channel === 'stk' && typeof body.phone !== 'string')) {
    return jsonResponse({ success: false, error: 'purpose ("plan" | "addon"), interval ("monthly" | "annually") and phone (unless channel is "paybill") are required' }, 400);
  }
  const allowed = purpose === 'plan' ? auth.role === 'admin' || auth.role === 'super_admin' : await isOwnerLevelCaller(auth);
  if (!allowed) return jsonResponse({ success: false, error: 'Only workspace admins can pay for this.', code: 'FORBIDDEN' }, 403);

  try {
    const payment = await startPlatformMpesaPayment({
      organizationId: auth.organizationId,
      requestedBy: typeof auth.userId === 'string' ? auth.userId : null,
      purpose,
      planId: typeof body.planId === 'string' ? body.planId : null,
      interval,
      channel,
      phone: typeof body.phone === 'string' ? body.phone : null,
    });
    return jsonResponse({
      success: true,
      data: { ...payment, paybillNumber: platformPaybillNumber() },
      message: channel === 'paybill' ? 'Pay to the Paybill with this account no.' : 'Check your phone and enter your M-Pesa PIN.',
    });
  } catch (error) {
    if (error instanceof PlatformMpesaError) {
      return jsonResponse({ success: false, error: error.message, ...(error.code ? { code: error.code } : {}) }, error.status);
    }
    logger.error('Platform M-Pesa payment error', { error: error instanceof Error ? error.message : String(error) });
    return jsonResponse({ success: false, error: 'Internal server error' }, 500);
  }
}

export function OPTIONS() {
  return optionsResponse('POST,OPTIONS');
}

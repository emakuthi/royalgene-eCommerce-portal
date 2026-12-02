import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/authorize';
import { jsonResponse, optionsResponse } from '@/lib/apiResponse';
import { isOwnerLevelCaller } from '@/lib/permissions.server';
import { PlatformMpesaError, startPlatformMpesaPayment } from '@/lib/platform-mpesa.server';
import logger from '@/lib/logger';

// POST /api/portal/billing/mpesa — { purpose: 'plan' | 'addon', planId?, interval, phone }
// Sends an M-Pesa prompt from RoyalTrack's Paybill to pay one period of the
// plan (org admin) or the online store add-on (owner-level). The screen then
// polls GET /api/portal/billing/mpesa/<id> until it is paid or not.
// Under /api/portal/billing so a read-only workspace can still pay.
export async function POST(request: NextRequest) {
  const auth = requireAuth(request);
  if (auth instanceof NextResponse) return auth;
  if (!auth.organizationId) return jsonResponse({ success: false, error: 'No organization on this account' }, 400);

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const purpose = body.purpose === 'addon' ? 'addon' : body.purpose === 'plan' || body.purpose === undefined ? 'plan' : null;
  const interval = body.interval === 'annually' ? 'annually' : body.interval === 'monthly' ? 'monthly' : null;
  if (!purpose || !interval || typeof body.phone !== 'string') {
    return jsonResponse({ success: false, error: 'purpose ("plan" | "addon"), interval ("monthly" | "annually") and phone are required' }, 400);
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
      phone: body.phone,
    });
    return jsonResponse({ success: true, data: payment, message: 'Check your phone and enter your M-Pesa PIN.' });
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

import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/authorize';
import { jsonResponse, optionsResponse } from '@/lib/apiResponse';
import { getPlatformMpesaPayment, PlatformMpesaError, platformPaybillNumber, submitPaybillReceipt } from '@/lib/platform-mpesa.server';
import { isOwnerLevelCaller } from '@/lib/permissions.server';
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

// POST /api/portal/billing/mpesa/[id] — { mpesaCode }: the payer paid to the
// Paybill from their own M-Pesa menu and gives the code from their SMS. It
// stays pending until a super admin confirms it on /platform.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = requireAuth(request);
  if (auth instanceof NextResponse) return auth;
  if (!auth.organizationId) return jsonResponse({ success: false, error: 'No organization on this account' }, 400);
  const allowed = auth.role === 'admin' || auth.role === 'super_admin' || (await isOwnerLevelCaller(auth));
  if (!allowed) return jsonResponse({ success: false, error: 'Only workspace admins can pay for this.', code: 'FORBIDDEN' }, 403);
  const { id } = await params;
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  if (typeof body.mpesaCode !== 'string') return jsonResponse({ success: false, error: 'mpesaCode is required' }, 400);
  try {
    const payment = await submitPaybillReceipt(auth.organizationId, id, body.mpesaCode);
    return jsonResponse({ success: true, data: { ...payment, paybillNumber: platformPaybillNumber() }, message: 'Thanks. We\'re checking your payment.' });
  } catch (error) {
    if (error instanceof PlatformMpesaError) {
      return jsonResponse({ success: false, error: error.message, ...(error.code ? { code: error.code } : {}) }, error.status);
    }
    logger.error('Platform M-Pesa code submit error', { error: error instanceof Error ? error.message : String(error) });
    return jsonResponse({ success: false, error: 'Internal server error' }, 500);
  }
}

export function OPTIONS() {
  return optionsResponse('GET,POST,OPTIONS');
}

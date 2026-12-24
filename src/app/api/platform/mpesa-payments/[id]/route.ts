import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/authorize';
import { jsonResponse, optionsResponse } from '@/lib/apiResponse';
import { PlatformMpesaError, reviewPaybillPayment } from '@/lib/platform-mpesa.server';
import logger from '@/lib/logger';

/**
 * POST /api/platform/mpesa-payments/[id] — { action: 'confirm' | 'reject', receipt?, reason? }
 * A super admin confirms a Paybill payment against the Paybill statement
 * (which extends the plan or add-on) or rejects it. The payer is emailed.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = requireRole(request, ['super_admin']);
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const action = body.action === 'confirm' || body.action === 'reject' ? body.action : null;
  if (!action) return jsonResponse({ success: false, error: 'action ("confirm" | "reject") is required' }, 400);
  try {
    const payment = await reviewPaybillPayment({
      id,
      reviewedBy: typeof auth.userId === 'string' ? auth.userId : null,
      action,
      receipt: typeof body.receipt === 'string' ? body.receipt : null,
      reason: typeof body.reason === 'string' ? body.reason : null,
    });
    return jsonResponse({ success: true, data: payment });
  } catch (error) {
    if (error instanceof PlatformMpesaError) return jsonResponse({ success: false, error: error.message, code: error.code }, error.status);
    logger.error('Platform M-Pesa review error', { error: error instanceof Error ? error.message : String(error) });
    return jsonResponse({ success: false, error: 'Internal server error' }, 500);
  }
}

export function OPTIONS() {
  return optionsResponse('POST,OPTIONS');
}

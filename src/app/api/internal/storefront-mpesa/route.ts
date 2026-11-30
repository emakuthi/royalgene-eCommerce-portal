import { NextRequest } from 'next/server';
import { jsonResponse } from '@/lib/apiResponse';
import { getOrderPrompt, isStorefrontRequest, startOrderPrompt } from '@/lib/storefront-mpesa.server';
import logger from '@/lib/logger';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What the shopper's browser may see of a prompt (no phone, no ids beyond the order's). */
function publicPrompt(p: { status: string; resultDesc: string | null; mpesaReceipt: string | null; createdAt: string }) {
  return { status: p.status, message: p.resultDesc, receipt: p.mpesaReceipt, createdAt: p.createdAt };
}

/**
 * POST /api/internal/storefront-mpesa { organizationId, orderId, phone }
 * Sends an M-Pesa prompt for a website order with the store's own Daraja keys.
 * Called only by the storefront server (Authorization: Bearer STOREFRONT_SERVICE_SECRET).
 */
export async function POST(request: NextRequest) {
  if (!process.env.STOREFRONT_SERVICE_SECRET) return jsonResponse({ success: false, error: 'Not configured' }, 503);
  if (!isStorefrontRequest(request.headers.get('authorization'))) return jsonResponse({ success: false, error: 'Unauthorized' }, 401);
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const { organizationId, orderId, phone } = body;
    if (typeof organizationId !== 'string' || !UUID.test(organizationId) || typeof orderId !== 'string' || !UUID.test(orderId) || typeof phone !== 'string') {
      return jsonResponse({ success: false, error: 'organizationId, orderId and phone are required' }, 400);
    }
    const result = await startOrderPrompt(organizationId, orderId, phone);
    if (!result.ok) return jsonResponse({ success: false, error: result.error, code: result.code }, result.status);
    return jsonResponse({ success: true, data: publicPrompt(result.payment), message: 'Check your phone and enter your M-Pesa PIN.' });
  } catch (error) {
    logger.error('Storefront M-Pesa prompt error', { error: error instanceof Error ? error.message : String(error) });
    return jsonResponse({ success: false, error: 'Could not send the M-Pesa prompt' }, 500);
  }
}

/** GET /api/internal/storefront-mpesa?organizationId=…&orderId=… — the order's latest prompt. */
export async function GET(request: NextRequest) {
  if (!process.env.STOREFRONT_SERVICE_SECRET) return jsonResponse({ success: false, error: 'Not configured' }, 503);
  if (!isStorefrontRequest(request.headers.get('authorization'))) return jsonResponse({ success: false, error: 'Unauthorized' }, 401);
  const params = request.nextUrl.searchParams;
  const organizationId = params.get('organizationId') ?? '';
  const orderId = params.get('orderId') ?? '';
  if (!UUID.test(organizationId) || !UUID.test(orderId)) return jsonResponse({ success: false, error: 'organizationId and orderId are required' }, 400);
  try {
    const prompt = await getOrderPrompt(organizationId, orderId);
    return jsonResponse({ success: true, data: prompt ? publicPrompt(prompt) : null });
  } catch (error) {
    logger.error('Storefront M-Pesa status error', { error: error instanceof Error ? error.message : String(error) });
    return jsonResponse({ success: false, error: 'Could not check the payment' }, 500);
  }
}

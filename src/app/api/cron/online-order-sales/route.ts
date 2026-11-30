import { NextRequest } from 'next/server';
import { jsonResponse } from '@/lib/apiResponse';
import { syncOnlineOrderSales } from '@/lib/online-orders.server';
import logger from '@/lib/logger';

/**
 * GET /api/cron/online-order-sales — a Coolify scheduled task (scripts/run-cron.mjs),
 * every few minutes. Records paid website orders as sales and undoes cancelled
 * ones, for every workspace that has picked an online shop.
 * Guarded by CRON_SECRET (Authorization: Bearer $CRON_SECRET).
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const authHeader = request.headers.get('authorization');
  if (!secret || authHeader !== `Bearer ${secret}`) {
    return jsonResponse({ success: false, error: 'Unauthorized' }, 401);
  }
  const result = await syncOnlineOrderSales();
  logger.info('Cron online order sales', { ...result });
  return jsonResponse({ success: true, data: result });
}

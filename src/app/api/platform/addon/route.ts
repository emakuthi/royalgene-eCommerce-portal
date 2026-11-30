import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/authorize';
import { jsonResponse, optionsResponse } from '@/lib/apiResponse';
import { getAddonCounts, getAddonPrice, StoreAddonError, updateAddonPrice, type PlatformAddon } from '@/lib/store-addon.server';
import logger from '@/lib/logger';

function view(price: PlatformAddon) {
  return {
    name: price.name,
    monthlyPrice: price.monthlyPriceKobo / 100,
    annualPrice: price.annualPriceKobo / 100,
    currency: price.currency,
    trialDays: price.trialDays,
    paystackMonthly: Boolean(price.paystackMonthlyPlanCode),
    paystackAnnual: Boolean(price.paystackAnnualPlanCode),
  };
}

/** GET /api/platform/addon — the online store add-on's price and who has it (super_admin). */
export async function GET(request: NextRequest) {
  const auth = requireRole(request, ['super_admin']);
  if (auth instanceof NextResponse) return auth;
  try {
    const price = await getAddonPrice();
    if (!price) return jsonResponse({ success: false, error: 'The online store add-on is not set up (migration 20261202_01).' }, 503);
    return jsonResponse({ success: true, data: { ...view(price), counts: await getAddonCounts() } });
  } catch (error) {
    logger.error('Platform add-on read error', { error: error instanceof Error ? error.message : String(error) });
    return jsonResponse({ success: false, error: 'Internal server error' }, 500);
  }
}

/** PUT /api/platform/addon { monthlyPrice, annualPrice, trialDays } — prices in KES (super_admin). */
export async function PUT(request: NextRequest) {
  const auth = requireRole(request, ['super_admin']);
  if (auth instanceof NextResponse) return auth;
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const price = await updateAddonPrice({
      monthlyPrice: Number(body.monthlyPrice),
      annualPrice: Number(body.annualPrice),
      trialDays: Number(body.trialDays),
    });
    return jsonResponse({ success: true, data: { ...view(price), counts: await getAddonCounts() } });
  } catch (error) {
    if (error instanceof StoreAddonError) return jsonResponse({ success: false, error: error.message }, error.status);
    logger.error('Platform add-on update error', { error: error instanceof Error ? error.message : String(error) });
    return jsonResponse({ success: false, error: 'Internal server error' }, 500);
  }
}

export function OPTIONS() {
  return optionsResponse('GET,PUT,OPTIONS');
}

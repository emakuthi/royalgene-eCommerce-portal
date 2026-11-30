import { NextRequest, NextResponse } from 'next/server';
import { requireTenantUser } from '@/lib/authorize';
import { jsonResponse, optionsResponse } from '@/lib/apiResponse';
import { hasCapability } from '@/lib/permissions.server';
import { setProductOnWebsite } from '@/lib/product-website.server';
import logger from '@/lib/logger';

/**
 * POST /api/portal/products/[id]/website   { shown: boolean }
 * Show the product on the workspace's website, or keep it off (it stays on sale in the shops).
 * Workspace admins with edit_inventory only.
 */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const auth = requireTenantUser(request);
    if (auth instanceof NextResponse) return auth;
    const isAdmin = auth.role === 'admin' || auth.role === 'super_admin';
    if (!isAdmin || !(await hasCapability(auth, 'edit_inventory'))) {
      return jsonResponse({ success: false, error: 'Only workspace admins can change what the website shows.', code: 'FORBIDDEN' }, 403);
    }
    const body = (await request.json().catch(() => ({}))) as { shown?: unknown };
    if (typeof body.shown !== 'boolean') return jsonResponse({ success: false, error: 'shown must be true or false' }, 400);
    const { id } = await context.params;
    const result = await setProductOnWebsite(auth.organizationId as string, id, body.shown);
    if (!result.ok) return jsonResponse({ success: false, error: result.error }, result.status);
    return jsonResponse({
      success: true,
      data: { productIds: result.productIds, isHidden: result.isHidden },
      message: body.shown ? 'Now shown on your website' : 'Hidden from your website',
    });
  } catch (error) {
    logger.error('Portal product website visibility error', { error: error instanceof Error ? error.message : String(error) });
    return jsonResponse({ success: false, error: 'Internal server error' }, 500);
  }
}

export function OPTIONS() {
  return optionsResponse('POST,OPTIONS');
}

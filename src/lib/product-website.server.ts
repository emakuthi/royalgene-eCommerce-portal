import 'server-only';
import { supabaseAdmin } from './supabase-client';
import { sameItemProducts } from './product-archive.server';

/**
 * Show on website: whether the workspace's online store (the storefront)
 * lists a product. Hiding it there changes nothing in the shops. Like
 * archiving, it applies to every shop's copy of the item (same SKU), since
 * the website shows the item once.
 */
export async function setProductOnWebsite(
  organizationId: string,
  productId: string,
  shown: boolean,
): Promise<{ ok: true; productIds: string[]; isHidden: boolean } | { ok: false; status: number; error: string }> {
  const { data: product, error } = await supabaseAdmin
    .from('Product')
    .select('id, kind, sku, deletedAt')
    .eq('id', productId)
    .eq('organizationId', organizationId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!product || product.deletedAt) return { ok: false, status: 404, error: 'Product not found' };

  const ids = (await sameItemProducts(organizationId, product)).map((p) => p.id);
  const { error: updateError } = await supabaseAdmin
    .from('Product')
    .update({ isHidden: !shown, updatedAt: new Date().toISOString() })
    .in('id', ids)
    .eq('organizationId', organizationId);
  if (updateError) throw new Error(updateError.message);
  return { ok: true, productIds: ids, isHidden: !shown };
}

import 'server-only';
import { timingSafeEqual } from 'node:crypto';
import { supabaseAdmin } from './supabase-client';
import { getStkPayment, isMpesaEnabled, startStkPayment, type MpesaPayment, type StartResult } from './mpesa-payments.server';

/**
 * M-Pesa prompts for website orders. The storefront (royalgene-eCommerce)
 * never holds a workspace's Daraja keys: it asks the portal, authenticated
 * with the shared STOREFRONT_SERVICE_SECRET, to prompt the shopper's phone
 * for one of that store's orders. The prompt is an ordinary MpesaPayment
 * carrying the orderId, so the usual callback/query settles it and a
 * success marks the order paid.
 */

/** True when the request carries the storefront's shared secret. Unset secret: nothing is trusted. */
export function isStorefrontRequest(header: string | null): boolean {
  const expected = process.env.STOREFRONT_SERVICE_SECRET;
  if (!expected || !header) return false;
  const given = header.replace(/^Bearer\s+/i, '');
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

interface OrderRow {
  id: string;
  organizationId: string;
  orderNumber: string | null;
  total: number | string;
  paymentStatus: string | null;
  status: string | null;
}

/** A prompt still on the shopper's phone blocks another for this long. */
const ONE_PROMPT_AT_A_TIME_MS = 90_000;

export async function startOrderPrompt(organizationId: string, orderId: string, phone: string): Promise<StartResult> {
  const { data, error } = await supabaseAdmin
    .from('Order')
    .select('id, organizationId, orderNumber, total, paymentStatus, status')
    .eq('id', orderId)
    .eq('organizationId', organizationId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const order = data as OrderRow | null;
  if (!order) return { ok: false, status: 404, code: 'ORDER_NOT_FOUND', error: 'Order not found' };
  if (order.paymentStatus === 'completed') return { ok: false, status: 409, code: 'ALREADY_PAID', error: 'This order is already paid.' };
  if (order.status === 'cancelled') return { ok: false, status: 409, code: 'ORDER_CANCELLED', error: 'This order was cancelled.' };
  if (!(await isMpesaEnabled(organizationId))) {
    return { ok: false, status: 409, code: 'MPESA_NOT_CONFIGURED', error: 'This store takes M-Pesa by Paybill/Till only.' };
  }

  const latest = await latestPayment(organizationId, orderId);
  if (latest?.status === 'pending' && Date.now() - Date.parse(latest.createdAt) < ONE_PROMPT_AT_A_TIME_MS) {
    return { ok: false, status: 409, code: 'PROMPT_PENDING', error: 'A payment prompt was just sent. Check your phone.' };
  }

  return startStkPayment({
    organizationId,
    shopId: null,
    requestedBy: null,
    phone,
    // The order's own total, never an amount the browser sends.
    amount: Math.ceil(Number(order.total)),
    description: `Order ${order.orderNumber ?? ''}`.trim(),
    orderId,
  });
}

/** The order's most recent prompt, brought up to date with Safaricom when it has gone quiet. */
export async function getOrderPrompt(organizationId: string, orderId: string): Promise<MpesaPayment | null> {
  const latest = await latestPayment(organizationId, orderId);
  return latest ? getStkPayment(organizationId, latest.id) : null;
}

async function latestPayment(organizationId: string, orderId: string): Promise<{ id: string; status: string; createdAt: string } | null> {
  const { data, error } = await supabaseAdmin
    .from('MpesaPayment')
    .select('id, status, createdAt')
    .eq('organizationId', organizationId)
    .eq('orderId', orderId)
    .order('createdAt', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data as { id: string; status: string; createdAt: string } | null;
}

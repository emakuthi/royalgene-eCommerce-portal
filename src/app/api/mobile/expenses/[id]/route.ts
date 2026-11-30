import { rejectIfDeactivated } from '@/lib/deactivated-staff.server';
import { NextRequest } from 'next/server';
import { verifyToken } from '@/lib/auth.server';
import { jsonResponse, optionsResponse } from '@/lib/apiResponse';
import { deleteExpense, expenseScopeFor, updateExpense } from '@/lib/expenses.server';

// PATCH /api/mobile/expenses/{id} { shopId?, categoryId?, amount?, currency?, description?, expenseDate? } — staff: only their own.
export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const token = request.headers.get('Authorization')?.replace('Bearer ', '');
  const payload = token ? verifyToken(token) : null;
  if (!payload?.organizationId) return jsonResponse({ success: false, error: 'Unauthorized', code: 'UNAUTHORIZED' }, 401);
  const deactivated = await rejectIfDeactivated(payload);
  if (deactivated) return deactivated;
  const { id } = await context.params;
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const data = await updateExpense(id, payload.organizationId, {
    shopId: typeof body.shopId === 'string' ? body.shopId : undefined,
    categoryId: body.categoryId === undefined ? undefined : (typeof body.categoryId === 'string' ? body.categoryId : null),
    amount: body.amount === undefined ? undefined : Number(body.amount),
    currency: typeof body.currency === 'string' ? body.currency : undefined,
    description: body.description === undefined ? undefined : (typeof body.description === 'string' ? body.description : null),
    expenseDate: typeof body.expenseDate === 'string' ? body.expenseDate : undefined,
  }, await expenseScopeFor(payload));
  if (!data) return jsonResponse({ success: false, error: 'Expense not found', code: 'NOT_FOUND' }, 404);
  return jsonResponse({ success: true, data });
}

// DELETE /api/mobile/expenses/{id} — soft delete (mobile token). Staff: only their own.
export async function DELETE(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const token = request.headers.get('Authorization')?.replace('Bearer ', '');
  const payload = token ? verifyToken(token) : null;
  if (!payload?.organizationId) return jsonResponse({ success: false, error: 'Unauthorized', code: 'UNAUTHORIZED' }, 401);
  const deactivated = await rejectIfDeactivated(payload);
  if (deactivated) return deactivated;
  const { id } = await context.params;
  const ok = await deleteExpense(id, payload.organizationId, await expenseScopeFor(payload));
  return jsonResponse({ success: ok, ...(ok ? {} : { error: 'Expense not found', code: 'NOT_FOUND' }) }, ok ? 200 : 404);
}

export function OPTIONS() {
  return optionsResponse('PATCH,DELETE,OPTIONS');
}

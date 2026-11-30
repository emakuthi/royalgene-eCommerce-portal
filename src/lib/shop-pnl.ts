/**
 * Profit and loss per shop for the analytics "All shops" view, so an owner can
 * see which shop loses money: each shop's sales and gross profit (from the
 * cost snapshot on each sale) less the expenses recorded for that shop.
 * Expenses with no shop (recorded before every expense needed one) are
 * reported separately rather than guessed onto a shop.
 */
export interface ShopPnl {
  shopId: string;
  name: string;
  sales: number;
  grossProfit: number;
  expenses: number;
  netProfit: number;
}

export interface ShopPnlInput {
  shops: Array<{ id: string; name: string }>;
  sales: Array<{ shopId?: string | null; quantity: number; totalAmount: number; baseAmount?: number | null; costPrice?: number | null }>;
  expenses: Array<{ shopId?: string | null; baseAmount: number }>;
}

export function shopPnl({ shops, sales, expenses }: ShopPnlInput): { byShop: ShopPnl[]; unassignedExpenses: number } {
  const rows = new Map<string, ShopPnl>(shops.map((s) => [s.id, { shopId: s.id, name: s.name, sales: 0, grossProfit: 0, expenses: 0, netProfit: 0 }]));
  for (const sale of sales) {
    const row = sale.shopId ? rows.get(sale.shopId) : undefined;
    if (!row) continue;
    const amount = Number(sale.baseAmount ?? sale.totalAmount) || 0;
    row.sales += amount;
    if (sale.costPrice != null) row.grossProfit += amount - Number(sale.costPrice) * (Number(sale.quantity) || 0);
  }
  let unassignedExpenses = 0;
  for (const e of expenses) {
    const row = e.shopId ? rows.get(e.shopId) : undefined;
    if (row) row.expenses += Number(e.baseAmount) || 0;
    else unassignedExpenses += Number(e.baseAmount) || 0;
  }
  const byShop = [...rows.values()].map((r) => ({ ...r, netProfit: r.grossProfit - r.expenses })).sort((a, b) => a.netProfit - b.netProfit);
  return { byShop, unassignedExpenses };
}

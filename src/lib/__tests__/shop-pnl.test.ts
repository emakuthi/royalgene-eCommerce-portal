import { describe, it, expect } from 'vitest';
import { shopPnl } from '../shop-pnl';

describe('shopPnl', () => {
  const shops = [{ id: 'a', name: 'Town' }, { id: 'b', name: 'Mall' }];

  it("takes each shop's own expenses off its own gross profit, losers first", () => {
    const { byShop, unassignedExpenses } = shopPnl({
      shops,
      sales: [
        { shopId: 'a', quantity: 2, totalAmount: 1000, costPrice: 300 },
        { shopId: 'b', quantity: 1, totalAmount: 500, baseAmount: 500, costPrice: 200 },
        { shopId: 'b', quantity: 1, totalAmount: 100, costPrice: null },
      ],
      expenses: [{ shopId: 'a', baseAmount: 100 }, { shopId: 'b', baseAmount: 700 }, { shopId: null, baseAmount: 50 }],
    });
    expect(byShop).toEqual([
      { shopId: 'b', name: 'Mall', sales: 600, grossProfit: 300, expenses: 700, netProfit: -400 },
      { shopId: 'a', name: 'Town', sales: 1000, grossProfit: 400, expenses: 100, netProfit: 300 },
    ]);
    expect(unassignedExpenses).toBe(50);
  });

  it('lists a shop with no activity at zero', () => {
    expect(shopPnl({ shops, sales: [], expenses: [] }).byShop.map((s) => s.netProfit)).toEqual([0, 0]);
  });
});

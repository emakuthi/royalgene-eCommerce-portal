-- Every expense now belongs to a shop, so each shop's net profit is its own
-- sales less its own costs (src/lib/expenses.server.ts resolveExpenseShop).
-- Expenses and recurring templates saved without one ("org-wide") were left
-- out of every single-shop figure and the portal dashboard. Where the answer
-- is certain, give them a shop:
--   1. a workspace with only one shop: that shop;
--   2. otherwise, an expense recorded by staff tied to one shop: their shop.
-- The rest stay without a shop; the Expenses page asks an admin to assign them.

WITH single AS (
  SELECT "organizationId", min(id)::uuid AS "shopId"
    FROM "Shop"
   WHERE "deletedAt" IS NULL
   GROUP BY "organizationId"
  HAVING count(*) = 1
     AND min(id) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
)
UPDATE "Expense" e SET "shopId" = single."shopId", "updatedAt" = now()
  FROM single
 WHERE e."shopId" IS NULL AND e."organizationId" = single."organizationId";

WITH single AS (
  SELECT "organizationId", min(id)::uuid AS "shopId"
    FROM "Shop"
   WHERE "deletedAt" IS NULL
   GROUP BY "organizationId"
  HAVING count(*) = 1
     AND min(id) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
)
UPDATE "RecurringExpense" r SET "shopId" = single."shopId", "updatedAt" = now()
  FROM single
 WHERE r."shopId" IS NULL AND r."organizationId" = single."organizationId";

-- Staff whose position sees every shop (src/lib/shop-access.server.ts) are left out.
UPDATE "Expense" e SET "shopId" = pu."shopId"::uuid, "updatedAt" = now()
  FROM "PortalUser" pu
 WHERE e."shopId" IS NULL
   AND e."recordedBy" IS NOT NULL
   AND pu."userId" = e."recordedBy"
   AND pu."organizationId" = e."organizationId"
   AND pu."shopId" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   AND pu."isActive"
   AND pu.position NOT IN ('admin', 'owner', 'shop_owner', 'manager', 'shop_manager', 'archived')
   AND (SELECT count(*) FROM "PortalUser" p2
         WHERE p2."userId" = pu."userId" AND p2."organizationId" = pu."organizationId" AND p2."isActive") = 1;

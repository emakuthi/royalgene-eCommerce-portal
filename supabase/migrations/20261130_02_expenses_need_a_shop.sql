-- Every expense now belongs to a shop, so each shop's net profit is its own
-- sales less its own costs (src/lib/expenses.server.ts resolveExpenseShop).
-- Expenses and recurring templates saved without one ("org-wide") were left
-- out of every single-shop figure and the portal dashboard. Where the answer
-- is certain, give them a shop:
--   1. a workspace with only one shop: that shop;
--   2. otherwise, an expense recorded by staff tied to one shop: their shop.
-- The rest stay without a shop; the Expenses page asks an admin to assign them.

WITH single AS (
  SELECT "organizationId", min(id::text)::uuid AS "shopId"
    FROM "Shop"
   WHERE "deletedAt" IS NULL
   GROUP BY "organizationId"
  HAVING count(*) = 1
)
UPDATE "Expense" e SET "shopId" = single."shopId", "updatedAt" = now()
  FROM single
 WHERE e."shopId" IS NULL AND e."organizationId" = single."organizationId";

WITH single AS (
  SELECT "organizationId", min(id::text)::uuid AS "shopId"
    FROM "Shop"
   WHERE "deletedAt" IS NULL
   GROUP BY "organizationId"
  HAVING count(*) = 1
)
UPDATE "RecurringExpense" r SET "shopId" = single."shopId", "updatedAt" = now()
  FROM single
 WHERE r."shopId" IS NULL AND r."organizationId" = single."organizationId";

UPDATE "Expense" e SET "shopId" = pu."shopId"::uuid, "updatedAt" = now()
  FROM "PortalUser" pu
 WHERE e."shopId" IS NULL
   AND e."recordedBy" IS NOT NULL
   AND pu."userId"::text = e."recordedBy"::text
   AND pu."organizationId" = e."organizationId"
   AND pu."shopId" IS NOT NULL
   AND coalesce(pu.role, '') NOT IN ('admin', 'super_admin', 'shop_owner', 'owner');

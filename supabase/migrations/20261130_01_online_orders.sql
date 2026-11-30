-- Website orders become sales (src/lib/online-orders.server.ts).
-- The workspace picks the shop that fulfils its website orders; paid orders
-- placed from then on ("onlineOrdersSince") are recorded as sales there, so
-- they take stock off and show in reports and on the phones. Each order keeps
-- when its sales were recorded (null = not yet / reversed), the shop and any
-- problem the admin should know about. Shop ids are text, like "Shop".id.

ALTER TABLE "Organization" ADD COLUMN IF NOT EXISTS "onlineOrdersShopId" text;
ALTER TABLE "Organization" ADD COLUMN IF NOT EXISTS "onlineOrdersSince" timestamptz;

ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "saleRecordedAt" timestamptz;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "saleShopId" text;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "saleNote" text;

CREATE INDEX IF NOT EXISTS "Order_org_created_idx" ON "Order" ("organizationId", "createdAt" DESC);

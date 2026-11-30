-- Website (storefront) orders paid with an M-Pesa prompt.
-- Run manually in the Supabase SQL Editor (VPS). Safe to re-run.
--
-- The storefront asks the portal to send the prompt with the workspace's own
-- Daraja keys (TenantIntegrationConfig); the payment row remembers which order
-- it pays, and a successful payment marks that order paid (then it becomes a
-- sale in the online shop, see online-orders.server.ts).

BEGIN;

ALTER TABLE "MpesaPayment" ADD COLUMN IF NOT EXISTS "orderId" uuid REFERENCES "Order"(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS "MpesaPayment_orderId_idx" ON "MpesaPayment" ("orderId") WHERE "orderId" IS NOT NULL;

COMMIT;

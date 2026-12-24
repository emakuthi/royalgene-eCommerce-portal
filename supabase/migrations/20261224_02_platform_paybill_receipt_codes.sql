-- Paybill payments confirmed by hand. Until Safaricom turns on C2B for the
-- Paybill, nothing reports a payment made from the payer's own M-Pesa menu,
-- so the payer types the M-Pesa code from their SMS and a super admin checks
-- it against the Paybill statement on /platform before the plan is extended.
-- Run manually on the VPS database (Coolify → Supabase → Terminal). Safe to re-run.

ALTER TABLE "PlatformMpesaPayment" ADD COLUMN IF NOT EXISTS "submittedReceipt" text;   -- the code the payer typed, e.g. TLK1ABC234
ALTER TABLE "PlatformMpesaPayment" ADD COLUMN IF NOT EXISTS "submittedAt" timestamptz;
ALTER TABLE "PlatformMpesaPayment" ADD COLUMN IF NOT EXISTS "confirmedBy" text;        -- super admin who confirmed or rejected it

-- One M-Pesa code can pay for one thing only.
CREATE UNIQUE INDEX IF NOT EXISTS "PlatformMpesaPayment_submittedReceipt_key"
  ON "PlatformMpesaPayment" ("submittedReceipt") WHERE "submittedReceipt" IS NOT NULL;

NOTIFY pgrst, 'reload schema';

-- Plan and online store payments made straight to RoyalTrack's Paybill, not
-- only by prompt. The payer gets the Paybill number, an account number and
-- the amount; Safaricom's C2B confirmation (/api/webhooks/paybill/confirm/…)
-- settles the matching PlatformMpesaPayment row.
-- Run manually on the VPS database (Coolify → Supabase → Terminal). Safe to re-run.

-- 'stk' = prompt to the payer's phone; 'paybill' = the payer paid from their own M-Pesa menu.
ALTER TABLE "PlatformMpesaPayment" ADD COLUMN IF NOT EXISTS channel text NOT NULL DEFAULT 'stk';
DO $$ BEGIN
  ALTER TABLE "PlatformMpesaPayment" ADD CONSTRAINT "PlatformMpesaPayment_channel_check" CHECK (channel IN ('stk', 'paybill'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
-- A Paybill payment has no prompt, so no phone until M-Pesa reports who paid.
ALTER TABLE "PlatformMpesaPayment" ALTER COLUMN phone DROP NOT NULL;
-- What M-Pesa actually received, which can differ from what was asked.
ALTER TABLE "PlatformMpesaPayment" ADD COLUMN IF NOT EXISTS "paidAmount" integer;
CREATE UNIQUE INDEX IF NOT EXISTS "PlatformMpesaPayment_accountReference_key" ON "PlatformMpesaPayment" ("accountReference");

-- Every C2B confirmation Safaricom sends for the Paybill, matched or not, so
-- money that matches no payment (a mistyped account no., a second payment)
-- shows on the /platform console instead of only in the logs. TransID is
-- unique, so a repeated confirmation is recorded and applied once.
CREATE TABLE IF NOT EXISTS "PlatformMpesaC2B" (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "transId"         text NOT NULL UNIQUE,                -- the M-Pesa receipt, e.g. TLK1ABC234
  "billRefNumber"   text,                                -- the account no. the payer typed
  amount            integer NOT NULL,
  msisdn            text,                                -- Safaricom masks or hashes it on C2B v2
  "payerName"       text,
  "transTime"       text,                                -- YYYYMMDDHHmmss, Nairobi time
  "paymentId"       uuid REFERENCES "PlatformMpesaPayment"(id) ON DELETE SET NULL,
  note              text,                                -- why it wasn't applied, if it wasn't
  raw               jsonb,
  "createdAt"       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "PlatformMpesaC2B_created_idx" ON "PlatformMpesaC2B" ("createdAt" DESC);

ALTER TABLE "PlatformMpesaC2B" ENABLE ROW LEVEL SECURITY;

NOTIFY pgrst, 'reload schema';

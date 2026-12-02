-- RoyalTrack's own M-Pesa: workspaces pay for their plan or the online store
-- add-on with an STK prompt from Royal Gene's Paybill, instead of Paystack.
-- Run manually on the VPS database (Coolify → Supabase → Terminal). Safe to re-run.
--
-- One row per prompt. The Paybill's Daraja keys are server env vars
-- (PLATFORM_MPESA_*), not tenant data. Safaricom reports the result to
-- /api/webhooks/platform-mpesa/<callbackToken>; the payer's screen polls the
-- row, and a paid row extends the plan or add-on once (appliedAt).

CREATE TABLE IF NOT EXISTS "PlatformMpesaPayment" (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "organizationId"    uuid NOT NULL REFERENCES "Organization"(id) ON DELETE CASCADE,
  "requestedBy"       text,
  purpose             text NOT NULL CHECK (purpose IN ('plan', 'addon')),
  "planId"            text,                                -- purpose = 'plan'
  "billingInterval"   text NOT NULL CHECK ("billingInterval" IN ('monthly', 'annually')),
  phone               text NOT NULL,                       -- 2547XXXXXXXX / 2541XXXXXXXX
  amount              integer NOT NULL CHECK (amount > 0), -- whole KES, as M-Pesa charges it
  "accountReference"  text NOT NULL,                       -- what the payer sees as "account no."
  "callbackToken"     text NOT NULL,
  "checkoutRequestId" text UNIQUE,
  "merchantRequestId" text,
  status              text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'success', 'failed', 'cancelled')),
  "resultCode"        integer,
  "resultDesc"        text,
  "mpesaReceipt"      text,
  "appliedAt"         timestamptz,                         -- when the plan/add-on was extended
  "createdAt"         timestamptz NOT NULL DEFAULT now(),
  "updatedAt"         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "PlatformMpesaPayment_org_created_idx" ON "PlatformMpesaPayment" ("organizationId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "PlatformMpesaPayment_created_idx" ON "PlatformMpesaPayment" ("createdAt" DESC);

-- Reached only through the service role, like every other table here.
ALTER TABLE "PlatformMpesaPayment" ENABLE ROW LEVEL SECURITY;

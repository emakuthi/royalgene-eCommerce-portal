-- Online store add-on price editor (/platform). A new price gets new Paystack
-- plans (an existing Paystack plan's amount is never changed, see
-- billing-plans.server.ts); the old plan codes are kept here so card
-- subscribers on the old price still renew, are recognised and can cancel.
-- Run manually on the VPS database (Coolify → Supabase → Terminal).

ALTER TABLE "PlatformAddon"
  ADD COLUMN IF NOT EXISTS "retiredPaystackPlanCodes" jsonb NOT NULL DEFAULT '[]'::jsonb; -- [{ "code": "PLN_…", "interval": "monthly" | "annually" }]

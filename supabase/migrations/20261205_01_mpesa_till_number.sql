-- M-Pesa Till (Buy Goods) support for workspace prompts. A Buy Goods setup
-- signs the prompt with the store number (businessShortCode, which the
-- passkey belongs to) but pays the till under it; sending a Paybill prompt to
-- a store number fails on the phone with result code 2029. Null = Paybill.
-- Run manually on the VPS database (Coolify → Supabase → Terminal). Safe to re-run.

ALTER TABLE "TenantIntegrationConfig" ADD COLUMN IF NOT EXISTS "tillNumber" text;

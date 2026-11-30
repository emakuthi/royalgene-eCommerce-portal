-- Online store add-on: a workspace's website is sold on its own, monthly or
-- yearly, on top of any plan (Enterprise includes it). Run manually on the VPS
-- database (Coolify → Supabase → Terminal, psql -U postgres).

-- 1. The add-on's price and its Paystack plans (created on the first card checkout).
CREATE TABLE IF NOT EXISTS "PlatformAddon" (
  code                      text PRIMARY KEY,                 -- 'ONLINE_STORE'
  name                      text NOT NULL,
  "monthlyPriceKobo"        integer NOT NULL,                 -- smallest currency unit, like PlatformPlan
  "annualPriceKobo"         integer NOT NULL,
  currency                  text NOT NULL DEFAULT 'KES',
  "trialDays"               integer NOT NULL DEFAULT 14,
  "paystackMonthlyPlanCode" text,
  "paystackAnnualPlanCode"  text,
  "updatedAt"               timestamptz NOT NULL DEFAULT now()
);

INSERT INTO "PlatformAddon" (code, name, "monthlyPriceKobo", "annualPriceKobo", currency, "trialDays")
VALUES ('ONLINE_STORE', 'Online store', 100000, 1000000, 'KES', 14)
ON CONFLICT (code) DO NOTHING;

-- 2. Each workspace's add-on: its free trial and what it has paid for.
CREATE TABLE IF NOT EXISTS "StoreAddon" (
  "organizationId"           uuid PRIMARY KEY REFERENCES "Organization"(id) ON DELETE CASCADE,
  "trialEnd"                 timestamptz,
  "paidThrough"              timestamptz,
  "interval"                 text CHECK ("interval" IN ('monthly', 'annually')),
  -- Set only while a card subscription renews by itself; M-Pesa payers pay each period.
  "paystackPlanCode"         text,
  "paystackSubscriptionCode" text,
  "cancelledAt"              timestamptz,
  "createdAt"                timestamptz NOT NULL DEFAULT now(),
  "updatedAt"                timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE "PlatformAddon" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "StoreAddon" ENABLE ROW LEVEL SECURITY;

-- 3. Every website already live keeps running free: it is marked exempt (the
-- super admin's "Free (exempt)" switch in /platform), so the new rule that
-- switches off unpaid stores never touches it.
INSERT INTO "OrgEntitlementOverride" ("organizationId", code, enabled, "limitValue")
SELECT o.id, 'ONLINE_STORE', true, NULL
  FROM "Organization" o
 WHERE o."storeEnabled" = true
   AND NOT EXISTS (
     SELECT 1 FROM "OrgEntitlementOverride" x WHERE x."organizationId" = o.id AND x.code = 'ONLINE_STORE'
   );

-- 4. Enterprise includes the website.
INSERT INTO "PlanEntitlement" ("planId", code, enabled, "limitValue")
SELECT p.id, 'ONLINE_STORE', true, NULL FROM "PlatformPlan" p WHERE p.tier = 'enterprise'
ON CONFLICT DO NOTHING;

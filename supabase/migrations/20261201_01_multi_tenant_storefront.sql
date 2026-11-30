-- One storefront for every workspace that switches its online store on
-- (royalgene-eCommerce src/lib/tenant.ts). The storefront picks the store from
-- the address: <slug>.store.royalgenegroup.co.ke, or the workspace's own
-- domain. Royal Gene Collection is the first store and keeps its domain.
-- The storefront's own tables were shared by everyone; each row now belongs
-- to one workspace, and shoppers get accounts of their own, per store.

BEGIN;

-- 1. Which workspaces have a store, and at which own domain (lowercase, no "www.").
ALTER TABLE "Organization" ADD COLUMN IF NOT EXISTS "storeEnabled" boolean NOT NULL DEFAULT false;
ALTER TABLE "Organization" ADD COLUMN IF NOT EXISTS "storeDomain" text;
ALTER TABLE "Organization" DROP CONSTRAINT IF EXISTS "Organization_storeDomain_format";
ALTER TABLE "Organization" ADD CONSTRAINT "Organization_storeDomain_format"
  CHECK ("storeDomain" IS NULL OR ("storeDomain" = lower("storeDomain") AND "storeDomain" !~ '^www\.'));
CREATE UNIQUE INDEX IF NOT EXISTS "Organization_storeDomain_key" ON "Organization" ("storeDomain") WHERE "storeDomain" IS NOT NULL;

UPDATE "Organization"
   SET "storeEnabled" = true, "storeDomain" = 'royalgenecollection.co.ke', "updatedAt" = now()
 WHERE slug = 'royalgene-collection' AND "deletedAt" IS NULL;

-- 2. Settings: one set per store. Every existing row is Royal Gene's.
ALTER TABLE "Settings" ADD COLUMN IF NOT EXISTS "organizationId" uuid REFERENCES "Organization"(id) ON DELETE CASCADE;
UPDATE "Settings" SET "organizationId" = (SELECT id FROM "Organization" WHERE slug = 'royalgene-collection')
 WHERE "organizationId" IS NULL;
-- The store profile was keyed "store_profile:<orgId>"; it is now key "store_profile" in its store's row.
-- The old row stays until the multi-store storefront is live (the running one still reads it).
INSERT INTO "Settings" (id, key, value, "organizationId", created_at, updated_at)
SELECT gen_random_uuid()::text, 'store_profile', s.value, substring(s.key FROM 15)::uuid, now(), now()
  FROM "Settings" s
 WHERE s.key LIKE 'store_profile:%'
   AND NOT EXISTS (SELECT 1 FROM "Settings" n WHERE n.key = 'store_profile' AND n."organizationId" = substring(s.key FROM 15)::uuid);
ALTER TABLE "Settings" ALTER COLUMN "organizationId" SET NOT NULL;
ALTER TABLE "Settings" DROP CONSTRAINT IF EXISTS "Settings_key_key";
CREATE UNIQUE INDEX IF NOT EXISTS "Settings_organizationId_key_key" ON "Settings" ("organizationId", key);

-- 3. Categories and the home page's feature tiles: per store. Existing rows are Royal Gene's.
ALTER TABLE "Category" ADD COLUMN IF NOT EXISTS "organizationId" uuid REFERENCES "Organization"(id) ON DELETE CASCADE;
UPDATE "Category" SET "organizationId" = (SELECT id FROM "Organization" WHERE slug = 'royalgene-collection')
 WHERE "organizationId" IS NULL;
ALTER TABLE "Category" ALTER COLUMN "organizationId" SET NOT NULL;
ALTER TABLE "Category" DROP CONSTRAINT IF EXISTS "Category_name_key";
CREATE UNIQUE INDEX IF NOT EXISTS "Category_organizationId_name_key" ON "Category" ("organizationId", name);

ALTER TABLE "Feature" ADD COLUMN IF NOT EXISTS "organizationId" uuid REFERENCES "Organization"(id) ON DELETE CASCADE;
UPDATE "Feature" SET "organizationId" = (SELECT id FROM "Organization" WHERE slug = 'royalgene-collection')
 WHERE "organizationId" IS NULL;
ALTER TABLE "Feature" ALTER COLUMN "organizationId" SET NOT NULL;
CREATE INDEX IF NOT EXISTS "Feature_organizationId_idx" ON "Feature" ("organizationId");

-- 4. Shopper accounts, separate from staff (User, where an email is unique across
-- all of RoyalTrack): the same email can shop at any number of stores.
-- No shopper accounts existed in User, so there is nothing to move.
CREATE TABLE IF NOT EXISTS "StoreCustomer" (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "organizationId" uuid NOT NULL REFERENCES "Organization"(id) ON DELETE CASCADE,
  email text NOT NULL,
  password text NOT NULL,
  name text NOT NULL,
  phone text,
  address text,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "StoreCustomer_organizationId_email_key" ON "StoreCustomer" ("organizationId", lower(email));
-- Only the storefront's server (service role) reads it.
ALTER TABLE "StoreCustomer" ENABLE ROW LEVEL SECURITY;

COMMIT;

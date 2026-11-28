-- Archiving and the automatic unarchive on restock changed "archivedAt" without
-- touching "updatedAt", and mobile sync only sends products whose "updatedAt"
-- moved, so phones never learned a product was archived (or back).
-- The portal route now stamps "updatedAt" itself; this makes the restock
-- trigger do the same, and re-sends every product archived so far.

CREATE OR REPLACE FUNCTION unarchive_product_on_restock() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  item RECORD;
BEGIN
  IF NEW.quantity > 0 AND NEW."deletedAt" IS NULL THEN
    SELECT id, "organizationId", NULLIF(btrim(sku), '') AS sku
      INTO item FROM "Product" WHERE id = NEW."productId";
    IF FOUND THEN
      UPDATE "Product" SET "archivedAt" = NULL, "archivedBy" = NULL, "updatedAt" = now()
       WHERE "archivedAt" IS NOT NULL
         AND (id = item.id
              OR (item.sku IS NOT NULL
                  AND "organizationId" = item."organizationId"
                  AND lower(btrim(sku)) = lower(item.sku)
                  AND "deletedAt" IS NULL));
    END IF;
  END IF;
  RETURN NEW;
END $$;

UPDATE "Product" SET "updatedAt" = now() WHERE "archivedAt" IS NOT NULL AND "deletedAt" IS NULL;

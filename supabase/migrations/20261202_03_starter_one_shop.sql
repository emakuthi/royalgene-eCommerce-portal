-- Starter plan: back to 1 shop (undoes 20261021_01). Signup's automatic first
-- shop used to be stuck with the workspace's name, so Starter got 2 shops to
-- leave room for the owner's real one. Owners now rename that first shop
-- (app "keep or rename your first shop" prompt, and shop rename in the app),
-- so the first shop is the one shop. Workspaces that already have 2 keep
-- them; they just can't add another.
UPDATE "PlanEntitlement" e
SET "limitValue" = 1, "updatedAt" = now()
FROM "PlatformPlan" p
WHERE p.id = e."planId" AND p.tier = 'starter' AND e.code = 'BRANCHES' AND e."limitValue" = 2;

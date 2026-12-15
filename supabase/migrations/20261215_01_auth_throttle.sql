-- Brute-force protection for sign-in and sign-up (src/lib/auth-throttle.server.ts).
-- One row per throttled key, e.g. 'login:email:owner@shop.co.ke' or
-- 'login:ip:41.90.1.2'. auth_throttle_fail() counts a failure inside a rolling
-- window and, once the limit is reached, sets lockedUntil and starts over.
-- Only the server (service role) touches it.
-- Run manually on the VPS database (Coolify → Supabase → Terminal). Safe to re-run.

CREATE TABLE IF NOT EXISTS "AuthThrottle" (
  "key" text PRIMARY KEY,
  "failures" integer NOT NULL DEFAULT 0,
  "windowStart" timestamptz NOT NULL DEFAULT now(),
  "lockedUntil" timestamptz,
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE "AuthThrottle" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "AuthThrottle" FROM anon, authenticated;

-- Returns the new lockedUntil when this failure reaches p_max, otherwise NULL.
CREATE OR REPLACE FUNCTION auth_throttle_fail(p_key text, p_max integer, p_window_seconds integer, p_lock_seconds integer)
RETURNS timestamptz
LANGUAGE plpgsql
AS $$
DECLARE
  v_failures integer;
  v_locked timestamptz;
BEGIN
  INSERT INTO "AuthThrottle" AS t ("key", "failures", "windowStart", "updatedAt")
  VALUES (p_key, 1, now(), now())
  ON CONFLICT ("key") DO UPDATE SET
    "failures" = CASE WHEN t."windowStart" < now() - make_interval(secs => p_window_seconds) THEN 1 ELSE t."failures" + 1 END,
    "windowStart" = CASE WHEN t."windowStart" < now() - make_interval(secs => p_window_seconds) THEN now() ELSE t."windowStart" END,
    "updatedAt" = now()
  RETURNING "failures" INTO v_failures;

  IF v_failures >= p_max THEN
    UPDATE "AuthThrottle"
       SET "lockedUntil" = now() + make_interval(secs => p_lock_seconds), "failures" = 0, "windowStart" = now()
     WHERE "key" = p_key
     RETURNING "lockedUntil" INTO v_locked;
  END IF;

  -- Old rows are only history; trim them now and then.
  IF random() < 0.01 THEN
    DELETE FROM "AuthThrottle" WHERE "updatedAt" < now() - interval '2 days' AND ("lockedUntil" IS NULL OR "lockedUntil" < now());
  END IF;

  RETURN v_locked;
END
$$;

REVOKE EXECUTE ON FUNCTION auth_throttle_fail(text, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION auth_throttle_fail(text, integer, integer, integer) TO service_role;

NOTIFY pgrst, 'reload schema';

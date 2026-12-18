-- Inactivity reminders: owners who stop using RoyalTrack get a push
-- notification (email when the phone can't be reached) after 3, 7, 14 and 30
-- days, then nothing more until they come back. See
-- src/lib/inactivity-reminders.server.ts.
--
-- Device gains the phone's Firebase push token and whether notifications are
-- allowed on it, both sent by POST /api/mobile/presence each time the app is
-- opened (which also refreshes lastActiveAt — until now only set at sign-in).
--
-- User gains the reminder progress (which of the four was sent last, and
-- when) and an opt-out set from the email's unsubscribe page.
--
-- Idempotent.

ALTER TABLE "Device" ADD COLUMN IF NOT EXISTS "pushToken" text;
ALTER TABLE "Device" ADD COLUMN IF NOT EXISTS "notificationsEnabled" boolean;

CREATE INDEX IF NOT EXISTS device_push_token_idx
  ON "Device" ("pushToken") WHERE "pushToken" IS NOT NULL;

ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "reminderStage" integer NOT NULL DEFAULT 0;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "reminderSentAt" timestamptz;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "remindersOptOut" boolean NOT NULL DEFAULT false;

-- Verify (run manually after applying):
--   SELECT column_name FROM information_schema.columns
--    WHERE table_name IN ('Device', 'User')
--      AND column_name IN ('pushToken', 'notificationsEnabled', 'reminderStage', 'reminderSentAt', 'remindersOptOut');
--   -> 5 rows

/**
 * When an owner who has stopped using RoyalTrack gets a reminder, and what it
 * says. Pure, so the schedule can be tested without a database; the sending
 * lives in inactivity-reminders.server.ts.
 */

/** Days of inactivity at which reminders 1–4 go out. Nothing after the last. */
export const REMINDER_DAYS = [3, 7, 14, 30] as const;

/**
 * Owners gone longer than this when reminders start get none: an account
 * abandoned months ago is more likely to mark the email as spam than come back.
 */
export const MAX_INACTIVE_DAYS = 60;

const DAY_MS = 86_400_000;

/** The latest of several ISO timestamps, as epoch ms (0 when none parse). */
export function latestTime(...dates: (string | null | undefined)[]): number {
  let latest = 0;
  for (const d of dates) {
    const t = d ? Date.parse(d) : NaN;
    if (!Number.isNaN(t) && t > latest) latest = t;
  }
  return latest;
}

/**
 * Which reminder (1–4) is due now, or null. Coming back after a reminder
 * (any activity later than it) starts the schedule over; otherwise each
 * reminder goes out once, and someone first seen far into the schedule gets
 * only the one that matches, not every earlier one at once.
 */
export function dueReminderStage(opts: {
  lastActiveAt: number;
  stage: number;
  sentAt: string | null;
  now: number;
}): number | null {
  if (!opts.lastActiveAt) return null;
  const sentAt = opts.sentAt ? Date.parse(opts.sentAt) : NaN;
  const stage = !Number.isNaN(sentAt) && opts.lastActiveAt > sentAt ? 0 : opts.stage;
  const days = Math.floor((opts.now - opts.lastActiveAt) / DAY_MS);
  if (days > MAX_INACTIVE_DAYS && stage === 0) return null;
  const target = REMINDER_DAYS.filter((d) => days >= d).length;
  return target > stage ? target : null;
}

export interface ReminderCopy {
  title: string;
  body: string;
}

/**
 * The message for reminder `stage`. `setUp` is false for a workspace with no
 * products yet, which gets help getting started instead of "come back".
 */
export function reminderCopy(stage: number, setUp: boolean): ReminderCopy {
  const lapsed: ReminderCopy[] = [
    { title: 'Your shop on RoyalTrack', body: "Record today's sales so your stock and reports stay up to date." },
    { title: 'Catch up on your week', body: "Add this week's sales and expenses in RoyalTrack. It only takes a few minutes." },
    { title: 'Your records are waiting', body: "It's been two weeks. Record your sales and see what's selling." },
    { title: 'Pick up where you left off', body: 'Your products and records are still saved in RoyalTrack whenever you need them.' },
  ];
  const starting: ReminderCopy[] = [
    { title: 'Set up your shop', body: 'Add your first products to RoyalTrack and start recording sales.' },
    { title: 'Your workspace is ready', body: 'Add a few products and record your first sale. It takes a minute.' },
    { title: 'Still setting up?', body: 'Add your products and RoyalTrack keeps track of your stock as you sell.' },
    { title: 'Your RoyalTrack workspace is still here', body: "Add your products whenever you're ready. We're happy to help you set up." },
  ];
  const list = setUp ? lapsed : starting;
  return list[Math.min(Math.max(stage, 1), list.length) - 1];
}

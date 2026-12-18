import { describe, expect, it } from 'vitest';
import { dueReminderStage, latestTime, reminderCopy } from '../inactivity-reminders';

const NOW = Date.parse('2026-12-18T07:00:00Z');
const daysAgo = (d: number) => NOW - d * 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

describe('dueReminderStage', () => {
  it('sends nothing in the first 3 days', () => {
    expect(dueReminderStage({ lastActiveAt: daysAgo(2), stage: 0, sentAt: null, now: NOW })).toBeNull();
  });

  it('sends reminders 1-4 at 3, 7, 14 and 30 days, each once', () => {
    expect(dueReminderStage({ lastActiveAt: daysAgo(3), stage: 0, sentAt: null, now: NOW })).toBe(1);
    expect(dueReminderStage({ lastActiveAt: daysAgo(5), stage: 1, sentAt: iso(daysAgo(2)), now: NOW })).toBeNull();
    expect(dueReminderStage({ lastActiveAt: daysAgo(7), stage: 1, sentAt: iso(daysAgo(4)), now: NOW })).toBe(2);
    expect(dueReminderStage({ lastActiveAt: daysAgo(14), stage: 2, sentAt: iso(daysAgo(7)), now: NOW })).toBe(3);
    expect(dueReminderStage({ lastActiveAt: daysAgo(30), stage: 3, sentAt: iso(daysAgo(16)), now: NOW })).toBe(4);
  });

  it('stops after the fourth', () => {
    expect(dueReminderStage({ lastActiveAt: daysAgo(55), stage: 4, sentAt: iso(daysAgo(25)), now: NOW })).toBeNull();
  });

  it('starts over once the owner comes back after a reminder', () => {
    const sentAt = iso(daysAgo(10));
    expect(dueReminderStage({ lastActiveAt: daysAgo(2), stage: 2, sentAt, now: NOW })).toBeNull();
    expect(dueReminderStage({ lastActiveAt: daysAgo(3), stage: 2, sentAt, now: NOW })).toBe(1);
  });

  it('skips straight to the matching reminder instead of sending every earlier one', () => {
    expect(dueReminderStage({ lastActiveAt: daysAgo(20), stage: 0, sentAt: null, now: NOW })).toBe(3);
  });

  it('leaves alone owners already gone over 60 days', () => {
    expect(dueReminderStage({ lastActiveAt: daysAgo(61), stage: 0, sentAt: null, now: NOW })).toBeNull();
    expect(dueReminderStage({ lastActiveAt: 0, stage: 0, sentAt: null, now: NOW })).toBeNull();
  });
});

describe('latestTime', () => {
  it('picks the newest valid date and ignores missing ones', () => {
    expect(latestTime(null, iso(daysAgo(5)), undefined, 'nonsense', iso(daysAgo(1)))).toBe(daysAgo(1));
    expect(latestTime()).toBe(0);
  });
});

describe('reminderCopy', () => {
  it('helps a workspace with no products get started, and asks others to come back', () => {
    expect(reminderCopy(1, false).title).toBe('Set up your shop');
    expect(reminderCopy(1, true).title).toBe('Your shop on RoyalTrack');
    expect(reminderCopy(4, true).title).toBe('Pick up where you left off');
  });
});

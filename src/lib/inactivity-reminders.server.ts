import 'server-only';
import jwt from 'jsonwebtoken';
import { supabaseAdmin } from './supabase-client';
import logger from './logger';
import { jwtSecret } from './auth.server';
import { getOrgUrlFor } from './urls';
import { sendPush } from './push.server';
import { sendInactivityReminderEmail } from './email/inactivity-reminder-email';
import { dueReminderStage, latestTime, reminderCopy, REMINDER_DAYS } from './inactivity-reminders';

const UNSUBSCRIBE_PURPOSE = 'reminders-unsubscribe';

/** A link token that lets the email's "Stop these reminders" page find the owner, and nothing else. */
export function reminderUnsubscribeToken(userId: string): string {
  return jwt.sign({ sub: userId, purpose: UNSUBSCRIBE_PURPOSE }, jwtSecret());
}

/** The owner a "Stop these reminders" token was issued to, or null if it isn't one. */
export function userIdFromUnsubscribeToken(token: string): string | null {
  try {
    const payload = jwt.verify(token, jwtSecret()) as { sub?: string; purpose?: string };
    return payload.purpose === UNSUBSCRIBE_PURPOSE && typeof payload.sub === 'string' ? payload.sub : null;
  } catch {
    return null;
  }
}

export async function optOutOfReminders(userId: string): Promise<boolean> {
  const { error } = await supabaseAdmin.from('User').update({ remindersOptOut: true }).eq('id', userId);
  if (error) logger.error('[reminders] opt-out failed', { userId, error: error.message });
  return !error;
}

interface OrgRow { id: string; name: string; slug: string; customDomain: string | null; customDomainStatus: 'pending' | 'verified' | 'misconfigured' | null }
interface OwnerRow {
  id: string; email: string | null; name: string | null; organizationId: string; createdAt: string;
  reminderStage: number | null; reminderSentAt: string | null;
}
interface DeviceRow { id: string; userId: string; lastActiveAt: string | null; pushToken: string | null; notificationsEnabled: boolean | null; revokedAt: string | null }

const CHUNK = 200;
const chunks = <T>(list: T[]) => Array.from({ length: Math.ceil(list.length / CHUNK) }, (_, i) => list.slice(i * CHUNK, (i + 1) * CHUNK));

/**
 * Sends each inactive owner the reminder that's due (see dueReminderStage):
 * a push to every phone they've allowed notifications on, or an email when
 * none of them can take it. "Active" means opening the app, signing in on
 * the web, or anyone in the business recording a sale. Run once a day; a
 * reminder is only recorded once it went out, so a retry resends failures.
 */
export async function sendDueInactivityReminders(now = new Date()): Promise<{ push: number; email: number; failed: number; checked: number }> {
  const result = { push: 0, email: 0, failed: 0, checked: 0 };
  const nowMs = now.getTime();

  const { data: orgData, error: orgError } = await supabaseAdmin
    .from('Organization')
    .select('id, name, slug, customDomain, customDomainStatus')
    .is('deletedAt', null)
    .eq('status', 'active');
  if (orgError) throw new Error(orgError.message);
  const orgs = new Map((orgData as OrgRow[]).map((o) => [o.id, o]));
  if (!orgs.size) return result;

  const owners: OwnerRow[] = [];
  for (const ids of chunks([...orgs.keys()])) {
    const { data, error } = await supabaseAdmin
      .from('User')
      .select('id, email, name, organizationId, createdAt, reminderStage, reminderSentAt')
      .eq('role', 'admin')
      .eq('remindersOptOut', false)
      .in('organizationId', ids);
    if (error) throw new Error(`${error.message} (migration 20261218_01 run?)`);
    owners.push(...(data as OwnerRow[]));
  }

  const devices = new Map<string, DeviceRow[]>();
  const lastLogins = new Map<string, number>();
  for (const ids of chunks(owners.map((o) => o.id))) {
    const [dev, portal] = await Promise.all([
      supabaseAdmin.from('Device').select('id, userId, lastActiveAt, pushToken, notificationsEnabled, revokedAt').in('userId', ids),
      supabaseAdmin.from('PortalUser').select('userId, lastLogin').in('userId', ids).not('lastLogin', 'is', null),
    ]);
    if (dev.error) throw new Error(dev.error.message);
    for (const d of (dev.data ?? []) as DeviceRow[]) devices.set(d.userId, [...(devices.get(d.userId) ?? []), d]);
    for (const p of (portal.data ?? []) as { userId: string; lastLogin: string }[]) {
      lastLogins.set(p.userId, Math.max(lastLogins.get(p.userId) ?? 0, latestTime(p.lastLogin)));
    }
  }

  const orgActivity = new Map<string, { lastSaleAt: number; hasProducts: boolean }>();
  async function activityOf(orgId: string) {
    if (!orgActivity.has(orgId)) {
      const [sale, products] = await Promise.all([
        supabaseAdmin.from('SalesEntry').select('createdAt').eq('organizationId', orgId).is('deletedAt', null)
          .order('createdAt', { ascending: false }).limit(1).maybeSingle(),
        supabaseAdmin.from('Product').select('id', { count: 'exact', head: true }).eq('organizationId', orgId),
      ]);
      orgActivity.set(orgId, {
        lastSaleAt: latestTime((sale.data as { createdAt?: string } | null)?.createdAt),
        hasProducts: (products.count ?? 0) > 0,
      });
    }
    return orgActivity.get(orgId)!;
  }

  for (const owner of owners) {
    result.checked++;
    const ownDevices = devices.get(owner.id) ?? [];
    const ownLastActive = Math.max(
      latestTime(owner.createdAt, ...ownDevices.map((d) => d.lastActiveAt)),
      lastLogins.get(owner.id) ?? 0,
    );
    const stageInput = { stage: owner.reminderStage ?? 0, sentAt: owner.reminderSentAt, now: nowMs };
    // Cheap check first; only look up the business's sales when the owner alone looks inactive.
    if (!dueReminderStage({ ...stageInput, lastActiveAt: ownLastActive })) continue;
    const activity = await activityOf(owner.organizationId);
    const stage = dueReminderStage({ ...stageInput, lastActiveAt: Math.max(ownLastActive, activity.lastSaleAt) });
    if (!stage) continue;

    const org = orgs.get(owner.organizationId)!;
    const copy = reminderCopy(stage, activity.hasProducts);
    let delivered: 'push' | 'email' | null = null;

    for (const device of ownDevices) {
      if (!device.pushToken || device.revokedAt || device.notificationsEnabled === false) continue;
      const sent = await sendPush(device.pushToken, { ...copy, data: { type: 'inactivity_reminder', stage: String(stage) } });
      if (sent === 'sent') delivered = 'push';
      if (sent === 'invalid-token') await supabaseAdmin.from('Device').update({ pushToken: null }).eq('id', device.id);
    }

    if (!delivered && owner.email) {
      const sent = await sendInactivityReminderEmail({
        to: owner.email,
        name: owner.name,
        businessName: org.name,
        copy,
        portalUrl: getOrgUrlFor(org, '/'),
        unsubscribeUrl: getOrgUrlFor(org, `/api/reminders/unsubscribe?t=${encodeURIComponent(reminderUnsubscribeToken(owner.id))}`),
      });
      if (sent.ok) delivered = 'email';
      else logger.warn('[reminders] email failed', { userId: owner.id, error: sent.error });
    }

    if (!delivered) { result.failed++; continue; }
    result[delivered]++;
    const { error } = await supabaseAdmin.from('User')
      .update({ reminderStage: stage, reminderSentAt: now.toISOString() })
      .eq('id', owner.id);
    if (error) logger.error('[reminders] recording the sent reminder failed', { userId: owner.id, error: error.message });
  }

  logger.info('[reminders] run finished', { ...result, schedule: REMINDER_DAYS.join('/') });
  return result;
}

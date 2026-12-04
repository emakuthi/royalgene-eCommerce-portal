import { NextRequest } from 'next/server';
import { jsonResponse } from '@/lib/apiResponse';
import { isPaystackConfigured } from '@/lib/paystack.server';
import { reconcilePaystackRenewals } from '@/lib/billing/paystack-renewals.server';
import { sendRenewalReminders } from '@/lib/billing/renewal-reminders.server';
import { sendTrialReminders } from '@/lib/billing/trial-reminders.server';
import { runStoreAddonJobs } from '@/lib/billing/store-addon-jobs.server';
import { checkServerDisk } from '@/lib/server-disk.server';
import logger from '@/lib/logger';

/**
 * GET /api/cron/paystack-renewals — invoked by a Coolify scheduled task (scripts/run-cron.mjs)
 * once a day. Records any Paystack renewal charge the webhook missed, so a
 * paid workspace never turns read-only by mistake, then emails workspaces
 * paying by M-Pesa whose plan runs out soon, and admins whose free trial is
 * ending or has just ended, and runs the online store add-on's daily jobs.
 * Also warns super admins by email when the VPS disk is nearly full.
 * Guarded by CRON_SECRET, like the other crons.
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const authHeader = request.headers.get('authorization');
  if (!secret || authHeader !== `Bearer ${secret}`) {
    return jsonResponse({ success: false, error: 'Unauthorized' }, 401);
  }
  try {
    // Renewals first, so a workspace that already paid isn't reminded to.
    const result = isPaystackConfigured() ? await reconcilePaystackRenewals() : null;
    const reminders = await sendRenewalReminders();
    const trials = await sendTrialReminders();
    // The online store add-on: missed card renewals, reminders, and switching off unpaid websites.
    const store = await runStoreAddonJobs();
    // Not billing, but this is the job that runs every day; a failure here doesn't fail the run.
    const disk = await checkServerDisk().catch(() => null);
    logger.info('Cron Paystack renewal check', {
      ...(result ?? { skipped: 'Paystack not configured' }),
      remindersDue: reminders.due,
      remindersSent: reminders.sent,
      trialRemindersDue: trials.due,
      trialRemindersSent: trials.sent,
      store,
      disk,
    });
    return jsonResponse({ success: (result?.failed ?? 0) === 0 && store.failed === 0, data: { ...(result ?? {}), reminders, trials, store } });
  } catch (err) {
    logger.error('Cron Paystack renewal check failed', { error: err instanceof Error ? err.message : String(err) });
    return jsonResponse({ success: false, error: 'Renewal check failed' }, 500);
  }
}

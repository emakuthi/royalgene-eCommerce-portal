import { NextRequest } from 'next/server';
import { jsonResponse } from '@/lib/apiResponse';
import { sendDueInactivityReminders } from '@/lib/inactivity-reminders.server';
import logger from '@/lib/logger';

/**
 * GET /api/cron/inactivity-reminders — reminds owners who've stopped using
 * RoyalTrack (push, or email as a fallback) after 3, 7, 14 and 30 days.
 * Schedule it once a day in the morning (e.g. 10:00 Kenya time = 07:00 UTC).
 * Guarded by CRON_SECRET (Authorization: Bearer $CRON_SECRET).
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const authHeader = request.headers.get('authorization');
  if (!secret || authHeader !== `Bearer ${secret}`) {
    return jsonResponse({ success: false, error: 'Unauthorized' }, 401);
  }
  try {
    const result = await sendDueInactivityReminders();
    logger.info('Cron inactivity reminders', { ...result });
    return jsonResponse({ success: true, data: result });
  } catch (error) {
    logger.error('Cron inactivity reminders failed', { error: error instanceof Error ? error.message : String(error) });
    return jsonResponse({ success: false, error: 'Inactivity reminders failed' }, 500);
  }
}

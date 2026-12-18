/**
 * POST /api/mobile/presence
 * The app calls this when it's opened: refreshes the device's lastActiveAt
 * (otherwise only set at sign-in, though phones stay signed in for weeks)
 * and records its push token and whether notifications are allowed, for the
 * inactivity reminders (see src/lib/inactivity-reminders.server.ts).
 *
 * Body: { pushToken?: string | null, notificationsEnabled?: boolean }
 */
import { NextRequest } from 'next/server';
import { jsonResponse, optionsResponse } from '@/lib/apiResponse';
import { verifyMobileAuth } from '@/lib/mobile-shop-auth';
import { supabaseAdmin } from '@/lib/supabase-client';
import logger from '@/lib/logger';

export async function POST(request: NextRequest) {
  try {
    const auth = await verifyMobileAuth(request);
    if (auth instanceof Response) return auth;
    const { userId, deviceId, organizationId } = auth.payload;
    // Tokens from before device identity have no device to attach this to.
    if (!deviceId || !organizationId) return jsonResponse({ success: true, data: { recorded: false } }, 200);

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const pushToken = typeof body.pushToken === 'string' && body.pushToken.trim() ? body.pushToken.trim() : null;
    const row: Record<string, unknown> = { organizationId, userId, deviceId, lastActiveAt: new Date().toISOString() };
    if ('pushToken' in body) row.pushToken = pushToken;
    if (typeof body.notificationsEnabled === 'boolean') row.notificationsEnabled = body.notificationsEnabled;

    if (pushToken) {
      // A phone that switched accounts keeps its token: only the account now on it gets the notifications.
      await supabaseAdmin.from('Device').update({ pushToken: null })
        .eq('pushToken', pushToken)
        .or(`userId.neq.${userId},deviceId.neq.${deviceId}`);
    }
    const { error } = await supabaseAdmin.from('Device').upsert([row], { onConflict: 'userId,deviceId' });
    if (error) throw new Error(error.message);

    return jsonResponse({ success: true, data: { recorded: true } }, 200);
  } catch (error) {
    logger.error('Mobile presence POST error', { error: error instanceof Error ? error.message : String(error) });
    return jsonResponse({ success: false, error: 'Internal server error', code: 'INTERNAL_ERROR' }, 500);
  }
}

export async function OPTIONS() {
  return optionsResponse('POST,OPTIONS');
}

import { NextRequest } from 'next/server';
import { jsonResponse, optionsResponse } from '@/lib/apiResponse';
import { buildMobileAuthResponse } from '@/lib/mobile-auth-response.server';
import { checkCode, readChallenge } from '@/lib/two-factor.server';
import { trackActivity, extractClientIp, detectDeviceType } from '@/lib/activity-tracker';

/**
 * POST /api/mobile/auth/2fa  { challenge, code }
 * Second step of an app sign-in (password, Google, Facebook or Apple) that
 * answered TWO_FACTOR_REQUIRED. Same response as POST /api/mobile/auth/login.
 */
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({})) as { challenge?: unknown; code?: unknown };
  const challenge = readChallenge(body.challenge, 'mobile');
  if (!challenge) {
    return jsonResponse({ success: false, error: 'That sign-in has expired. Sign in again.', code: 'CHALLENGE_EXPIRED' }, 401);
  }

  const bad = await checkCode(challenge.userId, body.code);
  if (bad) return bad;

  const result = await buildMobileAuthResponse(challenge.userId, challenge.device, { twoFactorPassed: true });
  if (!result.ok) return jsonResponse({ success: false, error: result.error, code: 'FORBIDDEN' }, 403);

  void trackActivity({
    userId: result.data.user.id, userEmail: result.data.user.email, userRole: result.data.user.role,
    organizationId: result.data.user.organizationId,
    action: 'auth.login', category: 'auth', source: 'mobile',
    endpoint: '/api/mobile/auth/2fa', httpMethod: 'POST',
    ipAddress: extractClientIp(request), userAgent: request.headers.get('user-agent'),
    deviceType: detectDeviceType(request.headers.get('user-agent'), 'mobile'),
    status: 'success',
    details: { method: '2fa', ...(challenge.device ? { deviceName: challenge.device.deviceName, platform: challenge.device.platform } : {}) },
  });

  return jsonResponse({ success: true, data: result.data });
}

export async function OPTIONS() {
  return optionsResponse('POST,OPTIONS');
}

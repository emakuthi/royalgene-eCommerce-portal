import { NextRequest } from 'next/server';
import { jsonResponse, optionsResponse } from '@/lib/apiResponse';
import { buildPortalAuthResponse } from '@/lib/portal-auth-response.server';
import { checkCode, readChallenge } from '@/lib/two-factor.server';
import { trackActivity, extractClientIp, detectDeviceType } from '@/lib/activity-tracker';

/**
 * POST /api/portal/auth/2fa  { challenge, code }
 * Second step of a sign-in that answered TWO_FACTOR_REQUIRED: the
 * authenticator-app code swaps the challenge for the normal sign-in response.
 */
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({})) as { challenge?: unknown; code?: unknown };
  const challenge = readChallenge(body.challenge, 'portal');
  if (!challenge) {
    return jsonResponse({ success: false, error: 'That sign-in has expired. Sign in again.', code: 'CHALLENGE_EXPIRED' }, 401);
  }

  const bad = await checkCode(challenge.userId, body.code);
  if (bad) return bad;

  const result = await buildPortalAuthResponse(challenge.userId, { twoFactorPassed: true });
  if (!result.ok) return jsonResponse({ success: false, error: result.error }, result.status);

  void trackActivity({
    userId: result.data.user.id, userEmail: result.data.user.email, userRole: result.data.user.role,
    organizationId: result.data.user.organizationId,
    action: 'auth.login', category: 'auth', source: 'portal',
    endpoint: '/api/portal/auth/2fa', httpMethod: 'POST',
    ipAddress: extractClientIp(request), userAgent: request.headers.get('user-agent'),
    deviceType: detectDeviceType(request.headers.get('user-agent'), 'portal'),
    status: 'success', details: { method: 'password+2fa' },
  });

  return jsonResponse({ success: true, data: result.data });
}

export async function OPTIONS() {
  return optionsResponse('POST,OPTIONS');
}

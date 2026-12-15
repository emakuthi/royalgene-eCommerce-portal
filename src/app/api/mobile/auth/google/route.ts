import { NextRequest } from 'next/server';
import { jsonResponse, optionsResponse } from '@/lib/apiResponse';
import { verifyGoogleIdToken } from '@/lib/google-auth.server';
import { findOrProvisionUserForSocialIdentity } from '@/lib/social-auth-provision.server';
import { buildMobileAuthResponse } from '@/lib/mobile-auth-response.server';
import { deviceInfoFromBody } from '@/lib/device-registry.server';
import { trackActivity, extractClientIp, detectDeviceType } from '@/lib/activity-tracker';
import { twoFactorRequiredResponse } from '@/lib/two-factor.server';
import logger from '@/lib/logger';

/**
 * POST /api/mobile/auth/google
 * Body: { idToken: string } — a Google-issued ID token obtained client-side
 * (GoogleSignInHelper.getSignInIntent(), NOT anything Supabase-related).
 *
 * Verifies the token directly against Google, then either signs the caller
 * in (an existing User with that email) or auto-provisions a brand-new
 * tenant for them — same response shape as POST /api/mobile/auth/login,
 * so the client's existing session-handling code works unchanged.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const idToken = typeof body?.idToken === 'string' ? body.idToken : undefined;
    if (!idToken) {
      return jsonResponse({ success: false, error: 'idToken is required', code: 'VALIDATION_ERROR' }, 400);
    }

    const identity = await verifyGoogleIdToken(idToken);
    if (!identity) {
      return jsonResponse(
        { success: false, error: 'Google sign-in is not available right now, or the token could not be verified', code: 'GOOGLE_SIGNIN_FAILED' },
        401,
      );
    }
    if (!identity.emailVerified) {
      return jsonResponse({ success: false, error: 'Your Google account email is not verified', code: 'EMAIL_NOT_VERIFIED' }, 401);
    }

    let userId: string;
    let isNewUser: boolean;
    try {
      const provisioned = await findOrProvisionUserForSocialIdentity(
        { email: identity.email, name: identity.name, provider: 'google' },
      );
      userId = provisioned.userId;
      isNewUser = provisioned.isNewUser;
    } catch (err) {
      logger.error('Google sign-in: provisioning failed', { error: err instanceof Error ? err.message : String(err) });
      return jsonResponse({ success: false, error: 'Failed to set up your account', code: 'INTERNAL_ERROR' }, 500);
    }

    const device = deviceInfoFromBody(body);
    const result = await buildMobileAuthResponse(userId, device);
    if (!result.ok) {
      if (result.challenge) return twoFactorRequiredResponse(result.challenge);
      return jsonResponse({ success: false, error: result.error, code: 'FORBIDDEN' }, 403);
    }

    void trackActivity({
      userId,
      userEmail: identity.email,
      userRole: result.data.user.role,
      organizationId: result.data.organization?.id ?? null,
      action: isNewUser ? 'auth.signup' : 'auth.login',
      category: 'auth',
      source: 'mobile',
      endpoint: '/api/mobile/auth/google',
      httpMethod: 'POST',
      ipAddress: extractClientIp(request),
      userAgent: request.headers.get('user-agent'),
      deviceType: detectDeviceType(request.headers.get('user-agent'), 'mobile'),
      status: 'success',
      details: { provider: 'google', isNewUser, ...(device ? { deviceName: device.deviceName, platform: device.platform } : {}) },
    });

    return jsonResponse(
      // isNewUser: the app follows a fresh Google sign-up with a "name your
      // business" step, since the workspace name was made up from the Google profile.
      { success: true, data: { ...result.data, isNewUser }, message: isNewUser ? 'Workspace created' : 'Login successful' },
      isNewUser ? 201 : 200,
    );
  } catch (error) {
    logger.error('Google sign-in error', { error: error instanceof Error ? error.message : String(error) });
    return jsonResponse({ success: false, error: 'Internal server error', code: 'INTERNAL_ERROR' }, 500);
  }
}

export function OPTIONS() {
  return optionsResponse('POST,OPTIONS');
}

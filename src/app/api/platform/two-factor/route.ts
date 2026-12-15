import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/authorize';
import { jsonResponse, optionsResponse } from '@/lib/apiResponse';
import { supabaseAdmin } from '@/lib/supabase-client';
import { checkCode, hasTwoFactor, newSetup } from '@/lib/two-factor.server';
import { trackActivity, extractClientIp } from '@/lib/activity-tracker';

async function loadUser(userId: string) {
  const { data } = await supabaseAdmin
    .from('User')
    .select('id, email, role, twoFactorEnabled, twoFactorSecret')
    .eq('id', userId)
    .maybeSingle();
  return data as { id: string; email: string; role: string; twoFactorEnabled: boolean | null; twoFactorSecret: string | null } | null;
}

// GET /api/platform/two-factor — is the signed-in super_admin's 2FA on?
export async function GET(request: NextRequest) {
  const auth = requireRole(request, ['super_admin']);
  if (auth instanceof NextResponse) return auth;
  const user = await loadUser(auth.userId);
  if (!user) return jsonResponse({ success: false, error: 'User not found' }, 404);
  return jsonResponse({ success: true, data: { enabled: hasTwoFactor(user) } });
}

/**
 * POST /api/platform/two-factor
 *   { action: 'setup' }                         → QR code + secret to add to the app (not saved yet)
 *   { action: 'enable', pendingSecret, code }   → saves it once a code from the app matches
 *   { action: 'disable', code }                 → turns it off; needs a current code
 */
export async function POST(request: NextRequest) {
  const auth = requireRole(request, ['super_admin']);
  if (auth instanceof NextResponse) return auth;
  if (auth.role !== 'super_admin') return jsonResponse({ success: false, error: 'Platform admins only' }, 403);

  const user = await loadUser(auth.userId);
  if (!user) return jsonResponse({ success: false, error: 'User not found' }, 404);

  const body = await request.json().catch(() => ({})) as { action?: string; pendingSecret?: string; code?: string };
  const enabled = hasTwoFactor(user);
  const audit = (action: string) => void trackActivity({
    userId: user.id, userEmail: user.email, userRole: user.role,
    action, category: 'auth', source: 'portal', endpoint: '/api/platform/two-factor', httpMethod: 'POST',
    ipAddress: extractClientIp(request), userAgent: request.headers.get('user-agent'), status: 'success',
  });

  if (body.action === 'setup') {
    if (enabled) return jsonResponse({ success: false, error: 'Two-step sign-in is already on. Turn it off first to move it to another phone.' }, 409);
    return jsonResponse({ success: true, data: await newSetup(user.email) });
  }

  if (body.action === 'enable') {
    if (enabled) return jsonResponse({ success: false, error: 'Two-step sign-in is already on.' }, 409);
    if (typeof body.pendingSecret !== 'string' || !body.pendingSecret) {
      return jsonResponse({ success: false, error: 'Start the setup again.' }, 400);
    }
    const bad = await checkCode(user.id, body.code, body.pendingSecret);
    if (bad) return bad;
    const { error } = await supabaseAdmin
      .from('User')
      .update({ twoFactorEnabled: true, twoFactorSecret: body.pendingSecret, updatedAt: new Date().toISOString() })
      .eq('id', user.id);
    if (error) return jsonResponse({ success: false, error: 'Could not save. Try again.' }, 500);
    audit('auth.2fa_enabled');
    return jsonResponse({ success: true, data: { enabled: true } });
  }

  if (body.action === 'disable') {
    if (!enabled) return jsonResponse({ success: true, data: { enabled: false } });
    const bad = await checkCode(user.id, body.code);
    if (bad) return bad;
    const { error } = await supabaseAdmin
      .from('User')
      .update({ twoFactorEnabled: false, twoFactorSecret: null, updatedAt: new Date().toISOString() })
      .eq('id', user.id);
    if (error) return jsonResponse({ success: false, error: 'Could not save. Try again.' }, 500);
    audit('auth.2fa_disabled');
    return jsonResponse({ success: true, data: { enabled: false } });
  }

  return jsonResponse({ success: false, error: 'Unknown action' }, 400);
}

export async function OPTIONS() {
  return optionsResponse('GET,POST,OPTIONS');
}

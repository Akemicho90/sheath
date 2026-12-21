import type { User } from '@supabase/supabase-js';
import { config } from '../config';
import { getSupabaseAdmin, getSupabasePublic } from '../lib/supabase';

export async function isAuthorizedAdmin(user: User | null): Promise<boolean> {
  if (!user) return false;
  if (user.app_metadata?.role === 'admin') return true;
  if (user.email && config.supabase.adminEmails.includes(user.email.toLowerCase())) {
    return true;
  }

  const { data } = await getSupabaseAdmin()
    .from('admin_users')
    .select('user_id')
    .eq('user_id', user.id)
    .maybeSingle();

  return Boolean(data);
}

export async function authenticateAdminWithSupabase(email: string, password: string) {
  const supabasePublic = getSupabasePublic();
  const { data, error } = await supabasePublic.auth.signInWithPassword({
    email: email.trim(),
    password,
  });

  if (error || !data.session || !data.user) {
    throw new Error(error?.message || 'Invalid email or password');
  }

  const allowed = await isAuthorizedAdmin(data.user);
  if (!allowed) {
    throw new Error(
      'This Supabase account does not have Sheath admin role. Add user to public.admin_users or SUPABASE_ADMIN_EMAILS.'
    );
  }

  return {
    token: data.session.access_token,
    refreshToken: data.session.refresh_token,
    expiresInSeconds: data.session.expires_in ?? 3600,
    user: {
      id: data.user.id,
      email: data.user.email ?? '',
    },
  };
}

export async function refreshAdminSupabaseSession(refreshToken: string) {
  const cleanRefresh = refreshToken.trim();
  if (!cleanRefresh) {
    throw new Error('Refresh token is required');
  }

  const { data, error } = await getSupabasePublic().auth.refreshSession({
    refresh_token: cleanRefresh,
  });

  if (error || !data.session || !data.user) {
    throw new Error(error?.message || 'Admin session expired. Please sign in again.');
  }

  const allowed = await isAuthorizedAdmin(data.user);
  if (!allowed) {
    throw new Error('This Supabase account does not have Sheath admin role.');
  }

  return {
    token: data.session.access_token,
    refreshToken: data.session.refresh_token,
    expiresInSeconds: data.session.expires_in ?? 3600,
    user: {
      id: data.user.id,
      email: data.user.email ?? '',
    },
  };
}

export async function verifyAdminAccessToken(token: string): Promise<User | null> {
  if (!token) return null;
  const supabaseAdmin = getSupabaseAdmin();
  const { data, error } = await supabaseAdmin.auth.getUser(token);
  if (error || !data.user) return null;

  const allowed = await isAuthorizedAdmin(data.user);
  return allowed ? data.user : null;
}

export async function resolveOptionalSupabaseUser(authHeader: string | undefined): Promise<User | null> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;

  try {
    const { data, error } = await getSupabaseAdmin().auth.getUser(token);
    if (error || !data.user) return null;
    return data.user;
  } catch {
    return null;
  }
}

export async function requestAdminPasswordReset(email: string) {
  const cleanEmail = email.trim();
  if (!cleanEmail) {
    throw new Error('Admin email is required');
  }
  const { error } = await getSupabasePublic().auth.resetPasswordForEmail(cleanEmail, {
    redirectTo: `${config.basePublicUrl}/`,
  });
  if (error) {
    throw new Error(error.message);
  }
}

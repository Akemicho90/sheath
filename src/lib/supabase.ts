import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { config } from '../config';

let adminClient: SupabaseClient | null = null;
let publicClient: SupabaseClient | null = null;

export function isSupabaseConfigured(): boolean {
  return Boolean(config.supabase.url && config.supabase.serviceRoleKey);
}

export function getSupabaseAdmin(): SupabaseClient {
  if (!config.supabase.url || !config.supabase.serviceRoleKey) {
    throw new Error(
      'Supabase is not configured. Set SUPABASE_URL, SUPABASE_ANON_KEY, and SUPABASE_SERVICE_ROLE_KEY in backend/.env.'
    );
  }
  if (!adminClient) {
    adminClient = createClient(config.supabase.url, config.supabase.serviceRoleKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });
  }
  return adminClient;
}

export function getSupabasePublic(): SupabaseClient {
  const key = config.supabase.anonKey || config.supabase.serviceRoleKey;
  if (!config.supabase.url || !key) {
    throw new Error(
      'Supabase Auth is not configured. Set SUPABASE_URL and SUPABASE_ANON_KEY in backend/.env.'
    );
  }
  if (!publicClient) {
    publicClient = createClient(config.supabase.url, key, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });
  }
  return publicClient;
}

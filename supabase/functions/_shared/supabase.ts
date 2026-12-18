// supabase/functions/_shared/supabase.ts
import { createClient, type SupabaseClient, type User } from 'npm:@supabase/supabase-js@2'

/** New `sb_secret_` key if available, otherwise the legacy service_role key. */
export function secretKey(): string {
  const raw = Deno.env.get('SUPABASE_SECRET_KEYS')
  if (raw) {
    try {
      const keys = JSON.parse(raw) as Record<string, string>
      const key = keys.default ?? Object.values(keys)[0]
      if (key) return key
    } catch {
      /* fall through */
    }
  }
  const legacy = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!legacy) throw new Error('No Supabase secret key in environment')
  return legacy
}

/** Server client that bypasses RLS. Never return its data unchecked to a user. */
export function adminClient(): SupabaseClient {
  return createClient(Deno.env.get('SUPABASE_URL')!, secretKey(), {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

/** Reads the caller's access token and returns the user, or null. */
export async function getUser(req: Request, admin: SupabaseClient): Promise<User | null> {
  const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '')
  if (!token) return null
  const { data, error } = await admin.auth.getUser(token)
  if (error || !data.user) return null
  // 2-step sign-in: Google sign-in, or password + Google Authenticator code (aal2). A password alone is refused.
  // (The token was just checked by Supabase Auth above, so reading its claims here is safe.)
  try {
    const claims = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
    const amr = (Array.isArray(claims.amr) ? claims.amr : []).map((a: { method?: string } | string) => (typeof a === 'string' ? a : String(a?.method ?? '')))
    // Logins created before 2-step was added keep signing in with their password alone
    const old = new Date(data.user.created_at) < new Date('2026-12-19T18:30:00Z')
    if (!old && claims.aal !== 'aal2' && !amr.some((m: string) => m === 'oauth' || m.startsWith('sso'))) return null
  } catch {
    return null
  }
  return data.user
}

/** True if the user belongs to the business (or is Local Octo platform staff). */
export async function isMember(admin: SupabaseClient, userId: string, businessId: string): Promise<boolean> {
  const [{ data: member }, { data: profile }] = await Promise.all([
    admin.from('business_members').select('user_id').eq('business_id', businessId).eq('user_id', userId).maybeSingle(),
    admin.from('profiles').select('is_platform_admin').eq('id', userId).maybeSingle(),
  ])
  return !!member || !!profile?.is_platform_admin
}

/** True for agency accounts (and platform staff): they submit templates and add businesses. */
export async function isAgency(admin: SupabaseClient, userId: string): Promise<boolean> {
  const { data } = await admin.from('profiles').select('account_type, is_platform_admin').eq('id', userId).maybeSingle()
  return data?.account_type === 'agency' || !!data?.is_platform_admin
}

/** Can onboard businesses (Setup): agency logins, and client logins given "All businesses" (Settings → Users). */
export async function canOnboard(admin: SupabaseClient, userId: string): Promise<boolean> {
  if (await isAgency(admin, userId)) return true
  const { data } = await admin.from('user_permissions').select('all_businesses').eq('user_id', userId).maybeSingle()
  return data?.all_businesses === true
}

export function functionsUrl(): string {
  return `${Deno.env.get('SUPABASE_URL')}/functions/v1`
}

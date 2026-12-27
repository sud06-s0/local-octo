// src/store/AuthProvider.tsx
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { Session } from '@supabase/supabase-js'
import { isLive, supabase } from '../lib/supabase'
import { withDefaults, type Access, type ScreenId } from '../lib/screens'

interface AuthState {
  ready: boolean
  signedIn: boolean
  session: Session | null
  user: { id: string; name: string; email: string }
  recovering: boolean // user opened a password-reset link
  /**
   * Password logins need a Google Authenticator code (2-step). Set while signed in with a password but not past the
   * code yet: 'enroll' = first time (scan the QR), 'verify' = enter the code. Google sign-ins skip it.
   * Until it's done, session is null and signedIn false, so nothing loads.
   */
  mfaStep: 'enroll' | 'verify' | null
  /** Re-check after the code is set up / entered */
  refreshMfa: () => Promise<void>
  /** Agency accounts add businesses and submit WhatsApp templates; clients only use what they're given. */
  isAgency: boolean
  /** The one login that has the Master dashboard (ops_owner) */
  isOwner: boolean
  /** Works on the steps of every client (Business page): the owner, and employees = "All businesses" logins */
  canWork: boolean
  /** Can onboard businesses (Setup): the agency, and client logins given "All businesses" (Settings → Users) */
  canOnboard: boolean
  /** true once the account type (agency / client) has loaded */
  roleReady: boolean
  /** Edit / view / hide for each screen (agencies: always edit). */
  access: (screen: ScreenId) => Access
  clearRecovering: () => void
  signOut: () => Promise<void>
}

/** Password logins created from this time on need a Google Authenticator code; older ones don't (also in SQL + functions) */
export const MFA_FROM = '2026-12-19T18:30:00Z'

const DEMO_USER = { id: 'demo', name: 'Adarsh Kumar', email: 'adarsh.k@localocto.com' }
const AuthContext = createContext<AuthState | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [rawSession, setSession] = useState<Session | null>(null)
  // 2-step: 'ok' once signed in with Google, or with password + authenticator code
  const [mfa, setMfa] = useState<'checking' | 'ok' | 'enroll' | 'verify'>('ok')
  const checkMfa = async (s: Session | null) => {
    if (!supabase || !s) return setMfa('ok')
    // Logins created up to the end of 19 Dec 2026 (India time) sign in with their password as before
    if (new Date(s.user.created_at) < new Date(MFA_FROM)) return setMfa('ok')
    const { data: lvl } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel()
    const methods = (lvl?.currentAuthenticationMethods ?? []).map((m) => (typeof m === 'string' ? m : String(m.method)))
    if (lvl?.currentLevel === 'aal2' || methods.some((m) => m === 'oauth' || m.startsWith('sso'))) return setMfa('ok')
    const { data: f } = await supabase.auth.mfa.listFactors()
    setMfa((f?.totp ?? []).some((x) => x.status === 'verified') ? 'verify' : 'enroll')
  }
  const token = rawSession?.access_token
  useEffect(() => {
    if (!isLive) return
    setMfa(rawSession ? 'checking' : 'ok')
    void checkMfa(rawSession).catch(() => setMfa('enroll'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])
  const session = mfa === 'ok' ? rawSession : null
  const [ready, setReady] = useState(!isLive)
  const [recovering, setRecovering] = useState(false)
  const [isAgency, setIsAgency] = useState(!isLive) // demo = agency
  // Which user the loaded role belongs to, so a page refresh never acts on a stale "not agency" before it loads
  const [roleFor, setRoleFor] = useState<string | null>(null)
  const [perms, setPerms] = useState<Record<ScreenId, Access>>(withDefaults(null))
  const [allBusinesses, setAllBusinesses] = useState(false)
  const [isOwner, setIsOwner] = useState(false)

  // Account type from the profile (agency / client)
  const userId = session?.user?.id
  useEffect(() => {
    if (!supabase || !userId) {
      if (isLive) setIsAgency(false)
      setIsOwner(false)
      setRoleFor(null)
      return
    }
    Promise.all([
      supabase.from('profiles').select('account_type, is_platform_admin').eq('id', userId).maybeSingle(),
      supabase.from('user_permissions').select('permissions, all_businesses').eq('user_id', userId).maybeSingle(),
      supabase.rpc('is_ops_owner'),
    ]).then(([{ data }, { data: p }, { data: owner }]) => {
      setIsOwner(owner === true)
      setIsAgency(data?.account_type === 'agency' || !!data?.is_platform_admin)
      setPerms(withDefaults(p?.permissions as Record<string, string> | null))
      setAllBusinesses(p?.all_businesses === true)
      setRoleFor(userId)
    })
  }, [userId])

  useEffect(() => {
    if (!supabase) return
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setReady(true)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      setSession(s)
      if (event === 'PASSWORD_RECOVERY') setRecovering(true)
    })
    return () => sub.subscription.unsubscribe()
  }, [])

  const roleReady = !isLive || (!!userId && roleFor === userId)
  const value = useMemo<AuthState>(() => {
    const u = session?.user
    return {
      ready: ready && mfa !== 'checking',
      signedIn: !isLive || !!session,
      mfaStep: rawSession && (mfa === 'enroll' || mfa === 'verify') ? mfa : null,
      refreshMfa: () => checkMfa(rawSession),
      session,
      user: u
        ? { id: u.id, name: (u.user_metadata?.full_name as string | undefined) || u.email?.split('@')[0] || 'User', email: u.email ?? '' }
        : DEMO_USER,
      recovering,
      isAgency,
      isOwner,
      canWork: isOwner || allBusinesses,
      canOnboard: isAgency || allBusinesses,
      roleReady,
      access: (screen) => (isAgency ? 'edit' : perms[screen]),
      clearRecovering: () => setRecovering(false),
      signOut: async () => {
        await supabase?.auth.signOut({ scope: 'local' }) // this device only, other PCs stay signed in
      },
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, session, rawSession, mfa, recovering, isAgency, isOwner, allBusinesses, roleReady, perms])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider')
  return ctx
}

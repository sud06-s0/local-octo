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
  /** Agency accounts add businesses and submit WhatsApp templates; clients only use what they're given. */
  isAgency: boolean
  /** Can onboard businesses (Setup): the agency, and client logins given "All businesses" (Settings → Users) */
  canOnboard: boolean
  /** true once the account type (agency / client) has loaded */
  roleReady: boolean
  /** Edit / view / hide for each screen (agencies: always edit). */
  access: (screen: ScreenId) => Access
  clearRecovering: () => void
  signOut: () => Promise<void>
}

const DEMO_USER = { id: 'demo', name: 'Adarsh Kumar', email: 'adarsh.k@localocto.com' }
const AuthContext = createContext<AuthState | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [ready, setReady] = useState(!isLive)
  const [recovering, setRecovering] = useState(false)
  const [isAgency, setIsAgency] = useState(!isLive) // demo = agency
  // Which user the loaded role belongs to, so a page refresh never acts on a stale "not agency" before it loads
  const [roleFor, setRoleFor] = useState<string | null>(null)
  const [perms, setPerms] = useState<Record<ScreenId, Access>>(withDefaults(null))
  const [allBusinesses, setAllBusinesses] = useState(false)

  // Account type from the profile (agency / client)
  const userId = session?.user?.id
  useEffect(() => {
    if (!supabase || !userId) {
      if (isLive) setIsAgency(false)
      setRoleFor(null)
      return
    }
    Promise.all([
      supabase.from('profiles').select('account_type, is_platform_admin').eq('id', userId).maybeSingle(),
      supabase.from('user_permissions').select('permissions, all_businesses').eq('user_id', userId).maybeSingle(),
    ]).then(([{ data }, { data: p }]) => {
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
      ready,
      signedIn: !isLive || !!session,
      session,
      user: u
        ? { id: u.id, name: (u.user_metadata?.full_name as string | undefined) || u.email?.split('@')[0] || 'User', email: u.email ?? '' }
        : DEMO_USER,
      recovering,
      isAgency,
      canOnboard: isAgency || allBusinesses,
      roleReady,
      access: (screen) => (isAgency ? 'edit' : perms[screen]),
      clearRecovering: () => setRecovering(false),
      signOut: async () => {
        await supabase?.auth.signOut({ scope: 'local' }) // this device only, other PCs stay signed in
      },
    }
  }, [ready, session, recovering, isAgency, allBusinesses, roleReady, perms])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider')
  return ctx
}

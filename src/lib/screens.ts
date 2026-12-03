// src/lib/screens.ts
// Screens a client login can be given (Settings → Users). Agencies always have edit access to everything.

export type Access = 'edit' | 'view' | 'hide'
export type ScreenId = 'dashboard' | 'business' | 'contacts' | 'messaging' | 'automation' | 'reviews' | 'reports' | 'competition' | 'audit' | 'integrations'

export const SCREENS: { id: ScreenId; label: string }[] = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'business', label: 'Business' },
  { id: 'contacts', label: 'Contacts' },
  { id: 'messaging', label: 'Messaging' },
  { id: 'automation', label: 'Automation' },
  { id: 'reviews', label: 'Reviews' },
  { id: 'reports', label: 'Reports' },
  { id: 'competition', label: 'Competition' },
  { id: 'audit', label: 'Audit' },
  { id: 'integrations', label: 'Integrations' },
]

/** What a client login gets when no permissions were set (same as before permissions existed). */
export const CLIENT_DEFAULTS: Record<ScreenId, Access> = {
  dashboard: 'edit',
  business: 'hide',
  contacts: 'edit',
  messaging: 'edit',
  automation: 'hide',
  reviews: 'edit',
  reports: 'hide',
  competition: 'hide',
  audit: 'hide',
  integrations: 'edit',
}

export function withDefaults(p: Partial<Record<string, string>> | null | undefined): Record<ScreenId, Access> {
  const out = { ...CLIENT_DEFAULTS }
  if (p) for (const s of SCREENS) if (p[s.id] === 'edit' || p[s.id] === 'view' || p[s.id] === 'hide') out[s.id] = p[s.id] as Access
  return out
}

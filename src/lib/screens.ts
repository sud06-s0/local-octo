// src/lib/screens.ts
// Screens a client login can be given (Settings → Users). Agencies always have edit access to everything.

export type Access = 'edit' | 'view' | 'hide'
export type ScreenId = 'dashboard' | 'business' | 'contacts' | 'messaging' | 'automation' | 'reviews' | 'reports' | 'competition' | 'audit' | 'integrations' | 'photos' | 'health'

export const SCREENS: { id: ScreenId; label: string; page?: false }[] = [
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
  // Not a page: Optimize / select / Delete / Sync from Google on the photo upload link page
  { id: 'photos', label: 'Optimize photos', page: false },
  { id: 'health', label: 'Automation health' },
]

/** Permissions as the sidebar menu shows them (Settings → Users). One menu item can cover several screens:
 *  Reviews = its Dashboard, Reviews, Contacts and Messaging; Settings = the Integrations tab (Users, Rules and Logic are
 *  agency only). Setting an item sets all of its screens. */
export const MENU_PERMS: { label: string; ids: ScreenId[]; note?: string }[] = [
  { label: 'Dashboard', ids: ['dashboard'] },
  { label: 'Business', ids: ['business'], note: 'Their own business page' },
  { label: 'Automation', ids: ['automation'] },
  { label: 'Reviews', ids: ['reviews', 'contacts', 'messaging'], note: 'Dashboard, Reviews, Contacts, Messaging' },
  { label: 'Reports', ids: ['reports'] },
  { label: 'Competition', ids: ['competition'] },
  { label: 'Audit', ids: ['audit'] },
  { label: 'Automation health', ids: ['health'], note: 'Jobs running, businesses vs the plan, planned vs done — for the businesses ticked here' },
  { label: 'Settings', ids: ['integrations'], note: 'Integrations tab only' },
  { label: 'Optimize photos', ids: ['photos'], note: 'Photo upload link. Edit: also optimize, push to Google, select, delete, sync from Google. View: upload only, sees no photos. Hide: upload and see the photos.' },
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
  photos: 'hide',
  health: 'hide',
}

export function withDefaults(p: Partial<Record<string, string>> | null | undefined): Record<ScreenId, Access> {
  const out = { ...CLIENT_DEFAULTS }
  if (p) for (const s of SCREENS) if (p[s.id] === 'edit' || p[s.id] === 'view' || p[s.id] === 'hide') out[s.id] = p[s.id] as Access
  return out
}

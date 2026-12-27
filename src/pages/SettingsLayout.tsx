// src/pages/SettingsLayout.tsx
// Settings (sidebar): tabs for Users, Business (delete a business), Link (review link name, fixed once set), Audit (light audit link and everyone it was run for), Integrations, Rules and Logic (/settings/<tab>).
// Users, Business, Rules and Logic are
// agency only; Integrations follows the login's screen permission. Old /integrations, /rules, /logic links redirect here.
import { NavLink, Outlet } from 'react-router'
import { useAuth } from '../store/AuthProvider'
import { cn } from '../lib/utils'
import type { ScreenId } from '../lib/screens'

export const SETTINGS_TABS: { to: string; label: string; agencyOnly?: boolean; screen?: ScreenId }[] = [
  { to: '/settings/users', label: 'Users', agencyOnly: true },
  { to: '/settings/business', label: 'Business', agencyOnly: true },
  { to: '/settings/link', label: 'Link', agencyOnly: true },
  { to: '/settings/audit', label: 'Audit', agencyOnly: true },
  { to: '/settings/integrations', label: 'Integrations', screen: 'integrations' },
  { to: '/settings/rules', label: 'Rules', agencyOnly: true },
  { to: '/settings/logic', label: 'Logic', agencyOnly: true },
]

/** The tabs this login can open. */
export function useSettingsTabs() {
  const { isAgency, access } = useAuth()
  return SETTINGS_TABS.filter((t) => (!t.agencyOnly || isAgency) && (!t.screen || access(t.screen) !== 'hide'))
}

export default function SettingsLayout() {
  const tabs = useSettingsTabs()
  return (
    <div className="w-full">
      <h1 className="text-[26px] font-semibold tracking-tight text-ink">Settings</h1>
      <nav className="mt-4 mb-6 flex gap-1 overflow-x-auto border-b border-line" aria-label="Settings">
        {tabs.map((t) => (
          <NavLink
            key={t.to}
            to={t.to}
            className={({ isActive }) =>
              cn(
                '-mb-px whitespace-nowrap border-b-2 px-4 py-2.5 text-[15px] transition-colors',
                isActive ? 'border-brand-700 font-semibold text-brand-800' : 'border-transparent text-ink/70 hover:text-ink',
              )
            }
          >
            {t.label}
          </NavLink>
        ))}
      </nav>
      <Outlet />
    </div>
  )
}

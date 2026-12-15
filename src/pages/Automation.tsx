// src/pages/Automation.tsx
// Automation hub (agency only while in testing): settings list on the left, the chosen automation on the right.
// Upload Images (/automation/images), Automate Posting (/automation/posting), Automate Videos (/automation/videos), Website & AI SEO (/automation/website), Account Manager (/automation/account-manager), Calendar (/automation/calendar).

import { NavLink, Outlet } from 'react-router'
import { ChevronRight } from 'lucide-react'
import { cn } from '../lib/utils'

const ITEMS = [
  ['images', 'Upload Images'],
  ['image-seo', 'Image SEO & Geotags'],
  ['posting', 'Automate Posting'],
  ['social', 'Social Posts'],
  ['videos', 'Automate Videos'],
  ['website', 'Website & AI SEO'],
  ['account-manager', 'Account Manager'],
  ['calendar', 'Calendar'],
] as const

export default function Automation() {
  return (
    <div className="w-full">
      <h1 className="mb-6 text-[26px] font-medium tracking-tight text-ink">Automation</h1>
      <div className="grid items-start gap-6 lg:grid-cols-[240px_minmax(0,1fr)]">
        <nav className="overflow-hidden rounded-xl border border-black/[0.04] bg-white shadow-[0_1px_3px_rgba(16,24,40,0.05)] lg:sticky lg:top-[106px]" aria-label="Automation settings">
          <p className="bg-[#ececf1] px-5 py-4 text-[17px] font-semibold text-ink">Automation Settings</p>
          {ITEMS.map(([to, label]) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                cn('flex items-center justify-between border-t border-line px-5 py-4 text-[15px] transition-colors', isActive ? 'bg-brand-700 font-medium text-white' : 'text-[#33333f] hover:bg-canvas')
              }
            >
              {label}
              <ChevronRight className="size-4 opacity-60" />
            </NavLink>
          ))}
        </nav>
        <div className="min-w-0">
          <Outlet />
        </div>
      </div>
    </div>
  )
}

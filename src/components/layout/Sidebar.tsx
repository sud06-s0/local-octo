// src/components/layout/Sidebar.tsx
// Left navigation: wordmark, main menu and "Get help". Business picker and account menu live in the TopBar.
// locked: the open business hasn't finished onboarding, so only Dashboard shows.

import { NavLink, useLocation } from 'react-router'
import { MessageSquareText } from 'lucide-react'
import { navItems } from './navItems'
import { Wordmark } from './Wordmark'
import { useAuth } from '../../store/AuthProvider'
import { cn } from '../../lib/utils'
import { useStore } from '../../store/AppStore'

export function Sidebar({ onNavigate, onHelp, locked }: { onNavigate?: () => void; onHelp: () => void; locked?: boolean }) {
  const { pathname } = useLocation()
  // A business's own pages count as "Businesses" for the agency
  const inBusiness = /^\/(business(\/|$)|setup)/.test(pathname)
  const { isAgency, isOwner, access } = useAuth()
  const { businesses } = useStore()
  const multi = businesses.length > 1

  return (
    <div className="flex h-full flex-col bg-white">
      <div className="flex h-16 items-center border-b border-line px-6 lg:h-[82px]">
        <Wordmark className="text-[32px] lg:text-[38px]" />
      </div>

      <nav className="flex-1 space-y-1 overflow-y-auto px-2 py-4" aria-label="Main">
        {navItems
          .filter((n) => !locked || n.to === '/dashboard' || n.ownerOnly)
          .filter((n) => (!n.ownerOnly || isOwner) && (!n.agencyOnly || isAgency) && (!n.clientOnly || !isAgency) && (!n.multiBusiness || isAgency || multi) && (!n.singleBusiness || !multi) && (!n.screen || access(n.screen) !== 'hide' || (!!n.alsoAgency && isAgency)))
          // A group shows when any of its pages is visible, and opens the first visible one
          .flatMap((n) => {
            if (!n.group) return [n]
            const seen = n.group.filter((g) => access(g.screen) !== 'hide')
            return seen.length ? [{ ...n, to: seen[0].to, inGroup: seen.some((g) => pathname === g.to || pathname.startsWith(`${g.to}/`)) }] : []
          })
          .map(({ to, label, icon: Icon, badge, ...rest }) => {
            const inGroup = 'inGroup' in rest && !!rest.inGroup
            return (
            <NavLink
              key={label}
              to={to}
              onClick={onNavigate}
              className={({ isActive: a }) => {
                const isActive = a || inGroup || (to === '/businesses' && inBusiness)
                return cn(
                  'flex items-center gap-3.5 rounded-lg px-4 py-2.5 text-[15px] transition-colors',
                  isActive ? 'bg-brand-100 font-medium text-brand-700' : 'text-[#33333f] hover:bg-canvas hover:text-ink',
                )
              }}
            >
              {({ isActive: a }) => (
                <>
                  <Icon className={cn('size-5 shrink-0', a || inGroup || (to === '/businesses' && inBusiness) ? 'text-brand-700' : 'text-[#55556a]')} strokeWidth={2} />
                  <span className="flex-1">{label}</span>
                  {badge && <span className="rounded-md bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-800 ring-1 ring-brand-100">{badge}</span>}
                </>
              )}
            </NavLink>
            )
          })}
      </nav>

      <div className="p-5">
        <button
          onClick={onHelp}
          className="flex h-12 w-full items-center justify-center gap-2 rounded-lg border border-brand-600 text-[16px] font-medium text-brand-700 transition hover:bg-brand-50"
        >
          <MessageSquareText className="size-5" /> Get help
        </button>
      </div>
    </div>
  )
}

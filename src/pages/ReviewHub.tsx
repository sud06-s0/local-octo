// src/pages/ReviewHub.tsx
// Reviews hub (sidebar → Reviews): a menu on the left like Automation — Dashboard (performance + Review History), Reviews, Contacts,
// Messaging — with the chosen
// page on the right. The pages keep their own addresses (/reviews, /contacts, /messaging), so existing links still
// work; items the login can't see (Settings → Users permissions) are left out.
import { NavLink, Outlet } from 'react-router'
import { useAuth } from '../store/AuthProvider'
import { cn } from '../lib/utils'
import type { ScreenId } from '../lib/screens'

export const REVIEW_HUB: [string, string, ScreenId][] = [
  ['/review-dashboard', 'Dashboard', 'reviews'],
  ['/reviews', 'Reviews', 'reviews'],
  ['/contacts', 'Contacts', 'contacts'],
  ['/messaging', 'Messaging', 'messaging'],
]

export default function ReviewHub() {
  const { access } = useAuth()
  const items = REVIEW_HUB.filter(([, , screen]) => access(screen) !== 'hide')
  return (
    <div className="w-full">
      <div className="grid items-start gap-6 lg:grid-cols-[270px_minmax(0,1fr)]">
        <nav className="overflow-hidden rounded-xl border border-black/[0.04] bg-white shadow-[0_1px_3px_rgba(16,24,40,0.05)] lg:sticky lg:top-[106px]" aria-label="Reviews">
          <p className="bg-[#ececf1] px-5 py-4 text-[17px] font-semibold text-ink">Reviews</p>
          {items.map(([to, label]) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                cn('flex min-h-[58px] items-center border-t border-line px-5 py-3 text-[15px] transition-colors', isActive ? 'bg-[#a855f7] font-medium text-white' : 'text-[#5b5b6e] hover:bg-canvas')
              }
            >
              {label}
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

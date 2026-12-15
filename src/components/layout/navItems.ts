// src/components/layout/navItems.ts
import {
  Building2,
  Store,
  ChartLine,
  ChartColumn,
  ClipboardCheck,
  Zap,
  ScrollText,
  Workflow,
  LayoutDashboard,
  Plug,
  Star,
  Settings,
  type LucideIcon,
} from 'lucide-react'
import type { ScreenId } from '../../lib/screens'

export interface NavItem {
  to: string
  label: string
  icon: LucideIcon
  badge?: string
  agencyOnly?: boolean
  /** Hidden for agency logins (they open it from another page instead) */
  clientOnly?: boolean
  /** Shown when the login's permission for this screen isn't 'hide' */
  screen?: ScreenId
  /** A group (Reviews → Reviews, Contacts, Messaging): shown when any of these is visible, active on any of them */
  group?: { to: string; screen: ScreenId }[]
}

export const navItems: NavItem[] = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, screen: 'dashboard' },
  { to: '/businesses', label: 'Businesses', icon: Store, agencyOnly: true },
  // Agency opens a business from Businesses → View details; client logins (one business) keep this item
  { to: '/business', label: 'Business', icon: Building2, screen: 'business', clientOnly: true },
  { to: '/automation', label: 'Automation', icon: Zap, screen: 'automation' },
  // Agency only: how content is made and posted (editable), and how the map / audit / keywords decide things
  { to: '/rules', label: 'Rules', icon: ScrollText, agencyOnly: true },
  { to: '/logic', label: 'Logic', icon: Workflow, agencyOnly: true },
  // Reviews, Contacts and Messaging: one item, with their own menu on the page (pages/ReviewHub.tsx)
  {
    to: '/review-dashboard',
    label: 'Reviews',
    icon: Star,
    group: [
      { to: '/review-dashboard', screen: 'reviews' },
      { to: '/reviews', screen: 'reviews' },
      { to: '/contacts', screen: 'contacts' },
      { to: '/messaging', screen: 'messaging' },
    ],
  },
  { to: '/reports', label: 'Reports', icon: ChartLine, screen: 'reports' },
  { to: '/competition', label: 'Competition', icon: ChartColumn, screen: 'competition' },
  { to: '/audit', label: 'Audit', icon: ClipboardCheck, screen: 'audit' },
  { to: '/integrations', label: 'Integrations', icon: Plug, screen: 'integrations' },
  { to: '/settings/users', label: 'Settings', icon: Settings, agencyOnly: true },
]

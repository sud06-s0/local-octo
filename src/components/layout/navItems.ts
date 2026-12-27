// src/components/layout/navItems.ts
import {
  Activity,
  ListChecks,
  Building2,
  Store,
  ChartLine,
  ChartColumn,
  ClipboardCheck,
  Zap,
  LayoutDashboard,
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
  /** Only the login that has the Master dashboard */
  ownerOnly?: boolean
  /** Hidden for agency logins (they open it from another page instead) */
  clientOnly?: boolean
  /** Client logins see it only when they can open more than one business (agency always) */
  multiBusiness?: boolean
  /** Client logins see it only when they can open just one business */
  singleBusiness?: boolean
  /** Shown when the login's permission for this screen isn't 'hide' */
  screen?: ScreenId
  /** Agency logins always see it, whatever `screen` says */
  alsoAgency?: boolean
  /** A group (Reviews → Reviews, Contacts, Messaging): shown when any of these is visible, active on any of them */
  group?: { to: string; screen: ScreenId }[]
}

export const navItems: NavItem[] = [
  { to: '/master', label: 'Master dashboard', icon: ListChecks, ownerOnly: true },
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, screen: 'dashboard' },
  // Agency, and client logins with more than one business (e.g. "All businesses"), get the list of businesses
  { to: '/businesses', label: 'Businesses', icon: Store, multiBusiness: true },
  // Agency opens a business from Businesses → View details; client logins with one business keep this item
  { to: '/business', label: 'Business', icon: Building2, screen: 'business', clientOnly: true, singleBusiness: true },
  { to: '/automation', label: 'Automation', icon: Zap, screen: 'automation' },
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
  // Jobs running, businesses vs Rules & Logic, planned vs done (pages/AutomationHealth.tsx). Agency, and client logins
  // given the Automation health permission (Settings → Users; they see only their businesses)
  { to: '/health', label: 'Automation health', icon: Activity, screen: 'health' },
  // Settings: tabs Users, Integrations, Rules, Logic (pages/SettingsLayout.tsx). Client logins see it for Integrations.
  { to: '/settings', label: 'Settings', icon: Settings, screen: 'integrations', alsoAgency: true },
]

// src/components/layout/navItems.ts
import {
  Building2,
  ChartLine,
  ChartColumn,
  ClipboardCheck,
  Zap,
  LayoutDashboard,
  MessageSquare,
  Plug,
  Star,
  Users,
  type LucideIcon,
} from 'lucide-react'

export interface NavItem {
  to: string
  label: string
  icon: LucideIcon
  badge?: string
  agencyOnly?: boolean
}

export const navItems: NavItem[] = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/business', label: 'Business', icon: Building2, agencyOnly: true },
  { to: '/contacts', label: 'Contacts', icon: Users },
  { to: '/messaging', label: 'Messaging', icon: MessageSquare },
  { to: '/automation', label: 'Automation', icon: Zap, agencyOnly: true },
  { to: '/reviews', label: 'Reviews', icon: Star },
  { to: '/reports', label: 'Reports', icon: ChartLine, agencyOnly: true },
  { to: '/competition', label: 'Competition', icon: ChartColumn, agencyOnly: true },
  { to: '/audit', label: 'Audit', icon: ClipboardCheck, agencyOnly: true },
  { to: '/integrations', label: 'Integrations', icon: Plug },
]

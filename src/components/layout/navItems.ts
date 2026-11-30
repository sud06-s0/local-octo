// src/components/layout/navItems.ts
import {
  ChartLine,
  ChartColumn,
  ClipboardCheck,
  Globe,
  Images,
  Clapperboard,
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
  { to: '/contacts', label: 'Contacts', icon: Users },
  { to: '/messaging', label: 'Messaging', icon: MessageSquare },
  { to: '/reviews', label: 'Reviews', icon: Star },
  { to: '/integrations', label: 'Integrations', icon: Plug },
  { to: '/reports', label: 'Reports', icon: ChartLine, agencyOnly: true },
  { to: '/competition', label: 'Competition', icon: ChartColumn, agencyOnly: true },
  { to: '/audit', label: 'Audit', icon: ClipboardCheck, agencyOnly: true },
  { to: '/website', label: 'Website', icon: Globe, agencyOnly: true },
  { to: '/photos', label: 'Photos', icon: Images, agencyOnly: true },
  { to: '/videos', label: 'Videos', icon: Clapperboard, agencyOnly: true },
]

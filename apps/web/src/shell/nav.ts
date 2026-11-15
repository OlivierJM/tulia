import {
  Activity,
  BookOpenCheck,
  ClipboardCheck,
  LayoutDashboard,
  type LucideIcon,
  Route,
  ScrollText,
  Server,
  Settings,
  ShieldCheck,
} from 'lucide-react';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  description: string;
}

export const primaryNav: NavItem[] = [
  { to: '/', label: 'Overview', icon: LayoutDashboard, description: 'Fleet health at a glance' },
  { to: '/servers', label: 'Servers', icon: Server, description: 'Every registered server' },
  { to: '/migrations', label: 'Migrations', icon: Route, description: 'Move apps between servers' },
  {
    to: '/approvals',
    label: 'Approvals',
    icon: ClipboardCheck,
    description: 'Decisions waiting for you',
  },
  { to: '/runs', label: 'Runs', icon: Activity, description: 'Operation and plan runs' },
];

export const secondaryNav: NavItem[] = [
  {
    to: '/operations',
    label: 'Operations',
    icon: BookOpenCheck,
    description: 'What Tulia can do on a server',
  },
  {
    to: '/policies',
    label: 'Policies',
    icon: ShieldCheck,
    description: 'PHP security and setup checks',
  },
  { to: '/audit', label: 'Audit log', icon: ScrollText, description: 'Every action, who and when' },
  {
    to: '/settings',
    label: 'Settings',
    icon: Settings,
    description: 'Workspace, members, connections',
  },
];

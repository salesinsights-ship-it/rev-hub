'use client';
import { motion } from 'framer-motion';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Icon, type IconName } from '@/components/icons';
import { isAdminRole, useMe } from '@/components/lookups';
import { SURAASA_SPRING } from '@/components/motion';

const ITEMS: [href: string, label: string, icon: IconName][] = [
  ['/settings/users', 'Users & teams', 'users'],
  ['/settings/pipelines', 'Pipelines', 'pipeline'],
  ['/settings/fields', 'Custom fields', 'table'],
  ['/settings/integrations', 'Custom integrations', 'link'],
  ['/settings/email', 'Email sending', 'mail'],
  ['/settings/hygiene', 'Database & hygiene', 'shield'],
];

export function SettingsNav() {
  const path = usePathname();
  const me = useMe();
  if (me && !isAdminRole(me.role)) return null;
  return (
    <nav className="settings-nav" aria-label="Settings sections">
      {ITEMS.map(([href, label, icon]) => {
        const active = path.startsWith(href);
        return (
          <Link key={href} href={href} className="settings-tab" aria-current={active ? 'page' : undefined}>
            <Icon name={icon} size={15} /><span>{label}</span>
            {active && <motion.span layoutId="settings-tab-line" className="settings-tab-line" transition={SURAASA_SPRING} aria-hidden />}
          </Link>
        );
      })}
    </nav>
  );
}

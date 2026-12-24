'use client';

import React from 'react';
import Link from 'next/link';
import { List, Kanban, UserPlus } from 'lucide-react';
import { Permissions } from '@leadmate/shared';
import { useAuth } from '@/lib/auth-context';

export type ContactsTab = 'list' | 'board' | 'import';

const tabs: { key: ContactsTab; label: string; href: string; icon: React.ElementType; writeOnly?: boolean }[] = [
  { key: 'list', label: 'List', href: '/leads', icon: List },
  { key: 'board', label: 'Pipeline Board', href: '/pipeline', icon: Kanban },
  { key: 'import', label: 'Add / Import', href: '/leads/import', icon: UserPlus, writeOnly: true }
];

/** One CRM area: the contact list, the stage board and import are views of the same records. */
export function ContactsTabs({ active }: { active: ContactsTab }) {
  const { hasPermission } = useAuth();
  const visible = tabs.filter((tab) => !tab.writeOnly || hasPermission(Permissions.LEADS_WRITE));

  return (
    <nav aria-label="Contacts views" className="flex items-center gap-1 border-b border-slate-800">
      {visible.map((tab) => {
        const Icon = tab.icon;
        const isActive = tab.key === active;
        return (
          <Link
            key={tab.key}
            href={tab.href}
            aria-current={isActive ? 'page' : undefined}
            className={`-mb-px flex items-center gap-2 px-3.5 py-2 text-xs font-medium border-b-2 transition-colors ${
              isActive
                ? 'border-indigo-500 text-white'
                : 'border-transparent text-slate-400 hover:text-slate-200 hover:border-slate-600'
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}

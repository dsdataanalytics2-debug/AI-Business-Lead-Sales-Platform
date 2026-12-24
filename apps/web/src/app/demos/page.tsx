'use client';

import React, { useState } from 'react';
import { Library, Globe } from 'lucide-react';
import { AppShell } from '@/components/layout/app-shell';
import { DemoLibraryPanel } from '@/components/demos/demo-library-panel';
import { LeadDemoSitesPanel } from '@/components/demos/lead-demo-sites-panel';

type DemosTab = 'library' | 'sites';

const tabs: { key: DemosTab; label: string; icon: React.ElementType }[] = [
  { key: 'library', label: 'Demo Library', icon: Library },
  { key: 'sites', label: 'Lead demo sites', icon: Globe }
];

export default function DemosPage() {
  const [tab, setTab] = useState<DemosTab>('library');

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-cyan-500/10 border border-cyan-500/20 text-cyan-400">
            <Library className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-white">Demo Library</h1>
            <p className="text-sm text-slate-400">
              Ready-made demos of StoreMate CRM and your own products. Show each customer the demo that fits their need.
            </p>
          </div>
        </div>

        <div role="tablist" aria-label="Demo views" className="flex items-center gap-1 border-b border-slate-800">
          {tabs.map((t) => {
            const Icon = t.icon;
            const isActive = t.key === tab;
            return (
              <button
                key={t.key}
                role="tab"
                aria-selected={isActive}
                onClick={() => setTab(t.key)}
                className={`-mb-px flex items-center gap-2 px-3.5 py-2 text-xs font-medium border-b-2 transition-colors ${
                  isActive ? 'border-cyan-500 text-white' : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>

        {tab === 'library' ? <DemoLibraryPanel /> : <LeadDemoSitesPanel />}
      </div>
    </AppShell>
  );
}

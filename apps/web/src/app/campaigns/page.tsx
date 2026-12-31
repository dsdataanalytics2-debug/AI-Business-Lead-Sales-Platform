'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { BarChart3, Mail, FileText, Inbox } from 'lucide-react';
import { SenderWarning } from '@/components/easy/sender-warning';
import { AppShell } from '@/components/layout/app-shell';
import { EmailResults } from '@/components/campaigns/email-results';
import { EmailCampaignList } from '@/components/campaigns/email-campaign-list';
import { CampaignRepliesInbox } from '@/components/campaigns/campaign-replies-inbox';
import { DraftBatchesPanel } from '@/components/campaigns/draft-batches-panel';

type CampaignsTab = 'email' | 'replies' | 'drafts';

const tabs: { key: CampaignsTab; label: string; icon: React.ElementType }[] = [
  { key: 'email', label: 'Email campaigns', icon: Mail },
  { key: 'replies', label: 'Replies', icon: Inbox },
  { key: 'drafts', label: 'AI draft batches', icon: FileText }
];

export default function CampaignsPage() {
  const [tab, setTab] = useState<CampaignsTab>('email');

  // /campaigns?tab=replies opens the replies directly.
  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get('tab');
    if (tabs.some((t) => t.key === wanted)) setTab(wanted as CampaignsTab);
  }, []);

  return (
    <AppShell>
      <SenderWarning />
      <div className="space-y-6">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-purple-500/10 border border-purple-500/20 text-purple-400">
            <BarChart3 className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-white">Analysis</h1>
            <p className="text-sm text-slate-400">Who got, opened, clicked and answered your emails.</p>
          </div>
          <Link href="/send" lang="bn" className="ml-auto px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-sm font-semibold text-white">
            সহজে ইমেইল পাঠান
          </Link>
        </div>

        <div role="tablist" aria-label="Campaign views" className="flex items-center gap-1 border-b border-slate-800">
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
                  isActive ? 'border-purple-500 text-white' : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>

        {tab === 'email' && (
          <>
            <EmailResults />
            <EmailCampaignList />
          </>
        )}
        {tab === 'replies' && <CampaignRepliesInbox />}
        {tab === 'drafts' && <DraftBatchesPanel />}
      </div>
    </AppShell>
  );
}

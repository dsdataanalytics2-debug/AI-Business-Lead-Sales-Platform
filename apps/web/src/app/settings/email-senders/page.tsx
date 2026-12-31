'use client';

import React from 'react';
import { Database, Mail, Sparkles } from 'lucide-react';
import { SenderWarning } from '@/components/easy/sender-warning';
import { AppShell } from '@/components/layout/app-shell';
import { EmailSenderSettings } from '@/components/campaigns/email-sender-settings';

/** /settings/email-senders: the addresses campaigns can be sent from. */
export default function EmailSendersPage() {
  return (
    <AppShell>
      <div className="space-y-6">
        <div className="flex flex-wrap border-b border-slate-800 gap-2">
          <a
            href="/settings/data-sources"
            className="px-4 py-2.5 text-sm font-medium border-b-2 border-transparent text-slate-400 hover:text-slate-200 hover:border-slate-700 flex items-center gap-2 transition"
          >
            <Database className="w-4 h-4" />
            Data Sources & Places
          </a>
          <a
            href="/settings/ai-models"
            className="px-4 py-2.5 text-sm font-medium border-b-2 border-transparent text-slate-400 hover:text-slate-200 hover:border-slate-700 flex items-center gap-2 transition"
          >
            <Sparkles className="w-4 h-4" />
            AI Models & Gemini
          </a>
          <a
            href="/settings/email-senders"
            className="px-4 py-2.5 text-sm font-medium border-b-2 border-indigo-500 text-indigo-400 flex items-center gap-2 transition"
          >
            <Mail className="w-4 h-4" />
            আমাদের Email
          </a>
        </div>
        <SenderWarning />
        <EmailSenderSettings />
      </div>
    </AppShell>
  );
}

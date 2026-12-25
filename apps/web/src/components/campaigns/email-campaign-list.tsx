'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Plus, Mail, Loader2, CheckCircle2, AlertCircle } from 'lucide-react';
import type { EmailCampaignDto } from '@leadmate/shared';
import { emailCampaignApi, CAMPAIGN_STATUS_LABELS } from '@/lib/email-campaign-api';

/** List of M10 email campaigns with their contact counts. */
export function EmailCampaignList({ initialCampaigns }: { initialCampaigns?: EmailCampaignDto[] }) {
  const [campaigns, setCampaigns] = useState<EmailCampaignDto[]>(initialCampaigns ?? []);
  const [isLoading, setIsLoading] = useState(initialCampaigns === undefined);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initialCampaigns !== undefined) return;
    emailCampaignApi
      .list()
      .then(setCampaigns)
      .catch((err: any) => setError(err?.message || 'Could not load campaigns'))
      .finally(() => setIsLoading(false));
  }, [initialCampaigns]);

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <p className="text-xs text-slate-400 max-w-2xl">
          An email campaign goes to many contacts at once. Nothing is sent until a manager reviews and approves the whole
          campaign, and every email is checked again (suppression, country, lawful basis, daily limit) before it goes out.
        </p>
        <Link
          href="/campaigns/new"
          className="shrink-0 px-3.5 py-2 text-xs font-semibold rounded-lg bg-purple-600 hover:bg-purple-500 text-white flex items-center gap-1.5"
        >
          <Plus className="w-4 h-4" /> New email campaign
        </Link>
      </div>

      {isLoading ? (
        <p className="py-10 text-center text-sm text-slate-400">
          <Loader2 className="w-5 h-5 animate-spin inline mr-2" /> Loading campaigns...
        </p>
      ) : error ? (
        <p role="alert" className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/20 text-sm text-rose-300">
          {error}
        </p>
      ) : campaigns.length === 0 ? (
        <div className="py-14 text-center border border-dashed border-slate-800 rounded-xl bg-slate-950/40 space-y-2">
          <Mail className="w-10 h-10 mx-auto text-slate-600" />
          <h3 className="text-base font-semibold text-white">No email campaigns yet</h3>
          <p className="text-sm text-slate-400">Create one, add contacts from your CRM, then send it for approval.</p>
        </div>
      ) : (
        <div className="bg-slate-950 border border-slate-800 rounded-xl overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-900/80 border-b border-slate-800 text-xs uppercase font-semibold text-slate-400">
              <tr>
                <th className="px-5 py-3">Campaign</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3">Emails</th>
                <th className="px-5 py-3">Contacts ready</th>
                <th className="px-5 py-3">Sent</th>
                <th className="px-5 py-3">Blocked</th>
                <th className="px-5 py-3">Daily limit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {campaigns.map((c) => (
                <tr key={c.id} className="hover:bg-slate-900/40">
                  <td className="px-5 py-3">
                    <Link href={`/campaigns/${c.id}`} className="font-semibold text-white hover:text-purple-300">
                      {c.name}
                    </Link>
                    <p className="text-[11px] text-slate-500">{c.allowedCountries.join(', ')}</p>
                  </td>
                  <td className="px-5 py-3 text-xs">
                    <span className="inline-flex items-center gap-1 text-slate-200">
                      {c.status === 'APPROVED' ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" /> : null}
                      {CAMPAIGN_STATUS_LABELS[c.status] ?? c.status}
                    </span>
                  </td>
                  <td className="px-5 py-3 text-xs text-slate-300">
                    {c.steps.length === 1 ? '1 email' : `1 email + ${c.steps.length - 1} follow-up${c.steps.length > 2 ? 's' : ''}`}
                  </td>
                  <td className="px-5 py-3 text-xs text-emerald-300">
                    {c.status === 'DRAFT' || c.status === 'APPROVED'
                      ? c.counts.ready
                      : `${c.counts.byStatus?.ACTIVE ?? 0} in sequence`}
                  </td>
                  <td className="px-5 py-3 text-xs text-slate-300">
                    {c.sendStats?.sent ?? 0}
                    {c.sendStats?.bounced ? <span className="text-amber-300"> · {c.sendStats.bounced} bounced</span> : null}
                  </td>
                  <td className="px-5 py-3 text-xs">
                    {c.counts.blocked > 0 ? (
                      <span className="text-amber-300 inline-flex items-center gap-1">
                        <AlertCircle className="w-3.5 h-3.5" /> {c.counts.blocked}
                      </span>
                    ) : (
                      <span className="text-slate-500">0</span>
                    )}
                  </td>
                  <td className="px-5 py-3 text-xs text-slate-300">{c.dailyLimit} / day</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

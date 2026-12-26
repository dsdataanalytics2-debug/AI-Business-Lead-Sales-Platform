'use client';

/** The daily work in four big buttons, and what is waiting today. */
import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { BarChart3, Inbox, Send, Users } from 'lucide-react';
import { EmailCampaignStatus, type EmailCampaignDto } from '@leadmate/shared';
import { SenderWarning } from '@/components/easy/sender-warning';
import { EmailResults } from '@/components/campaigns/email-results';
import { campaignReplyApi } from '@/lib/campaign-reply-api';
import { emailCampaignApi } from '@/lib/email-campaign-api';
import { bnNumber, nextOpeningBn } from '@/lib/easy-email';

const ACTIONS = [
  { href: '/send', label: 'ইমেইল পাঠান', hint: 'CSV দিন, লিখুন, পাঠান', icon: Send, main: true },
  { href: '/campaigns?tab=replies', label: 'উত্তর দেখুন', hint: 'Customer কী লিখেছেন', icon: Inbox, main: false },
  { href: '/campaigns', label: 'রিপোর্ট দেখুন', hint: 'কে খুললেন, click করলেন, PDF দেখলেন', icon: BarChart3, main: false },
  { href: '/leads', label: 'Contact দেখুন', hint: 'সব customer-এর তালিকা', icon: Users, main: false }
];

export interface TodayItem {
  key: string;
  text: string;
  href: string;
}

export function todayItems(openReplies: number, campaigns: readonly Pick<EmailCampaignDto, 'id' | 'name' | 'status' | 'sendStats' | 'timezone' | 'sendWindowStart' | 'sendWindowEnd' | 'sendDays'>[], now = new Date()): TodayItem[] {
  const items: TodayItem[] = [];
  if (openReplies > 0) items.push({ key: 'replies', text: `${bnNumber(openReplies)} জন customer উত্তর দিয়েছেন। এখন আপনার পালা।`, href: '/campaigns?tab=replies' });
  for (const c of campaigns) {
    if (c.status === EmailCampaignStatus.PAUSED) items.push({ key: c.id, text: `"${c.name}" থেমে আছে। কেন থেমেছে দেখুন।`, href: `/campaigns/${c.id}` });
    const opening = c.status === EmailCampaignStatus.RUNNING ? nextOpeningBn(c, now) : null;
    if (c.status === EmailCampaignStatus.RUNNING) items.push({ key: c.id, text: `"${c.name}" চলছে, আজ ${bnNumber(c.sendStats.today)}টি email গেছে।${opening ? ` এখন অফিস বন্ধ, বাকিগুলো যাবে ${opening} থেকে।` : ''}`, href: `/campaigns/${c.id}` });
  }
  return items;
}

export function EasyHome() {
  const [items, setItems] = useState<TodayItem[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    Promise.all([campaignReplyApi.list('OPEN'), emailCampaignApi.list()])
      .then(([replies, campaigns]) => active && setItems(todayItems(replies.counts.OPEN ?? 0, campaigns)))
      .catch(() => active && setFailed(true));
    return () => {
      active = false;
    };
  }, []);

  return (
    <section lang="bn" aria-label="প্রতিদিনের কাজ" className="space-y-4">
      <SenderWarning />
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {ACTIONS.map((a) => (
          <Link
            key={a.label}
            href={a.href}
            className={`p-5 rounded-2xl border flex items-center gap-4 transition-colors ${a.main ? 'bg-indigo-600 border-indigo-500 hover:bg-indigo-500' : 'bg-slate-950/60 border-slate-700 hover:border-slate-500'}`}
          >
            <a.icon className="w-8 h-8 shrink-0 text-white" />
            <span>
              <span className="block text-lg font-bold text-white">{a.label}</span>
              <span className={`block text-sm ${a.main ? 'text-indigo-100' : 'text-slate-400'}`}>{a.hint}</span>
            </span>
          </Link>
        ))}
      </div>
      <div className="p-5 rounded-2xl bg-slate-950/60 border border-slate-800">
        <h2 className="text-base font-semibold text-white mb-2">আজ কী করবেন</h2>
        {failed && <p className="text-base text-amber-200">এখন দেখা যাচ্ছে না। একটু পরে page-টা আবার খুলুন।</p>}
        {!failed && !items && <p className="text-base text-slate-400">দেখা হচ্ছে…</p>}
        {items?.length === 0 && <p className="text-base text-slate-300">এখন কোনো কাজ জমে নেই। নতুন email পাঠাতে পারেন।</p>}
        {items && items.length > 0 && (
          <ul className="space-y-2">
            {items.map((i) => (
              <li key={i.key}>
                <Link href={i.href} className="text-base text-slate-100 underline decoration-slate-600 hover:decoration-white">
                  {i.text}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
      <EmailResults />
    </section>
  );
}

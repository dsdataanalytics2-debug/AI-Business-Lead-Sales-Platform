'use client';

/** Opens, link clicks, PDF views and replies of all campaigns, next to the period before. */
import React, { useEffect, useState } from 'react';
import { FileText, MailOpen, MessageSquareReply, MousePointerClick } from 'lucide-react';
import { EMAIL_RESULT_DAYS, type EmailResultsDto, type EmailResultsPeriod } from '@leadmate/shared';
import { emailCampaignApi } from '@/lib/email-campaign-api';
import { bnNumber } from '@/lib/easy-email';

const rate = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : null);
const bnPercent = (value: number) => `${value.toLocaleString('bn-BD', { maximumFractionDigits: value < 10 ? 1 : 0 })}%`;
const bnDate = (at: string | Date) => new Date(at).toLocaleDateString('bn-BD', { day: 'numeric', month: 'short' });

const CARDS: { key: string; title: string; icon: React.ElementType; part: keyof EmailResultsPeriod; whole: keyof EmailResultsPeriod; what: string; none: string }[] = [
  { key: 'open', title: 'Email খুলেছেন (আনুমানিক)', icon: MailOpen, part: 'opened', whole: 'openTracked', what: 'খোলা', none: 'এই সময়ে এমন email যায়নি যার খোলা গোনা যায়। ইউরোপের customer-এর বেলায় এটা গোনা হয় না।' },
  { key: 'click', title: 'Link-এ click করেছেন', icon: MousePointerClick, part: 'clicked', whole: 'clickTracked', what: 'click', none: 'এই সময়ে গোনা যায় এমন link দিয়ে email যায়নি।' },
  { key: 'pdf', title: 'PDF দেখেছেন', icon: FileText, part: 'pdfViewed', whole: 'pdfSent', what: 'PDF দেখা', none: 'এই সময়ে PDF দিয়ে কোনো email যায়নি।' },
  { key: 'reply', title: 'উত্তর দিয়েছেন', icon: MessageSquareReply, part: 'replied', whole: 'sent', what: 'উত্তর', none: 'এই সময়ে কোনো email যায়নি।' }
];

export function EmailResultsCards({ results }: { results: EmailResultsDto }) {
  const { current, previous } = results;
  return (
    <>
      {!results.trackingReady && (
        <p className="text-base text-amber-200">
          App এখনো online না, তাই খোলা, click আর PDF দেখা এখন গোনা হচ্ছে না। App online হলে তার পরে পাঠানো email থেকে গোনা শুরু হবে। উত্তর এখনই গোনা হয়।
        </p>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {CARDS.map((c) => {
          const [part, whole] = [current[c.part] as number, current[c.whole] as number];
          const [oldPart, oldWhole] = [previous[c.part] as number, previous[c.whole] as number];
          const now = rate(part, whole);
          const old = rate(oldPart, oldWhole);
          const change = now !== null && old !== null ? now - old : null;
          return (
            <article key={c.key} data-testid={`result-${c.key}`} className="p-4 rounded-xl bg-slate-900 border border-slate-800 space-y-2">
              <h3 className="flex items-center gap-2 text-base font-semibold text-slate-100">
                <c.icon className="w-5 h-5 shrink-0 text-indigo-300" /> {c.title}
              </h3>
              <p className="text-3xl font-bold text-white">{now === null ? '–' : bnPercent(now)}</p>
              <p className="text-sm text-slate-300">
                {now !== null
                  ? `${bnNumber(whole)}টি email-এর মধ্যে ${bnNumber(part)}টি ${c.what}`
                  : !results.trackingReady && c.key !== 'reply'
                    ? 'এখনো গোনা হচ্ছে না'
                    : c.none}
              </p>
              <p className="text-sm text-slate-400 border-t border-slate-800 pt-2">
                আগের {bnNumber(results.days)} দিন: {old === null ? 'হিসাব নেই' : `${bnPercent(old)} (${bnNumber(oldPart)}/${bnNumber(oldWhole)})`}
                {change !== null && Math.abs(change) >= 0.1 && (
                  <span className={change > 0 ? 'text-emerald-300' : 'text-amber-200'}>
                    {' '}
                    {change > 0 ? '▲ বেড়েছে' : '▼ কমেছে'}
                  </span>
                )}
              </p>
            </article>
          );
        })}
      </div>
      <p className="text-sm text-slate-400">
        {bnDate(current.from)} – {bnDate(current.to)}: মোট {bnNumber(current.sent)}টি email গেছে। আগের {bnNumber(results.days)} দিনে ({bnDate(previous.from)} – {bnDate(previous.to)}) গিয়েছিল {bnNumber(previous.sent)}টি।
      </p>
    </>
  );
}

export function EmailResults() {
  const [days, setDays] = useState<number>(30);
  const [results, setResults] = useState<EmailResultsDto | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    setFailed(false);
    emailCampaignApi.results(days).then(
      (r) => active && setResults(r),
      () => active && setFailed(true)
    );
    return () => {
      active = false;
    };
  }, [days]);

  return (
    <section lang="bn" aria-label="Email-এর ফল" className="p-5 rounded-2xl bg-slate-950/60 border border-slate-800 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold text-white">Email-এর ফল কেমন</h2>
        <div role="group" aria-label="কত দিনের হিসাব" className="flex gap-1">
          {EMAIL_RESULT_DAYS.map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={d === days}
              onClick={() => setDays(d)}
              className={`px-3 py-1.5 rounded-lg text-sm border ${d === days ? 'bg-indigo-600 border-indigo-500 text-white' : 'border-slate-700 text-slate-300 hover:border-slate-500'}`}
            >
              {bnNumber(d)} দিন
            </button>
          ))}
        </div>
      </div>
      {failed && <p className="text-base text-amber-200">এখন দেখা যাচ্ছে না। একটু পরে page-টা আবার খুলুন।</p>}
      {!failed && !results && <p className="text-base text-slate-400">দেখা হচ্ছে…</p>}
      {!failed && results && <EmailResultsCards results={results} />}
    </section>
  );
}

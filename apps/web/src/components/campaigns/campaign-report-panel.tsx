'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { BarChart3, Download, Loader2, RefreshCw } from 'lucide-react';
import { canTrackOpens, type EmailCampaignReportDto, type EmailCampaignTimelineDto } from '@leadmate/shared';
import { emailCampaignApi } from '@/lib/email-campaign-api';
import { REPLY_TOPIC_LABELS } from '@/lib/campaign-reply-api';

const card = 'p-5 rounded-xl bg-slate-950/60 border border-slate-800 space-y-5';
const quiet =
  'px-3 py-1.5 text-xs font-semibold rounded-lg flex items-center gap-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 disabled:opacity-50';
/** Single series colour, checked for contrast on the dark surface. */
const MARK = '#3987e5';
const MAX_DAYS = 60;

type Day = EmailCampaignReportDto['days'][number];

export function percent(part: number, whole: number): string {
  if (whole === 0) return '–';
  const p = (part / whole) * 100;
  return `${p > 0 && p < 10 ? p.toFixed(1) : Math.round(p)}%`;
}

/** Days without activity are shown as zero, so gaps (weekends) stay visible. Latest 60 days. */
export function fillDays(days: readonly Day[]): Day[] {
  if (days.length === 0) return [];
  const byDate = new Map(days.map((d) => [d.date, d]));
  const last = Date.parse(`${days[days.length - 1].date}T00:00:00Z`);
  const first = Math.max(Date.parse(`${days[0].date}T00:00:00Z`), last - (MAX_DAYS - 1) * 86_400_000);
  const out: Day[] = [];
  for (let t = first; t <= last; t += 86_400_000) {
    const date = new Date(t).toISOString().slice(0, 10);
    out.push(byDate.get(date) ?? { date, sent: 0, opened: 0, clicked: 0, pdfViewed: 0, replied: 0 });
  }
  return out;
}

/** One measure per chart with its own scale: a few replies would vanish next to hundreds of emails. */
function DayColumns({ title, days, value }: { title: string; days: Day[]; value: (d: Day) => number }) {
  const [active, setActive] = useState<number | null>(null);
  const max = Math.max(1, ...days.map(value));
  const shown = active === null ? null : days[active];
  return (
    <figure className="space-y-1 min-w-0">
      <figcaption className="flex justify-between gap-2 text-xs text-slate-300">
        <span>{title}</span>
        <span className="text-slate-400" aria-live="polite">
          {shown ? `${shown.date}: ${value(shown)}` : `highest day: ${Math.max(0, ...days.map(value))}`}
        </span>
      </figcaption>
      <div className="flex items-end gap-[2px] h-24 border-b border-slate-700" onMouseLeave={() => setActive(null)}>
        {days.map((d, i) => (
          <div
            key={d.date}
            role="img"
            aria-label={`${d.date}: ${value(d)}`}
            onMouseEnter={() => setActive(i)}
            className={`flex-1 min-w-0 h-full flex items-end justify-center ${active === i ? 'bg-slate-800/60' : ''}`}
          >
            {value(d) > 0 && (
              <div
                className="w-full max-w-6 rounded-t"
                style={{ height: `${Math.max(3, (value(d) / max) * 100)}%`, background: MARK }}
              />
            )}
          </div>
        ))}
      </div>
      <div className="flex justify-between text-[11px] text-slate-500">
        <span>{days[0].date}</span>
        {days.length > 1 && <span>{days[days.length - 1].date}</span>}
      </div>
    </figure>
  );
}

function Tile({ label, value, note }: { label: string; value: number | null; note?: string }) {
  return (
    <div className="px-3 py-2 rounded-lg bg-slate-900/70 border border-slate-800">
      <p className="text-[11px] text-slate-400">{label}</p>
      <p className="text-xl font-semibold text-white">{value === null ? '–' : value.toLocaleString('en')}</p>
      {note && <p className="text-[11px] text-slate-400">{note}</p>}
    </div>
  );
}

function Table({ caption, head, rows }: { caption: string; head: string[]; rows: (string | number)[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs text-left">
        <caption className="text-left text-xs font-semibold text-slate-200 pb-1">{caption}</caption>
        <thead className="text-slate-400 border-b border-slate-800">
          <tr>
            {head.map((h, i) => (
              <th key={h} scope="col" className={`py-1.5 pr-3 font-medium ${i ? 'text-right' : ''}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-800/60 text-slate-200">
          {rows.map((r, n) => (
            <tr key={n}>
              {r.map((cell, i) => (
                <td key={i} className={`py-1.5 pr-3 ${i ? 'text-right tabular-nums' : 'break-all'}`}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function CampaignReportView({ report }: { report: EmailCampaignReportDto }) {
  const t = report.totals;
  const days = fillDays(report.days);
  if (t.emailsSent === 0) return <p className="text-xs text-slate-400">No email has been sent yet. The report fills in once sending starts.</p>;
  const of = (n: number) => `${percent(n, t.contacted)} of contacted`;
  /** Share of the contacts that could be counted; a dash when nobody could. */
  const counted = (label: string, n: number, base: number, never: string) => (
    <Tile
      label={label}
      value={base === 0 && n === 0 ? null : n}
      note={
        base === 0 && n === 0
          ? report.trackingReady
            ? never
            : 'Not counted yet: starts when the app is online'
          : base === t.contacted || base === 0
            ? of(n)
            : `${percent(n, base)} of ${base} counted`
      }
    />
  );
  const showOpens = report.trackOpens && t.openTracked > 0;
  const showPdf = t.pdfSent > 0;
  return (
    <>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <Tile label="Contacted" value={t.contacted} note={`of ${t.contacts} contacts`} />
        <Tile label="Emails sent" value={t.emailsSent} note="follow-ups included" />
        {report.trackOpens && counted('Opened (approx.)', t.opened, t.openTracked, 'Not counted for contacts in Europe')}
        {report.trackClicks && counted('Clicked a link', t.clicked, t.clickTracked, 'No link in these emails')}
        {report.fileName && counted('Viewed the PDF', t.pdfViewed, t.pdfSent, 'No PDF link was sent')}
        <Tile label="Replied" value={t.replied} note={of(t.replied)} />
        <Tile label="Unsubscribed" value={t.unsubscribed} note={of(t.unsubscribed)} />
        <Tile label="Bounced" value={t.bounced} note={of(t.bounced)} />
      </div>
      <p className="text-xs text-slate-400">
        {t.openReplies} replies waiting for an answer · {t.autoReplies} automatic answers · {t.complained} spam complaints · {t.failed} failed.
        {report.trackClicks && ' Some company mail filters open links by themselves, so clicks can be a little too high.'}
        {report.trackOpens &&
          ' Opens are approximate: some mail programs load the counting image by themselves and others block it. They are never counted for contacts in the EU, UK, Norway, Iceland, Liechtenstein and Switzerland.'}
        {report.fileName && ` PDF: ${report.fileName}.`}
      </p>

      {days.length > 0 && (
        <>
          <div className="grid md:grid-cols-3 gap-5">
            <DayColumns title="Emails sent per day" days={days} value={(d) => d.sent} />
            {showOpens && <DayColumns title="Contacts who first opened" days={days} value={(d) => d.opened} />}
            {report.trackClicks && <DayColumns title="Contacts who first clicked" days={days} value={(d) => d.clicked} />}
            {showPdf && <DayColumns title="Contacts who first viewed the PDF" days={days} value={(d) => d.pdfViewed} />}
            <DayColumns title="Contacts who first replied" days={days} value={(d) => d.replied} />
          </div>
          <details className="text-xs text-slate-300">
            <summary className="cursor-pointer">Daily numbers ({report.timezone})</summary>
            <Table
              caption="Per day"
              head={['Day', 'Sent', 'First opens', 'First clicks', 'First PDF views', 'First replies']}
              rows={report.days.map((d) => [d.date, d.sent, d.opened, d.clicked, d.pdfViewed, d.replied])}
            />
          </details>
        </>
      )}

      <div className="grid lg:grid-cols-2 gap-5">
        <Table
          caption="Per email"
          head={['Email', 'Sent', 'Bounced', 'Opened', 'Clicked', 'PDF', 'Replied']}
          rows={report.steps.map((s) => [
            `${s.stepNumber === 1 ? 'First email' : `Follow-up ${s.stepNumber - 1}`}: ${s.subject}`,
            s.sent,
            s.bounced,
            s.opened,
            s.clicked,
            s.pdfViewed,
            s.replied
          ])}
        />
        <Table
          caption="Per country"
          head={['Country', 'Contacted', 'Opened', 'Clicked', 'PDF', 'Replied', 'Unsubscribed']}
          rows={report.countries.map((c) => [c.country, c.contacted, canTrackOpens(c.country) ? c.opened : '–', c.clicked, c.pdfViewed, c.replied, c.unsubscribed])}
        />
        {report.links.length > 0 && (
          <Table caption="Links" head={['Link', 'Clicks', 'Contacts']} rows={report.links.map((l) => [l.url, l.clicks, l.contacts])} />
        )}
        {report.topics.length > 0 && (
          <Table caption="What replies were about" head={['Topic', 'Replies']} rows={report.topics.map((x) => [REPLY_TOPIC_LABELS[x.topic] ?? x.topic, x.replies])} />
        )}
      </div>
    </>
  );
}

/** Section 6: results of a started campaign, with the CSV download. */
export function CampaignReportPanel({ campaignId, canExport }: { campaignId: string; canExport: boolean }) {
  const [report, setReport] = useState<EmailCampaignReportDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setReport(await emailCampaignApi.report(campaignId));
      setError(null);
    } catch (err: any) {
      setError(err?.message || 'Could not load the report');
    } finally {
      setLoading(false);
    }
  }, [campaignId]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className={card} aria-labelledby="campaign-report">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="campaign-report" className="text-sm font-semibold text-white flex items-center gap-2">
          <BarChart3 className="w-4 h-4 text-purple-300" /> 6. Report
        </h2>
        <div className="flex gap-2">
          <button className={quiet} onClick={() => void load()} disabled={loading}>
            {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />} Refresh
          </button>
          {canExport && (
            <a className={quiet} href={emailCampaignApi.reportCsvUrl(campaignId)} target="_blank" rel="noopener">
              <Download className="w-3.5 h-3.5" /> Download CSV
            </a>
          )}
        </div>
      </div>
      {error && (
        <p role="alert" className="text-xs text-rose-300">
          {error}
        </p>
      )}
      {report && <CampaignReportView report={report} />}
    </section>
  );
}

/** Everything that happened with one contact. */
export function CampaignTimeline({ timeline, onClose }: { timeline: EmailCampaignTimelineDto; onClose: () => void }) {
  return (
    <section className={card} aria-labelledby="campaign-timeline">
      <div className="flex items-center justify-between">
        <h2 id="campaign-timeline" className="text-sm font-semibold text-white">
          History of {timeline.businessName} ({timeline.email ?? 'no email'})
        </h2>
        <button onClick={onClose} className="text-xs text-slate-400 hover:text-white">
          Close
        </button>
      </div>
      <ol className="border-l border-slate-700 pl-4 space-y-3">
        {timeline.events.map((e, i) => (
          <li key={i} className="text-xs">
            <p className="text-slate-200 font-medium">{e.title}</p>
            <p className="text-[11px] text-slate-500">{new Date(e.at).toLocaleString()}</p>
            {e.detail && <p className="text-slate-400 whitespace-pre-wrap break-words">{e.detail}</p>}
          </li>
        ))}
      </ol>
    </section>
  );
}

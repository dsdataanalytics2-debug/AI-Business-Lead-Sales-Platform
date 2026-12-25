'use client';

import React, { useState } from 'react';
import { Loader2, Play, Pause, RotateCcw, XCircle, Send } from 'lucide-react';
import type { EmailCampaignDto } from '@leadmate/shared';
import { emailCampaignApi, WEEKDAY_LABELS } from '@/lib/email-campaign-api';

const card = 'p-5 rounded-xl bg-slate-950/60 border border-slate-800 space-y-4';
const button =
  'px-3.5 py-2 text-xs font-semibold rounded-lg flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed';

function Stat({ label, value, tone = 'text-white' }: { label: string; value: number; tone?: string }) {
  return (
    <div className="px-3 py-2 rounded-lg bg-slate-900/70 border border-slate-800">
      <p className="text-[11px] text-slate-400">{label}</p>
      <p className={`text-base font-semibold ${tone}`}>{value}</p>
    </div>
  );
}

export function describeSchedule(c: Pick<EmailCampaignDto, 'sendDays' | 'sendWindowStart' | 'sendWindowEnd' | 'timezone'>): string {
  const days = [...c.sendDays].sort((a, b) => a - b).map((d) => WEEKDAY_LABELS[d] ?? String(d));
  return `${days.join(', ')} · ${c.sendWindowStart}–${c.sendWindowEnd} (${c.timezone})`;
}

/**
 * Section 5: start, pause, resume and cancel an approved campaign, with what
 * happened so far. Sending itself is done by the worker within the window and caps.
 */
export function CampaignSendingPanel({
  campaign,
  canDecide,
  onChange
}: {
  campaign: EmailCampaignDto;
  /** Sales manager or admin: may start, resume and cancel. Anyone who edits may pause. */
  canDecide: boolean;
  onChange: (campaign: EmailCampaignDto, message: string) => void;
}) {
  const [confirmStart, setConfirmStart] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { status, sendStats: s, counts } = campaign;

  const run = async (action: string, call: () => Promise<EmailCampaignDto>, message: string) => {
    setBusy(action);
    setError(null);
    try {
      onChange(await call(), message);
      setConfirmStart(false);
    } catch (err: any) {
      setError(err?.message || 'The action failed');
    } finally {
      setBusy(null);
    }
  };

  const active = counts.byStatus?.ACTIVE ?? 0;
  const started = status === 'RUNNING' || status === 'PAUSED' || status === 'COMPLETED' || status === 'CANCELLED';

  return (
    <section className={card} aria-labelledby="campaign-sending">
      <h2 id="campaign-sending" className="text-sm font-semibold text-white flex items-center gap-2">
        <Send className="w-4 h-4 text-purple-300" /> 5. Sending
      </h2>
      <p className="text-xs text-slate-400">
        Emails go out only {describeSchedule(campaign)}, spread over the day, at most {campaign.dailyLimit} a day for this
        campaign and never more than the mailbox warm-up allows. Every email is checked again just before it is sent.
      </p>

      {status === 'PAUSED' && campaign.pauseReason && (
        <p role="alert" className="p-3 rounded-lg text-xs border bg-amber-500/10 border-amber-500/30 text-amber-200">
          {campaign.pauseReason}
        </p>
      )}

      {started && (
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
          <Stat label="Sent" value={s.sent} />
          <Stat label="Delivered" value={s.delivered} tone="text-emerald-300" />
          <Stat label="Waiting to send" value={s.queued} />
          <Stat label="Bounced" value={s.bounced} tone={s.bounced ? 'text-amber-300' : 'text-white'} />
          <Stat label="Spam complaints" value={s.complained} tone={s.complained ? 'text-rose-300' : 'text-white'} />
          <Stat label="Skipped" value={s.skipped} />
          <Stat label="Clicked a link" value={s.clickedContacts} tone={s.clickedContacts ? 'text-sky-300' : 'text-white'} />
          <Stat label="Replied" value={s.repliedContacts} tone={s.repliedContacts ? 'text-emerald-300' : 'text-white'} />
          <Stat label="Today" value={s.today} />
        </div>
      )}
      {started && (
        <p className="text-xs text-slate-400">
          {active} contacts still in the sequence · {counts.byStatus?.COMPLETED ?? 0} got every email ·{' '}
          {counts.byStatus?.REPLIED ?? 0} replied · {counts.byStatus?.UNSUBSCRIBED ?? 0} unsubscribed
        </p>
      )}

      {error && (
        <p role="alert" className="text-xs text-rose-300">
          {error}
        </p>
      )}

      {status === 'DRAFT' && <p className="text-xs text-slate-500">Approve the campaign first.</p>}

      {status === 'APPROVED' &&
        (canDecide ? (
          <div className="space-y-2">
            <label className="flex items-start gap-2 text-xs text-slate-200">
              <input type="checkbox" checked={confirmStart} onChange={(e) => setConfirmStart(e.target.checked)} />
              <span>
                Start sending to the {counts.ready} ready contacts. I understand real emails will go out from our mailbox.
              </span>
            </label>
            <button
              onClick={() => run('start', () => emailCampaignApi.start(campaign.id), 'Sending started. The first emails go out in the next sending window.')}
              disabled={!confirmStart || busy !== null}
              className={`${button} bg-emerald-600 hover:bg-emerald-500 text-white`}
            >
              {busy === 'start' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
              Start sending
            </button>
          </div>
        ) : (
          <p className="text-xs text-slate-400">A sales manager or admin starts the campaign.</p>
        ))}

      <div className="flex flex-wrap gap-2">
        {status === 'RUNNING' && (
          <button
            onClick={() => run('pause', () => emailCampaignApi.pause(campaign.id), 'Paused. No more emails go out until it is resumed.')}
            disabled={busy !== null}
            className={`${button} bg-amber-600 hover:bg-amber-500 text-white`}
          >
            {busy === 'pause' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Pause className="w-3.5 h-3.5" />}
            Pause
          </button>
        )}
        {status === 'PAUSED' && canDecide && (
          <button
            onClick={() => run('resume', () => emailCampaignApi.resume(campaign.id), 'Resumed. Sending continues in the next window.')}
            disabled={busy !== null}
            className={`${button} bg-emerald-600 hover:bg-emerald-500 text-white`}
          >
            {busy === 'resume' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
            Resume
          </button>
        )}
        {(status === 'APPROVED' || status === 'RUNNING' || status === 'PAUSED') && canDecide && (
          <button
            onClick={() => {
              if (window.confirm('Cancel this campaign for good? No further email of any step will be sent.')) {
                void run('cancel', () => emailCampaignApi.cancel(campaign.id), 'Campaign cancelled. Nothing more will be sent.');
              }
            }}
            disabled={busy !== null}
            className={`${button} bg-slate-800 hover:bg-slate-700 border border-slate-700 text-rose-300`}
          >
            {busy === 'cancel' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <XCircle className="w-3.5 h-3.5" />}
            Cancel campaign
          </button>
        )}
      </div>
    </section>
  );
}

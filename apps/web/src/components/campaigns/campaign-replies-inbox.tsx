'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, Archive, Check, Inbox, Loader2, RotateCcw, Save, Send, Sparkles, Undo2 } from 'lucide-react';
import type { CampaignReplyDetailDto, CampaignReplyListDto, CampaignReplyStatus } from '@leadmate/shared';
import { ANSWER_STATUS_LABELS, REPLY_TOPIC_LABELS, campaignReplyApi } from '@/lib/campaign-reply-api';

const button =
  'px-3 py-1.5 text-xs font-semibold rounded-lg flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed';
const quiet = `${button} bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200`;
const input = 'w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-sm text-white disabled:opacity-60';

const FILTERS: { key: CampaignReplyStatus | 'ALL'; label: string }[] = [
  { key: 'OPEN', label: 'To answer' },
  { key: 'ANSWERED', label: 'Answered' },
  { key: 'CLOSED', label: 'Closed' },
  { key: 'ALL', label: 'All' }
];

const KIND_LABELS: Record<string, string> = {
  OUR_EMAIL: 'We wrote (campaign)',
  REPLY: 'They wrote',
  AUTO_REPLY: 'Automatic answer',
  OUR_ANSWER: 'We answered'
};

const when = (value: string | Date) => new Date(value).toLocaleString();

export function ReplyTopic({ topic, isAutoReply }: { topic: string | null; isAutoReply: boolean }) {
  const hot = topic === 'INTERESTED' || topic === 'ORDER_INTENT' || topic === 'PRICE_REQUEST';
  return (
    <span
      className={`px-1.5 py-0.5 rounded text-[11px] border ${
        hot ? 'border-emerald-500/40 text-emerald-300' : topic === 'UNSUBSCRIBE' ? 'border-rose-500/40 text-rose-300' : 'border-slate-700 text-slate-300'
      }`}
    >
      {isAutoReply ? 'Automatic answer' : REPLY_TOPIC_LABELS[topic ?? 'UNCLASSIFIED'] ?? topic}
    </span>
  );
}

/** One reply: the conversation, the draft, and the approval of the exact text. */
export function ReplyDetail({ reply, onChange }: { reply: CampaignReplyDetailDto; onChange: (reply: CampaignReplyDetailDto) => void }) {
  const { answer } = reply;
  const [subject, setSubject] = useState(answer?.subject ?? '');
  const [body, setBody] = useState(answer?.body ?? '');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const editable = !reply.cannotAnswerReason && (!answer || answer.status === 'DRAFT' || answer.status === 'FAILED');
  const changed = subject !== (answer?.subject ?? '') || body !== (answer?.body ?? '');
  const text = { subject: subject.trim() || `Re: ${reply.subject ?? 'your email'}`, body };

  const run = async (name: string, call: () => Promise<CampaignReplyDetailDto>) => {
    setBusy(name);
    setError(null);
    try {
      const next = await call();
      setSubject(next.answer?.subject ?? '');
      setBody(next.answer?.body ?? '');
      setConfirmed(false);
      onChange(next);
    } catch (err: any) {
      setError(err?.message || 'The action failed');
    } finally {
      setBusy(null);
    }
  };

  const writeDraft = () => {
    if ((changed || answer) && body.trim() && !window.confirm('Replace the text below with a new AI draft?')) return;
    void run('draft', () => campaignReplyApi.draft(reply.id));
  };
  const icon = (name: string, Icon: React.ElementType) =>
    busy === name ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Icon className="w-3.5 h-3.5" />;

  return (
    <article className="p-5 rounded-xl bg-slate-950/60 border border-slate-800 space-y-4" aria-label={`Reply from ${reply.businessName}`}>
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-white">
            <Link href={`/leads/${reply.leadId}`} className="hover:text-purple-300">
              {reply.businessName}
            </Link>
          </h2>
          <p className="text-xs text-slate-400">
            {reply.fromEmail} · {reply.city}, {reply.country} ·{' '}
            <Link href={`/campaigns/${reply.campaignId}`} className="underline hover:text-purple-300">
              {reply.campaignName}
            </Link>
          </p>
        </div>
        <div className="flex items-center gap-2">
          <ReplyTopic topic={reply.classification} isAutoReply={reply.isAutoReply} />
          {reply.status === 'CLOSED' ? (
            <button className={quiet} disabled={busy !== null} onClick={() => run('reopen', () => campaignReplyApi.reopen(reply.id))}>
              {icon('reopen', RotateCcw)} Reopen
            </button>
          ) : (
            <button className={quiet} disabled={busy !== null} onClick={() => run('close', () => campaignReplyApi.close(reply.id))}>
              {icon('close', Archive)} No answer needed
            </button>
          )}
        </div>
      </header>

      <ol className="space-y-2">
        {reply.conversation.map((m, i) => (
          <li
            key={i}
            className={`p-3 rounded-lg border text-xs ${
              m.kind === 'REPLY' ? 'bg-purple-500/10 border-purple-500/30 mr-6' : m.kind === 'AUTO_REPLY' ? 'border-slate-800 mr-6' : 'bg-slate-900/70 border-slate-800 ml-6'
            }`}
          >
            <p className="text-[11px] text-slate-400">
              {KIND_LABELS[m.kind]} · {when(m.at)}
            </p>
            {m.subject && <p className="font-semibold text-slate-200">{m.subject}</p>}
            <p className="whitespace-pre-wrap break-words text-slate-200">{m.body}</p>
          </li>
        ))}
      </ol>

      {reply.cannotAnswerReason && (
        <p className="p-3 rounded-lg text-xs border bg-amber-500/10 border-amber-500/30 text-amber-200">{reply.cannotAnswerReason}</p>
      )}
      {error && (
        <p role="alert" className="p-3 rounded-lg text-xs border bg-rose-500/10 border-rose-500/30 text-rose-200">
          {error}
        </p>
      )}

      {(editable || answer) && (
        <section className="space-y-3 border-t border-slate-800 pt-4" aria-label="Our answer">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-slate-300">
              <strong className="text-white">Our answer</strong> to {answer?.toEmail ?? reply.fromEmail}
              {answer && (
                <>
                  {' '}
                  · {ANSWER_STATUS_LABELS[answer.status]}
                  {answer.source === 'AI' && ' · written by AI'}
                  {answer.sentAt && ` · ${when(answer.sentAt)}`}
                  {answer.approvedByName && ` · approved by ${answer.approvedByName}`}
                </>
              )}
            </p>
            {editable && (
              <button className={`${button} bg-purple-600 hover:bg-purple-500 text-white`} disabled={busy !== null} onClick={writeDraft}>
                {icon('draft', Sparkles)} {answer ? 'Write again with AI' : 'Write a draft with AI'}
              </button>
            )}
          </div>

          {answer?.safeError && <p className="text-xs text-amber-300">{answer.safeError}</p>}
          {editable && answer && answer.warnings.length > 0 && (
            <ul className="p-3 rounded-lg text-xs border bg-amber-500/10 border-amber-500/30 text-amber-200 space-y-1" aria-label="Check before sending">
              {answer.warnings.map((w) => (
                <li key={w} className="flex gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" /> {w}
                </li>
              ))}
            </ul>
          )}

          {editable ? (
            <>
              <label className="block text-xs text-slate-300 space-y-1">
                <span>Subject</span>
                <input className={input} value={subject} maxLength={200} placeholder={`Re: ${reply.subject ?? ''}`} onChange={(e) => { setSubject(e.target.value); setConfirmed(false); }} />
              </label>
              <label className="block text-xs text-slate-300 space-y-1">
                <span>Text</span>
                <textarea className={input} rows={9} value={body} maxLength={10_000} onChange={(e) => { setBody(e.target.value); setConfirmed(false); }} />
              </label>
              <p className="text-[11px] text-slate-500">Your company footer and an unsubscribe link are added when it is sent.</p>
              <label className="flex items-start gap-2 text-xs text-slate-200">
                <input type="checkbox" checked={confirmed} disabled={!body.trim()} onChange={(e) => setConfirmed(e.target.checked)} />
                <span>I read this text and want it sent to {reply.fromEmail}.</span>
              </label>
              <div className="flex flex-wrap gap-2">
                <button
                  className={`${button} bg-emerald-600 hover:bg-emerald-500 text-white`}
                  disabled={!confirmed || !body.trim() || busy !== null}
                  onClick={() => run('approve', () => campaignReplyApi.approve(reply.id, text))}
                >
                  {icon('approve', Send)} Approve and send
                </button>
                <button className={quiet} disabled={!changed || !body.trim() || busy !== null} onClick={() => run('save', () => campaignReplyApi.save(reply.id, text))}>
                  {icon('save', Save)} Save draft
                </button>
              </div>
            </>
          ) : (
            answer &&
            answer.status !== 'SENT' && (
              <div className="space-y-2">
                <p className="font-semibold text-xs text-slate-200">{answer.subject}</p>
                <p className="whitespace-pre-wrap text-xs text-slate-200">{answer.body}</p>
                {answer.status === 'APPROVED' && (
                  <button className={quiet} disabled={busy !== null} onClick={() => run('withdraw', () => campaignReplyApi.withdraw(reply.id))}>
                    {icon('withdraw', Undo2)} Take back and edit
                  </button>
                )}
              </div>
            )
          )}
        </section>
      )}
    </article>
  );
}

/** Replies to all email campaigns, newest first. */
export function CampaignRepliesInbox({ initial }: { initial?: CampaignReplyListDto }) {
  const [filter, setFilter] = useState<CampaignReplyStatus | 'ALL'>('OPEN');
  const [page, setPage] = useState(1);
  const [list, setList] = useState<CampaignReplyListDto | null>(initial ?? null);
  const [selected, setSelected] = useState<CampaignReplyDetailDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const wanted = useRef<string | null>(null);

  const load = useCallback(async () => {
    try {
      setList(await campaignReplyApi.list(filter, page));
      setError(null);
    } catch (err: any) {
      setError(err?.message || 'Could not load the replies');
    }
  }, [filter, page]);

  useEffect(() => {
    void load();
  }, [load]);

  const open = async (id: string) => {
    wanted.current = id;
    try {
      const detail = await campaignReplyApi.get(id);
      if (wanted.current === id) setSelected(detail); // a later click wins
    } catch (err: any) {
      setError(err?.message || 'Could not open the reply');
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-xs text-slate-400 max-w-3xl">
        Replies from the reply mailbox appear here within about 10 minutes. AI can write a draft; nothing is sent until you read
        and approve the text. People who ask us to stop are put on the suppression list automatically.
      </p>
      <div role="tablist" aria-label="Reply status" className="flex flex-wrap gap-1 text-xs">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            role="tab"
            aria-selected={filter === f.key}
            onClick={() => {
              setFilter(f.key);
              setPage(1);
            }}
            className={`px-2.5 py-1 rounded-md border ${filter === f.key ? 'bg-purple-600/30 border-purple-500 text-white' : 'border-slate-800 text-slate-400'}`}
          >
            {f.label}
            {list && f.key !== 'ALL' ? ` (${list.counts[f.key]})` : ''}
          </button>
        ))}
      </div>
      {error && (
        <p role="alert" className="p-3 rounded-lg text-xs border bg-rose-500/10 border-rose-500/30 text-rose-200">
          {error}
        </p>
      )}

      {!list ? (
        !error && (
          <p className="py-10 text-center text-sm text-slate-400">
            <Loader2 className="w-5 h-5 animate-spin inline mr-2" /> Loading replies...
          </p>
        )
      ) : (
        <div className="grid lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-4 items-start">
          {list.replies.length === 0 ? (
            <div className="py-14 text-center border border-dashed border-slate-800 rounded-xl space-y-2">
              <Inbox className="w-10 h-10 mx-auto text-slate-600" />
              <p className="text-sm text-slate-400">{filter === 'OPEN' ? 'No replies are waiting for an answer.' : 'No replies here.'}</p>
            </div>
          ) : (
            <div className="space-y-2">
              <ul className="divide-y divide-slate-800/60 border border-slate-800 rounded-xl overflow-hidden">
                {list.replies.map((r) => (
                  <li key={r.id}>
                    <button
                      onClick={() => void open(r.id)}
                      aria-current={selected?.id === r.id}
                      className={`w-full text-left px-4 py-3 space-y-1 hover:bg-slate-900/60 ${selected?.id === r.id ? 'bg-slate-900' : ''}`}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-white truncate">{r.businessName}</span>
                        <span className="text-[11px] text-slate-500 shrink-0">{when(r.receivedAt)}</span>
                      </span>
                      <span className="block text-xs text-slate-400 line-clamp-2">{r.snippet || '(no text)'}</span>
                      <span className="flex flex-wrap items-center gap-2">
                        <ReplyTopic topic={r.classification} isAutoReply={r.isAutoReply} />
                        <span className="text-[11px] text-slate-500 truncate">{r.campaignName}</span>
                        {r.answerStatus && (
                          <span className="text-[11px] text-slate-300 inline-flex items-center gap-1">
                            {r.answerStatus === 'SENT' && <Check className="w-3 h-3 text-emerald-400" />}
                            {ANSWER_STATUS_LABELS[r.answerStatus]}
                          </span>
                        )}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {list.totalPages > 1 && (
                <div className="flex items-center gap-2 text-xs text-slate-400">
                  <button className={quiet} disabled={page <= 1} onClick={() => setPage(page - 1)}>
                    Newer
                  </button>
                  Page {list.page} of {list.totalPages}
                  <button className={quiet} disabled={page >= list.totalPages} onClick={() => setPage(page + 1)}>
                    Older
                  </button>
                </div>
              )}
            </div>
          )}
          {selected ? (
            <ReplyDetail
              key={selected.id}
              reply={selected}
              onChange={(next) => {
                setSelected(next);
                void load();
              }}
            />
          ) : (
            list.replies.length > 0 && <p className="py-10 text-center text-sm text-slate-500">Choose a reply to read it.</p>
          )}
        </div>
      )}
    </div>
  );
}

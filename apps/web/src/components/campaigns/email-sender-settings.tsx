'use client';

/** Add, test and switch off the addresses campaigns are sent from. */
import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Loader2, Mail, Plus } from 'lucide-react';
import type { EmailSenderDto, EmailSenderListDto } from '@leadmate/shared';
import { ApiClientError } from '@/lib/api-client';
import { bnNumber, errorBn } from '@/lib/easy-email';
import { emailSenderApi } from '@/lib/saved-list-api';

const input = 'w-full px-4 py-3 text-base bg-slate-900 border border-slate-600 rounded-xl text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-indigo-400';
const button = 'px-4 py-2.5 rounded-xl text-base inline-flex items-center gap-2 disabled:opacity-40';
const waiting = (s: Pick<EmailSenderDto, 'testStatus'>) => s.testStatus === 'REQUESTED' || s.testStatus === 'SENDING';

function senderErrorBn(err: unknown): string {
  const text = err instanceof ApiClientError ? `${err.message} ${Object.values(err.fields ?? {}).join(' ')}` : '';
  if (/own domain/i.test(text)) return 'Gmail বা Yahoo চলবে না। নিজেদের domain-এর mail দিন, যেমন sales@your-domain.com।';
  if (/full email address/i.test(text)) return 'Email ঠিকানাটা ঠিক নেই। পুরো ঠিকানা লিখুন, যেমন sales@your-domain.com।';
  if (/added before|main address/i.test(text)) return 'এই mail আগে থেকেই আছে।';
  if (/too many test/i.test(text)) return 'এক ঘণ্টায় অনেকবার test করা হয়েছে। একটু পরে আবার চেষ্টা করুন।';
  return errorBn(err);
}

/** The state of an address in one line. */
export function senderStateBn(s: EmailSenderDto): { text: string; tone: string } {
  if (!s.isActive) return { text: 'বন্ধ আছে', tone: 'text-slate-400' };
  if (waiting(s)) return { text: 'Test email যাচ্ছে, এক-দুই মিনিট লাগতে পারে', tone: 'text-sky-300' };
  if (s.testStatus === 'FAILED') {
    return /refused|rejected/i.test(s.testError ?? '')
      ? { text: 'Amazon SES এই mail থেকে পাঠাতে দেয়নি। এর domain-টা SES-এ verify করা আছে কি না দেখুন, তারপর আবার test করুন।', tone: 'text-rose-300' }
      : { text: `Test হয়নি: ${s.testError ?? ''}`, tone: 'text-rose-300' };
  }
  if (s.usable) return { text: `চালু আছে, এখান থেকে email পাঠানো যাবে`, tone: 'text-emerald-300' };
  return { text: 'আগে একবার test করুন', tone: 'text-amber-200' };
}

export function EmailSenderSettings({ initial }: { initial?: EmailSenderListDto }) {
  const [data, setData] = useState<EmailSenderListDto | null>(initial ?? null);
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [dailyLimit, setDailyLimit] = useState(200);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => emailSenderApi.list().then(setData), []);
  useEffect(() => {
    if (!initial) load().catch((err) => setError(senderErrorBn(err)));
  }, [initial, load]);

  // The worker sends the test: look again until it is done.
  const anyWaiting = data?.senders.some(waiting) ?? false;
  useEffect(() => {
    if (!anyWaiting) return;
    const timer = setInterval(() => void load().catch(() => undefined), 5000);
    return () => clearInterval(timer);
  }, [anyWaiting, load]);

  async function run(task: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await task();
      await load();
    } catch (err) {
      setError(senderErrorBn(err));
    } finally {
      setBusy(false);
    }
  }

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const sender = await emailSenderApi.create({ email, displayName, dailyLimit });
      setEmail('');
      setDisplayName('');
      await emailSenderApi.test(sender.id);
    });
  };

  return (
    <div lang="bn" className="max-w-3xl space-y-6">
      <div className="flex items-center gap-3">
        <Mail className="w-8 h-8 text-indigo-400" />
        <div>
          <h1 className="text-2xl font-bold text-white">আমাদের Email</h1>
          <p className="text-base text-slate-400">যেসব mail থেকে customer-কে email পাঠাবেন।</p>
        </div>
      </div>

      <form onSubmit={add} className="p-5 rounded-2xl bg-slate-950/60 border border-slate-800 space-y-4">
        <h2 className="text-lg font-semibold text-white">নতুন mail যোগ করুন</h2>
        <label className="block text-base text-slate-200 space-y-2">
          <span>Email ঠিকানা</span>
          <input type="email" required className={input} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="sales@your-domain.com" />
        </label>
        <label className="block text-base text-slate-200 space-y-2">
          <span>Customer কোন নাম দেখবেন? (না দিলেও হবে)</span>
          <input className={input} maxLength={80} value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="যেমন: StoreMate Sales" />
        </label>
        <label className="block text-base text-slate-200 space-y-2">
          <span>এই mail থেকে দিনে সর্বোচ্চ কতটা?</span>
          <select className={input} value={dailyLimit} onChange={(e) => setDailyLimit(Number(e.target.value))}>
            {[50, 100, 200, 500, 1000, 2000].map((n) => (
              <option key={n} value={n}>
                {bnNumber(n)}
              </option>
            ))}
          </select>
        </label>
        <p className="text-sm text-slate-400">
          Mail-এর domain-টা আগে Amazon SES-এ verify করা থাকতে হবে। যোগ করলে আপনার login email-এ একটা test email যাবে; সেটা ঠিকমতো গেলেই mail-টা চালু হবে। নতুন mail থেকে প্রথম সপ্তাহে দিনে ৫০টার বেশি যায় না।
        </p>
        <button type="submit" disabled={busy || !email.trim()} className={`${button} bg-indigo-600 hover:bg-indigo-500 font-semibold text-white`}>
          {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : <Plus className="w-5 h-5" />} যোগ করে test করুন
        </button>
      </form>

      {error && <p role="alert" className="p-4 rounded-xl bg-rose-950/50 border border-rose-800 text-base text-rose-100">{error}</p>}
      {!data && !error && <Loader2 className="w-6 h-6 text-indigo-400 animate-spin" />}

      {data && (
        <ul className="space-y-3">
          <li className="p-4 rounded-xl bg-slate-950/60 border border-slate-800">
            <p className="text-lg font-semibold text-white break-words">{data.mainEmail ?? 'মূল mail'}</p>
            <p className="text-base text-emerald-300 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4" /> মূল mail: অন্য কোনোটা না বাছলে এখান থেকেই যায়
            </p>
          </li>
          {data.senders.map((s) => {
            const state = senderStateBn(s);
            return (
              <li key={s.id} className="flex flex-wrap items-center gap-3 p-4 rounded-xl bg-slate-950/60 border border-slate-800">
                <div className="min-w-0 flex-1">
                  <p className="text-lg font-semibold text-white break-words">
                    {s.email}
                    {s.displayName && <span className="font-normal text-slate-400"> ({s.displayName})</span>}
                  </p>
                  <p className={`text-base ${state.tone}`}>{state.text}</p>
                  <p className="text-sm text-slate-400">দিনে সর্বোচ্চ {bnNumber(s.dailyLimit)}টা</p>
                </div>
                {s.isActive && (
                  <button type="button" disabled={busy || waiting(s)} onClick={() => run(() => emailSenderApi.test(s.id))} className={`${button} bg-slate-800 hover:bg-slate-700 text-slate-200`}>
                    {waiting(s) && <Loader2 className="w-4 h-4 animate-spin" />} Test করুন
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (s.isActive && !window.confirm('এই mail বন্ধ করলে এখান থেকে চলতে থাকা campaign থেমে যাবে। বন্ধ করবেন?')) return;
                    void run(() => emailSenderApi.update(s.id, { isActive: !s.isActive }));
                  }}
                  className={`${button} bg-slate-800 hover:bg-slate-700 text-slate-200`}
                >
                  {s.isActive ? 'বন্ধ করুন' : 'চালু করুন'}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

'use client';

/**
 * Three steps in plain Bangla: 1. the list, 2. the email, 3. look and send.
 * One person still approves the whole campaign: the send button approves exactly
 * what is on the screen (review hash) and starts it.
 */
import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { AlertCircle, ArrowLeft, ArrowRight, CheckCircle2, FileUp, Loader2, Send } from 'lucide-react';
import { findEmails, splitContactList, type ContactListSummaryDto, type EmailCampaignFileDto, type EmailSenderListDto } from '@leadmate/shared';
import { contactListApi, emailSenderApi } from '@/lib/saved-list-api';
import { PdfPicker } from '@/components/campaigns/pdf-picker';
import { CountrySelect } from '@/components/country-select';
import { AiDraftPanel, EMPTY_AI_DRAFT, type AiDraftState } from './ai-draft-panel';
import {
  BLOCK_REASON_BN,
  DEFAULT_REMINDER,
  EASY_BASIS_OPTIONS,
  EASY_LIST_MAX_BYTES,
  EASY_LIST_MAX_ROWS,
  EASY_TEMPLATES,
  REJECT_REASON_BN,
  approveAndStart,
  bnNumber,
  buildCampaignForm,
  countryLabel,
  createSavedList,
  errorBn,
  nextOpeningBn,
  prepareCampaign,
  processList,
  readListFile,
  sendTimes,
  sendableToResult,
  unfilledParts,
  type EasyBasis,
  type EasyEmail,
  type EasyList,
  type ListResult,
  type ReadyToSend
} from '@/lib/easy-email';

const card = 'p-5 md:p-6 rounded-2xl bg-slate-950/60 border border-slate-800 space-y-5';
const input =
  'w-full px-4 py-3 text-base bg-slate-900 border border-slate-600 rounded-xl text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-indigo-400';
const question = 'block text-base font-semibold text-slate-100 mb-2';
const primary =
  'px-6 py-3 text-base font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 disabled:cursor-not-allowed rounded-xl inline-flex items-center justify-center gap-2';
const secondary =
  'px-5 py-3 text-base text-slate-200 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 rounded-xl inline-flex items-center justify-center gap-2';
const choice = (active: boolean) =>
  `flex items-start gap-3 p-3.5 rounded-xl border cursor-pointer text-base ${active ? 'border-indigo-400 bg-indigo-950/40 text-white' : 'border-slate-700 bg-slate-900 text-slate-200 hover:border-slate-500'}`;

const STEPS = ['কাদের পাঠাবেন', 'কী লিখবেন', 'দেখে পাঠান'];

export function StepBar({ step }: { step: number }) {
  return (
    <ol className="flex items-center gap-2 md:gap-4" aria-label="ধাপ">
      {STEPS.map((label, i) => {
        const n = i + 1;
        return (
          <li key={label} aria-current={n === step ? 'step' : undefined} className={`flex items-center gap-2 ${n === step ? 'text-white' : 'text-slate-400'}`}>
            <span className={`w-8 h-8 shrink-0 rounded-full flex items-center justify-center text-sm font-bold ${n < step ? 'bg-emerald-600 text-white' : n === step ? 'bg-indigo-600 text-white' : 'bg-slate-800'}`}>
              {n < step ? '✓' : bnNumber(n)}
            </span>
            <span className={`text-sm md:text-base ${n === step ? 'font-semibold' : 'hidden sm:inline'}`}>{label}</span>
          </li>
        );
      })}
    </ol>
  );
}

function Problem({ text }: { text: string }) {
  return (
    <p role="alert" className="flex items-start gap-2 p-4 rounded-xl bg-rose-950/50 border border-rose-800 text-base text-rose-100">
      <AlertCircle className="w-5 h-5 mt-0.5 shrink-0" /> {text}
    </p>
  );
}

export function ListSummary(props: { result: ListResult; countries: string[]; onCountries: (codes: string[]) => void }) {
  const { result, countries } = props;
  return (
    <div className="space-y-4" data-testid="list-summary">
      <p className="text-lg text-white">
        <strong className="text-emerald-300">{bnNumber(result.leadIds.length || result.added + result.existing)} জনকে</strong> email পাঠানো যাবে।
      </p>
      <ul className="text-base text-slate-300 space-y-1">
        <li>List-এ ছিল: {bnNumber(result.rows)}</li>
        <li>নতুন: {bnNumber(result.added)}</li>
        {result.existing > 0 && <li>আগে থেকেই app-এ আছে: {bnNumber(result.existing)}</li>}
        {result.skipped.map((s) => (
          <li key={s.reason} className="text-amber-200">
            বাদ যাবে {bnNumber(s.rows)}টি: {REJECT_REASON_BN[s.reason] ?? s.reason}
          </li>
        ))}
      </ul>
      {result.countries.length > 0 && (
        <fieldset className="space-y-2">
          <legend className={question}>কোন কোন দেশে পাঠাবেন?</legend>
          {result.countries.map((c) => (
            <label key={c.country} className="flex items-center gap-3 text-base text-slate-200">
              <input
                type="checkbox"
                className="w-5 h-5"
                checked={countries.includes(c.country)}
                onChange={(e) =>
                  props.onCountries(
                    result.countries.map((x) => x.country).filter((code) => (code === c.country ? e.target.checked : countries.includes(code)))
                  )
                }
              />
              {countryLabel(c.country)}: {bnNumber(c.contacts)} জন
            </label>
          ))}
        </fieldset>
      )}
    </div>
  );
}

/** Which of our addresses the emails come from. Only tested addresses can be chosen. */
export function SenderSelect(props: { senders: EmailSenderListDto | null; value: string; onChange: (id: string) => void }) {
  const usable = props.senders?.senders.filter((s) => s.usable) ?? [];
  const main = props.senders?.mainEmail;
  return (
    <div>
      <label htmlFor="easy-sender" className={question}>
        কোন mail থেকে যাবে?
      </label>
      <select id="easy-sender" className={input} value={props.value} onChange={(e) => props.onChange(e.target.value)}>
        <option value="">{main ? `${main} (মূল mail)` : 'মূল mail'}</option>
        {usable.map((s) => (
          <option key={s.id} value={s.id}>
            {s.email}
            {s.displayName ? ` (${s.displayName})` : ''}
          </option>
        ))}
      </select>
      <p className="text-sm text-slate-400 mt-1">নতুন mail যোগ করতে: Settings → আমাদের Email। Customer উত্তর দিলে তা এখনকার inbox-এই আসবে।</p>
    </div>
  );
}

export function EasyEmailWizard({ canSend }: { canSend: boolean }) {
  const [step, setStep] = useState(1);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const working = useRef(false);

  // Step 1
  const [fileText, setFileText] = useState('');
  const [fileName, setFileName] = useState('');
  const [pasted, setPasted] = useState('');
  const [defaultCountry, setDefaultCountry] = useState('');
  const [basis, setBasis] = useState<EasyBasis | ''>('');
  const [checked, setChecked] = useState<ListResult | null>(null);
  const [countries, setCountries] = useState<string[]>([]);
  /** Saved lists to choose from, the chosen one, and the one this file is being saved as. */
  const [savedLists, setSavedLists] = useState<ContactListSummaryDto[]>([]);
  const [chosenList, setChosenList] = useState('');
  const [savedListId, setSavedListId] = useState<string | null>(null);
  // Step 2
  const [senders, setSenders] = useState<EmailSenderListDto | null>(null);
  const [senderId, setSenderId] = useState('');
  const [ai, setAi] = useState<AiDraftState>(EMPTY_AI_DRAFT);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [pdf, setPdf] = useState<EmailCampaignFileDto | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [withReminder, setWithReminder] = useState(false);
  const [reminder, setReminder] = useState(DEFAULT_REMINDER);
  const [when, setWhen] = useState<EasyEmail['when']>('OFFICE_HOURS');
  const [perDay, setPerDay] = useState(50);
  // Step 3
  const [savedIds, setSavedIds] = useState<string[] | null>(null);
  const [campaignId, setCampaignId] = useState<string | null>(null);
  const [ready, setReady] = useState<ReadyToSend | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [sent, setSent] = useState(false);

  // Each step starts at the top of the page.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [step, sent]);

  useEffect(() => {
    contactListApi.list().then(setSavedLists).catch(() => setSavedLists([]));
    emailSenderApi.list().then(setSenders).catch(() => setSenders(null));
    // /send?list=<id>: "send to this Excel again".
    const wanted = new URLSearchParams(window.location.search).get('list');
    if (wanted) chooseSavedList(wanted);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const text = fileText || findEmails(pasted).join('\n');

  /** Any change to the list means it must be checked again, and belongs to a new campaign. */
  function listChanged() {
    setChecked(null);
    setSavedIds(null);
    setSavedListId(null);
    setCampaignId(null);
    setReady(null);
    setError(null);
  }

  /** A saved Excel needs no new check: bounced and opted-out addresses are already left out. */
  function chooseSavedList(id: string) {
    listChanged();
    setChosenList(id);
    setFileText('');
    setFileName('');
    setPasted('');
    if (!id) return;
    void run(async () => {
      try {
        const list = await contactListApi.sendable(id);
        const result = sendableToResult(list);
        setBasis(list.lawfulBasis as EasyBasis);
        setSavedIds(list.leadIds);
        setCountries(result.countries.map((c) => c.country));
        setChecked(result);
      } catch (err) {
        setChosenList('');
        throw err;
      }
    });
  }

  async function run(task: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (err) {
      setError(errorBn(err));
    } finally {
      working.current = false;
      setBusy(false);
      setProgress(null);
    }
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    listChanged();
    setFileText('');
    setFileName('');
    if (/\.(xls|xlsm|xlsb|numbers|ods)$/i.test(file.name)) {
      setError('এই ধরনের file পড়া যায় না। Excel-এ খুলে File → Save As → "Excel Workbook (.xlsx)" বেছে save করুন, তারপর সেই file-টা দিন।');
      return;
    }
    if (file.size > EASY_LIST_MAX_BYTES) {
      setError('File-টা অনেক বড় (৫ MB-এর বেশি)। ভাগ করে দিন।');
      return;
    }
    let content: string;
    try {
      content = await readListFile(file);
    } catch {
      setError('File-টা খোলা যায়নি। Password দেওয়া থাকলে তুলে দিন, অথবা Excel-এ খুলে আবার save করে দিন।');
      return;
    }
    if (!content.trim()) {
      setError('File-টা খালি। যে file-এ email আছে সেটা দিন।');
      return;
    }
    setFileText(content);
    setFileName(file.name);
  }

  const list = (): EasyList => ({
    text,
    defaultCountry,
    basis: basis as EasyBasis,
    sourceNote: `${fileName || 'Pasted list'}: ${EASY_BASIS_OPTIONS.find((o) => o.value === basis)?.label ?? ''}`.slice(0, 300)
  });
  const showProgress = (done: number, total: number) => setProgress({ done, total });

  const checkList = () =>
    run(async () => {
      const { rows } = splitContactList(text, 100);
      if (rows > EASY_LIST_MAX_ROWS) {
        setError(`একবারে সর্বোচ্চ ${bnNumber(EASY_LIST_MAX_ROWS)} জন দেওয়া যায়। এই list-এ আছে ${bnNumber(rows)}। ভাগ করে দিন।`);
        return;
      }
      const result = await processList(list(), false, showProgress);
      setChecked(result);
      setCountries(result.countries.map((c) => c.country));
    });

  const missing = unfilledParts(subject, body, withReminder ? reminder : '');
  const pdfMissing = !pdf && /\{\{\s*pdf_link/i.test(subject + body + (withReminder ? reminder : ''));
  const usesName = /\{\{\s*business_name/.test(subject + body + (withReminder ? reminder : ''));

  /** The text is something the person typed or changed, not an untouched sample or AI draft. */
  const hasOwnText =
    Boolean(subject || body) &&
    !EASY_TEMPLATES.some((x) => x.subject === subject && x.body === body) &&
    !(ai.draft?.subject === subject && ai.draft.body === body);

  const prepare = () =>
    run(async () => {
      let ids = savedIds;
      if (!ids) {
        let listId = savedListId;
        if (!listId) {
          listId = await createSavedList(list(), fileName, new Date());
          setSavedListId(listId);
        }
        ids = (await processList(list(), true, showProgress, listId)).leadIds;
        setSavedIds(ids);
      }
      const email: EasyEmail = { productId: ai.productId || null, demoLibraryItemId: ai.demoId || null, subject, body, reminder: withReminder ? reminder : null, fileId: pdf?.id ?? null, senderId: senderId || null, when, perDay };
      const form = buildCampaignForm(email, countries, basis as EasyBasis, new Date());
      setReady(await prepareCampaign(campaignId, form, ids, setCampaignId));
      setConfirmed(false);
      setStep(3);
    });

  const send = () =>
    run(async () => {
      if (!ready) return;
      await approveAndStart(ready.campaign.id, ready.review.reviewHash);
      setSent(true);
    });

  const opening = ready && nextOpeningBn(ready.campaign, new Date());
  const officeOpening = nextOpeningBn(sendTimes('OFFICE_HOURS', countries), new Date());

  if (sent && ready) {
    return (
      <div lang="bn" className="max-w-2xl mx-auto text-center p-8 rounded-2xl bg-emerald-950/30 border border-emerald-800 space-y-4">
        <CheckCircle2 className="w-14 h-14 text-emerald-400 mx-auto" />
        <h1 className="text-2xl font-bold text-white">{opening ? 'সব ঠিক আছে, email অপেক্ষায় আছে' : 'পাঠানো শুরু হয়েছে'}</h1>
        <p className="text-base text-slate-200">
          {bnNumber(ready.review.counts.ready)} জনের কাছে email যাবে, একটু একটু করে।{' '}
          {opening ? `এখন তাদের অফিস বন্ধ। প্রথম email যাবে ${opening} থেকে। আপনাকে আর কিছু করতে হবে না।` : 'কয়েক মিনিটের মধ্যে প্রথম email যাবে।'}
        </p>
        <div className="flex flex-wrap justify-center gap-3">
          <Link href={`/campaigns/${ready.campaign.id}`} className={primary}>
            কত গেল দেখুন
          </Link>
          <Link href="/dashboard" className={secondary}>
            প্রথম page
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div lang="bn" className="max-w-3xl mx-auto space-y-6">
      <h1 className="text-2xl font-bold text-white">ইমেইল পাঠান</h1>
      <StepBar step={step} />

      {step === 1 && (
        <section className={card}>
          {(savedLists.length > 0 || chosenList) && (
            <div>
              <label htmlFor="easy-saved-list" className={question}>
                আগের Excel থেকে পাঠাবেন?
              </label>
              <select id="easy-saved-list" className={input} value={chosenList} disabled={busy} onChange={(e) => chooseSavedList(e.target.value)}>
                <option value="">না, নতুন list দেব</option>
                {savedLists.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name} ({bnNumber(l.rows)} জন)
                  </option>
                ))}
              </select>
              {chosenList && <p className="text-sm text-slate-400 mt-1">যাদের email ফেরত এসেছে বা যারা আর email চান না, তারা নিজে থেকেই বাদ।</p>}
            </div>
          )}
          {!chosenList && (
          <>
          <div>
            <p className={question}>কাদের পাঠাবেন? Email-এর list দিন</p>
            <label className="flex flex-col items-center gap-2 p-8 rounded-xl border-2 border-dashed border-slate-600 hover:border-indigo-400 cursor-pointer text-center focus-within:border-indigo-400">
              <FileUp className="w-9 h-9 text-indigo-400" />
              <span className="text-lg font-semibold text-white">{fileName || 'Excel বা CSV file বাছতে এখানে চাপুন'}</span>
              <span className="text-sm text-slate-400">
                {fileName ? 'অন্য file দিতে আবার চাপুন' : 'শুধু email থাকলেও হবে। নাম আর দেশের column থাকলে আরও ভালো।'}
              </span>
              <input id="easy-file" type="file" accept=".csv,.txt,text/csv,text/plain,.xlsx,.xls" onChange={onFile} disabled={busy} className="sr-only" />
            </label>
          </div>

          {!fileText && (
            <div>
              <label htmlFor="easy-paste" className="block text-base text-slate-300 mb-2">
                অথবা email গুলো এখানে paste করুন
              </label>
              <textarea
                id="easy-paste"
                rows={4}
                className={input}
                value={pasted}
                disabled={busy}
                onChange={(e) => {
                  setPasted(e.target.value);
                  listChanged();
                }}
                placeholder={'info@shop-one.com\nsales@shop-two.com'}
              />
              {pasted.trim() && <p className="text-sm text-slate-400 mt-1">{bnNumber(findEmails(pasted).length)}টি email পাওয়া গেছে</p>}
            </div>
          )}

          <div>
            <label htmlFor="easy-country" className={question}>
              এরা কোন দেশের?
            </label>
            <CountrySelect
              id="easy-country"
              value={defaultCountry}
              emptyLabel="List-এই দেশ লেখা আছে"
              className={input}
              onChange={(code) => {
                setDefaultCountry(code);
                listChanged();
              }}
            />
            <p className="text-sm text-slate-400 mt-1">যাদের পাশে দেশ লেখা নেই, শুধু তাদের জন্য এটা ধরা হবে।</p>
          </div>

          <fieldset className="space-y-2">
            <legend className={question}>এই email গুলো কোথায় পেলেন?</legend>
            {EASY_BASIS_OPTIONS.map((o) => (
              <label key={o.value} className={choice(basis === o.value)}>
                <input
                  type="radio"
                  name="easy-basis"
                  className="w-5 h-5 mt-0.5 shrink-0"
                  checked={basis === o.value}
                  disabled={busy}
                  onChange={() => {
                    setBasis(o.value);
                    listChanged();
                  }}
                />
                {o.label}
              </label>
            ))}
            <p className="text-sm text-slate-400">সত্যিটাই দিন, এটা লেখা থাকবে। কেনা বা অজানা list দিয়ে পাঠাবেন না: এতে আপনাদের email বন্ধ হয়ে যেতে পারে।</p>
          </fieldset>
          </>
          )}

          {checked && <ListSummary result={checked} countries={countries} onCountries={setCountries} />}
          {error && <Problem text={error} />}
          <div className="flex justify-end">
            {checked && checked.added + checked.existing > 0 ? (
              <button type="button" className={primary} disabled={busy || countries.length === 0} onClick={() => setStep(2)}>
                পরের ধাপ <ArrowRight className="w-5 h-5" />
              </button>
            ) : (
              <button type="button" className={primary} disabled={busy || !text || !basis} onClick={checkList}>
                {busy && <Loader2 className="w-5 h-5 animate-spin" />}
                {progress ? `দেখা হচ্ছে ${bnNumber(progress.done)}/${bnNumber(progress.total)}` : 'List দেখে নিন'}
              </button>
            )}
          </div>
        </section>
      )}

      {step === 2 && (
        <section className={card}>
          <AiDraftPanel
            state={ai}
            onState={setAi}
            countries={countries}
            useContactName={checked?.withoutName === 0}
            hasOwnText={hasOwnText}
            onDraft={(draft) => {
              setSubject(draft.subject);
              setBody(draft.body);
              setReminder(draft.reminder);
            }}
          />
          <div>
            <p className={question}>অথবা নিজে লিখুন</p>
            <div className="flex flex-wrap gap-2">
              {EASY_TEMPLATES.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  className={secondary}
                  onClick={() => {
                    if (hasOwnText && !window.confirm('আপনার লেখা মুছে এই নমুনা বসবে। ঠিক আছে?')) return;
                    setSubject(t.subject);
                    setBody(t.body);
                    setReminder(DEFAULT_REMINDER);
                    setAi({ ...ai, draft: null });
                  }}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <p className="text-sm text-slate-400 mt-2">একটা নমুনা বাছুন, তারপর [ ] চিহ্নের জায়গায় নিজের কথা লিখুন। নিজের মতো করেও লিখতে পারেন।</p>
          </div>
          <div>
            <label htmlFor="easy-subject" className={question}>
              Email-এর শিরোনাম (Subject)
            </label>
            <input id="easy-subject" className={input} value={subject} maxLength={200} onChange={(e) => setSubject(e.target.value)} />
          </div>
          <div>
            <label htmlFor="easy-body" className={question}>
              Email-এর লেখা
            </label>
            <textarea id="easy-body" rows={12} className={input} value={body} maxLength={10000} onChange={(e) => setBody(e.target.value)} />
            <p className="text-sm text-slate-400 mt-1">
              {'{{sender_name}}'} লেখা থাকলে সেখানে আপনার company-র নাম বসবে, {'{{business_name}}'} লেখা থাকলে customer-এর নাম। ঠিকানা আর unsubscribe link নিচে নিজে থেকেই যোগ হবে।
            </p>
            {usesName && checked && checked.withoutName > 0 && (
              <p className="text-sm text-amber-200 mt-1">
                {bnNumber(checked.withoutName)} জনের নাম list-এ নেই। তাদের email-এ নামের জায়গায় email-এর ঠিকানা বসবে। {'{{business_name}}'} মুছে দিলে ভালো।
              </p>
            )}
          </div>
          <div className="text-base">
            <p className={question}>PDF দিতে চান? (না দিলেও হবে)</p>
            <PdfPicker lang="bn" file={pdf} onFile={setPdf} onBusy={setPdfBusy} disabled={busy} />
            <p className="text-sm text-slate-400 mt-1">
              {pdf
                ? 'Email-এর শেষের দিকে "PDF:" লিখে link নিজে থেকেই বসবে। অন্য জায়গায় চাইলে সেখানে {{pdf_link}} লিখুন।'
                : 'যেমন price list বা brochure। Customer link চাপলে PDF খুলবে, আর কে দেখলেন তা report-এ আসবে।'}
            </p>
          </div>
          <div className="space-y-2">
            <label className={choice(withReminder)}>
              <input type="checkbox" className="w-5 h-5 mt-0.5 shrink-0" checked={withReminder} onChange={(e) => setWithReminder(e.target.checked)} />
              উত্তর না দিলে ৩ দিন পরে একবার মনে করিয়ে দিন
            </label>
            {withReminder && <textarea aria-label="মনে করিয়ে দেওয়ার email" rows={7} className={input} value={reminder} maxLength={10000} onChange={(e) => setReminder(e.target.value)} />}
          </div>
          <SenderSelect senders={senders} value={senderId} onChange={setSenderId} />
          <fieldset className="space-y-2">
            <legend className={question}>কখন যাবে?</legend>
            <label className={choice(when === 'OFFICE_HOURS')}>
              <input type="radio" name="easy-when" className="w-5 h-5 mt-0.5 shrink-0" checked={when === 'OFFICE_HOURS'} onChange={() => setWhen('OFFICE_HOURS')} />
              <span>
                তাদের দেশের অফিস সময়ে (ভালো ফল পেতে এটাই নিন)
                {officeOpening && <span className="block text-amber-200">এখন অফিস বন্ধ, তাই আজই যাবে না। যাবে {officeOpening} থেকে।</span>}
              </span>
            </label>
            <label className={choice(when === 'ANY_TIME')}>
              <input type="radio" name="easy-when" className="w-5 h-5 mt-0.5 shrink-0" checked={when === 'ANY_TIME'} onChange={() => setWhen('ANY_TIME')} />
              এখন থেকেই, যেকোনো দিন যেকোনো সময়ে
            </label>
          </fieldset>
          <div>
            <label htmlFor="easy-per-day" className={question}>
              দিনে সর্বোচ্চ কতটা?
            </label>
            <select id="easy-per-day" className={input} value={perDay} onChange={(e) => setPerDay(Number(e.target.value))}>
              {[50, 100, 200, 500, 1000, 2000].map((n) => (
                <option key={n} value={n}>
                  {bnNumber(n)}
                  {n === 50 ? ' (শুরুতে এটাই নিরাপদ)' : ''}
                </option>
              ))}
            </select>
            <p className="text-sm text-slate-400 mt-1">বেশি বাছলেও নতুন mail থেকে app প্রথম সপ্তাহে দিনে ৫০টা, তারপর আস্তে আস্তে বাড়ায়, যাতে email spam-এ না যায়।</p>
          </div>
          {missing.length > 0 && <p className="text-base text-amber-200">এখনো লেখা বাকি: {missing.join(', ')}</p>}
          {pdfMissing && <p className="text-base text-amber-200">লেখায় {'{{pdf_link}}'} আছে, কিন্তু PDF দেওয়া হয়নি। PDF দিন, নয়তো ওটা মুছে দিন।</p>}
          {error && <Problem text={error} />}
          <div className="flex justify-between gap-3">
            <button type="button" className={secondary} disabled={busy} onClick={() => setStep(1)}>
              <ArrowLeft className="w-5 h-5" /> পেছনে
            </button>
            <button type="button" className={primary} disabled={busy || !subject.trim() || !body.trim() || (withReminder && !reminder.trim()) || missing.length > 0 || pdfMissing || pdfBusy} onClick={prepare}>
              {busy && <Loader2 className="w-5 h-5 animate-spin" />}
              {busy ? (progress ? `তৈরি হচ্ছে ${bnNumber(progress.done)}/${bnNumber(progress.total)}` : 'তৈরি হচ্ছে') : 'পরের ধাপ'}
              {!busy && <ArrowRight className="w-5 h-5" />}
            </button>
          </div>
        </section>
      )}

      {step === 3 && ready && (
        <ReviewStep
          ready={ready}
          canSend={canSend}
          busy={busy}
          error={error}
          confirmed={confirmed}
          onConfirm={setConfirmed}
          onBack={() => {
            setError(null);
            setStep(2);
          }}
          onSend={send}
        />
      )}
    </div>
  );
}

export function ReviewStep(props: {
  ready: ReadyToSend;
  canSend: boolean;
  busy: boolean;
  error: string | null;
  confirmed: boolean;
  onConfirm: (value: boolean) => void;
  onBack: () => void;
  onSend: () => void;
}) {
  const { ready, busy, confirmed } = props;
  const { counts, canApprove } = ready.review;
  const first = ready.preview;
  const opening = nextOpeningBn(ready.campaign, new Date());
  const days = Math.ceil(counts.ready / Math.min(ready.campaign.dailyLimit, 50));
  return (
    <section className={card}>
      <div className="space-y-1">
        <p className="text-lg text-white">
          <strong className="text-emerald-300">{bnNumber(counts.ready)} জন</strong> এই email পাবেন।
        </p>
        {counts.ready > 50 && <p className="text-base text-slate-300">প্রথম সপ্তাহে দিনে ৫০টা করে যায়, তাই সবার কাছে পৌঁছাতে সর্বোচ্চ {bnNumber(days)} দিন পাঠানো লাগতে পারে।</p>}
        <p className={`text-base ${opening ? 'font-semibold text-amber-200' : 'text-slate-300'}`}>
          {opening ? `এখনই যাবে না: প্রথম email যাবে ${opening} থেকে। এখনই পাঠাতে চাইলে পেছনে গিয়ে "এখন থেকেই" বাছুন।` : 'পাঠান চাপলে কয়েক মিনিটের মধ্যে প্রথম email যাবে।'}
        </p>
        {Object.entries(counts.blockedByReason).map(([reason, n]) => (
          <p key={reason} className="text-base text-amber-200">
            {bnNumber(n)} জন পাবেন না: {BLOCK_REASON_BN[reason] ?? reason}
          </p>
        ))}
        {ready.campaign.sender && (
          <p className="text-base text-slate-300">
            যাবে এই mail থেকে: <strong className="text-white">{ready.campaign.sender.email}</strong>
          </p>
        )}
        {ready.recipients.length > 0 && (
          <p className="text-sm text-slate-400 break-words">
            যেমন: {ready.recipients.slice(0, 5).map((r) => r.email).join(', ')}
            {counts.ready > 5 ? ' …' : ''}
          </p>
        )}
      </div>

      {first && (
        <div className="space-y-3">
          <p className={question}>Customer যা দেখবেন</p>
          {first.emails.map((mail) => (
            <article key={mail.stepNumber} className="rounded-xl bg-white text-slate-900 p-5 space-y-3">
              {mail.stepNumber > 1 && <p className="text-sm font-semibold text-indigo-700">উত্তর না দিলে {bnNumber(mail.delayDays)} দিন পরে:</p>}
              <p className="text-sm text-slate-600">To: {first.email}</p>
              <p className="font-semibold text-lg">{mail.subject}</p>
              <p className="whitespace-pre-wrap break-words text-base">{mail.body}</p>
              <p className="text-sm text-slate-600 border-t border-slate-200 pt-3">এর নিচে আপনার company-র ঠিকানা আর unsubscribe link নিজে থেকেই বসবে।</p>
            </article>
          ))}
        </div>
      )}

      {!canApprove && (
        <Problem
          text={
            ready.review.problems.some((p) => /PUBLIC_API_URL/.test(p))
              ? 'PDF দিয়ে এখন পাঠানো যাবে না: app online না হলে customer PDF-টা খুলতে পারবেন না। পেছনে গিয়ে PDF বাদ দিলে এখনই পাঠানো যাবে।'
              : 'এখন পাঠানো যাবে না, কারণ কেউ email পাওয়ার মতো অবস্থায় নেই। উপরের কারণগুলো দেখুন, তারপর পেছনে গিয়ে ঠিক করুন।'
          }
        />
      )}
      {canApprove && props.canSend && (
        <label className={choice(confirmed)}>
          <input type="checkbox" className="w-5 h-5 mt-0.5 shrink-0" checked={confirmed} disabled={busy} onChange={(e) => props.onConfirm(e.target.checked)} />
          আমি লেখা আর list দেখেছি, সব ঠিক আছে
        </label>
      )}
      {!props.canSend && <p className="text-base text-amber-200">লেখাটা save হয়েছে। পাঠানোর জন্য manager-কে Analysis page থেকে approve করতে বলুন।</p>}
      {props.error && <Problem text={props.error} />}
      <div className="flex justify-between gap-3">
        <button type="button" className={secondary} disabled={busy} onClick={props.onBack}>
          <ArrowLeft className="w-5 h-5" /> পেছনে
        </button>
        {props.canSend && (
          <button type="button" className={primary} disabled={busy || !confirmed || !canApprove} onClick={props.onSend}>
            {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : <Send className="w-5 h-5" />} {bnNumber(counts.ready)} জনকে পাঠান
          </button>
        )}
      </div>
    </section>
  );
}

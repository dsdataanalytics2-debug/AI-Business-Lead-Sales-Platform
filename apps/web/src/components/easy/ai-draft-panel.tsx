'use client';

/** Pick a product, press one button, get an email draft to edit. Nothing is saved or sent here. */
import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, Loader2, Sparkles } from 'lucide-react';
import { DRAFT_LANGUAGES, ProductStatus, suggestDraftLanguage, type CampaignEmailDraftDto, type DemoLibraryItemDto, type DraftLanguage, type ProductDto } from '@leadmate/shared';
import { apiClient } from '@/lib/api-client';
import { demoLibraryApi } from '@/lib/demo-library-api';
import { emailCampaignApi } from '@/lib/email-campaign-api';
import { countryLabel, errorBn } from '@/lib/easy-email';

/** Chosen when the thing to sell is in neither list. */
const OTHER = 'OTHER';
const DEMO = 'demo:';

export interface AiDraftState {
  /** Saved product; empty for nothing chosen or OTHER. */
  productId: string;
  demoId: string;
  other: boolean;
  productName: string;
  details: string;
  link: string;
  /** Empty: follow the countries. */
  language: DraftLanguage | '';
  draft: CampaignEmailDraftDto | null;
}

export const EMPTY_AI_DRAFT: AiDraftState = { productId: '', demoId: '', other: false, productName: '', details: '', link: '', language: '', draft: null };

type Products = readonly Pick<ProductDto, 'id' | 'productUrl'>[];
type Demos = readonly Pick<DemoLibraryItemDto, 'id' | 'productId' | 'demoUrl'>[];

/** The link of the choice is filled in, but never over a link the person typed. */
export function chooseSubject(state: AiDraftState, value: string, products: Products, demos: Demos): AiDraftState {
  const linkOf = (productId: string, demoId: string) =>
    (demoId ? demos.find((d) => d.id === demoId)?.demoUrl : products.find((p) => p.id === productId)?.productUrl) ?? '';
  const demo = value.startsWith(DEMO) ? demos.find((d) => DEMO + d.id === value) : undefined;
  const demoId = demo?.id ?? '';
  const productId = demo ? (demo.productId ?? '') : (products.find((p) => p.id === value)?.id ?? '');
  const typed = state.link !== '' && state.link !== linkOf(state.productId, state.demoId);
  return { ...state, productId, demoId, other: value === OTHER, link: typed ? state.link : linkOf(productId, demoId) };
}

const LANGUAGE_BN: Record<DraftLanguage, string> = {
  en: 'ইংরেজি', bn: 'বাংলা', de: 'জার্মান', fr: 'ফরাসি', es: 'স্প্যানিশ', it: 'ইতালিয়ান', nl: 'ডাচ', pt: 'পর্তুগিজ', sv: 'সুইডিশ',
  da: 'ড্যানিশ', no: 'নরওয়েজিয়ান', fi: 'ফিনিশ', pl: 'পোলিশ', cs: 'চেক', el: 'গ্রিক', ro: 'রোমানিয়ান', hu: 'হাঙ্গেরিয়ান'
};
const WARNING_BN = {
  UNKNOWN_AMOUNT: 'এই সংখ্যা বা দাম আপনি দেননি, মিলিয়ে নিন',
  UNKNOWN_LINK: 'AI একটা অচেনা link দিয়েছিল, সরানো হয়েছে'
} as const;

const label = 'block text-base font-semibold text-slate-100 mb-2';
const input =
  'w-full px-4 py-3 text-base bg-slate-900 border border-slate-600 rounded-xl text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-indigo-400';

export function AiDraftNotes({ draft }: { draft: CampaignEmailDraftDto }) {
  return (
    <div className="space-y-3" data-testid="ai-draft-notes">
      <p role="status" className="text-base text-emerald-300">
        লেখা তৈরি, নিচে বসানো হয়েছে। পড়ে দেখুন, দরকার হলে বদলান।
      </p>
      {draft.warnings.map((w) => (
        <p key={w.code + w.value} className="flex items-start gap-2 text-base text-amber-200">
          <AlertCircle className="w-5 h-5 mt-0.5 shrink-0" />
          <span className="min-w-0 break-words">
            {WARNING_BN[w.code]}: {w.value}
          </span>
        </p>
      ))}
      {draft.meaningBn && (
        <details open className="rounded-xl border border-slate-700 bg-slate-900 p-4">
          <summary className="cursor-pointer text-base font-semibold text-slate-100">AI যা লিখেছে, তার বাংলা মানে</summary>
          <p className="mt-2 whitespace-pre-wrap text-base text-slate-300">{draft.meaningBn}</p>
          <p className="mt-2 text-sm text-slate-400">এটা শুধু আপনার বোঝার জন্য, email-এ যাবে না। পরে লেখা বদলালে এটা বদলাবে না।</p>
        </details>
      )}
    </div>
  );
}

export function AiDraftPanel(props: {
  state: AiDraftState;
  onState: (state: AiDraftState) => void;
  countries: string[];
  useContactName: boolean;
  hasOwnText: boolean;
  onDraft: (draft: CampaignEmailDraftDto) => void;
}) {
  const { state, countries } = props;
  const [products, setProducts] = useState<ProductDto[]>([]);
  const [demos, setDemos] = useState<DemoLibraryItemDto[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const working = useRef(false);

  useEffect(() => {
    let open = true;
    apiClient
      .listProducts({ limit: 100, status: ProductStatus.ACTIVE })
      .then((r) => open && setProducts(r.products))
      .catch(() => undefined); // The product can still be typed in.
    demoLibraryApi
      .list({ status: 'ACTIVE' })
      .then((list) => open && setDemos(list))
      .catch(() => undefined);
    return () => {
      open = false;
    };
  }, []);

  const set = (part: Partial<AiDraftState>) => props.onState({ ...state, ...part });
  const language = state.language || suggestDraftLanguage(countries);
  const canWrite = Boolean(state.demoId || state.productId || (state.other && state.productName.trim()));

  async function write() {
    if (working.current) return;
    if (props.hasOwnText && !window.confirm('আপনার লেখা মুছে AI-এর নতুন লেখা বসবে। ঠিক আছে?')) return;
    working.current = true;
    setBusy(true);
    setError(null);
    try {
      const draft = await emailCampaignApi.aiDraft({
        productId: state.productId || null,
        demoLibraryItemId: state.demoId || null,
        ...(state.other ? { productName: state.productName } : {}),
        details: state.details,
        link: state.link,
        countries,
        language,
        useContactName: props.useContactName
      });
      set({ draft });
      props.onDraft(draft);
    } catch (err) {
      setError(errorBn(err));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  return (
    <fieldset disabled={busy} className="p-4 md:p-5 rounded-xl border border-indigo-700 bg-indigo-950/30 space-y-4">
      <legend className="px-2 text-lg font-bold text-white">AI দিয়ে email লেখান</legend>
      <div>
        <label htmlFor="ai-product" className={label}>
          কী নিয়ে email?
        </label>
        <select
          id="ai-product"
          className={input}
          value={state.other ? OTHER : state.demoId ? DEMO + state.demoId : state.productId}
          onChange={(e) => props.onState(chooseSubject(state, e.target.value, products, demos))}
        >
          <option value="">বেছে নিন</option>
          {demos.length > 0 && (
            <optgroup label="Demo">
              {demos.map((d) => (
                <option key={d.id} value={DEMO + d.id}>
                  {d.title}
                </option>
              ))}
            </optgroup>
          )}
          {products.length > 0 && (
            <optgroup label="Product">
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </optgroup>
          )}
          <option value={OTHER}>অন্য কিছু (নাম লিখে দেব)</option>
        </select>
      </div>
      {state.other && (
        <div>
          <label htmlFor="ai-product-name" className={label}>
            কী বিক্রি করবেন?
          </label>
          <input id="ai-product-name" className={input} maxLength={200} value={state.productName} onChange={(e) => set({ productName: e.target.value })} placeholder="যেমন: দোকানের হিসাব রাখার software" />
        </div>
      )}
      <div>
        <label htmlFor="ai-details" className={label}>
          AI-কে কী জানাবেন? <span className="font-normal text-slate-400">(না দিলেও হবে)</span>
        </label>
        <textarea
          id="ai-details"
          rows={3}
          className={input}
          maxLength={2000}
          value={state.details}
          onChange={(e) => set({ details: e.target.value })}
          placeholder="যেমন: কী সুবিধা, দাম, কোনো অফার। বাংলায় লিখলেও হবে।"
        />
        <p className="text-sm text-slate-400 mt-1">দাম বা অফার এখানে না লিখলে AI সেটা email-এ লিখবে না। যত জানাবেন, লেখা তত ভালো হবে।</p>
      </div>
      <div>
        <label htmlFor="ai-link" className={label}>
          Customer কোন link-এ দেখবেন? <span className="font-normal text-slate-400">(না থাকলে খালি রাখুন)</span>
        </label>
        <input id="ai-link" type="url" className={input} maxLength={500} value={state.link} onChange={(e) => set({ link: e.target.value })} placeholder="https://" />
      </div>
      <div>
        <label htmlFor="ai-language" className={label}>
          Email কোন ভাষায় হবে?
        </label>
        <select id="ai-language" className={input} value={language} onChange={(e) => set({ language: e.target.value as DraftLanguage })}>
          {(Object.keys(DRAFT_LANGUAGES) as DraftLanguage[]).map((code) => (
            <option key={code} value={code}>
              {LANGUAGE_BN[code]} ({DRAFT_LANGUAGES[code]})
            </option>
          ))}
        </select>
        <p className="text-sm text-slate-400 mt-1">
          Email যাবে: {countries.map(countryLabel).join(', ')}। দেশ দেখে ভাষা বাছা হয়েছে, চাইলে বদলান।
        </p>
      </div>
      <button
        type="button"
        onClick={write}
        disabled={busy || !canWrite}
        className="w-full sm:w-auto px-6 py-3 text-base font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 disabled:cursor-not-allowed rounded-xl inline-flex items-center justify-center gap-2"
      >
        {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : <Sparkles className="w-5 h-5" />}
        {busy ? 'AI লিখছে, একটু অপেক্ষা করুন' : state.draft ? 'আবার নতুন করে লেখান' : 'AI দিয়ে লেখান'}
      </button>
      {!busy && !canWrite && (
        <p className="text-base text-amber-200">
          {state.other ? 'আগে লিখুন কী বিক্রি করবেন, তারপর বাটন চালু হবে।' : 'আগে উপরে "কী নিয়ে email?" থেকে একটা বেছে নিন, তারপর বাটন চালু হবে।'}
        </p>
      )}
      {error && (
        <p role="alert" className="flex items-start gap-2 text-base text-rose-200">
          <AlertCircle className="w-5 h-5 mt-0.5 shrink-0" /> {error}
        </p>
      )}
      {state.draft && !busy && <AiDraftNotes draft={state.draft} />}
    </fieldset>
  );
}

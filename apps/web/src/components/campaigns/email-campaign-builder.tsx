'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Loader2,
  Save,
  Plus,
  Trash2,
  Eye,
  ShieldCheck,
  AlertCircle,
  CheckCircle2,
  Users,
  Search,
  ArrowLeft
} from 'lucide-react';
import {
  Permissions,
  EMAIL_CAMPAIGN_LIMITS,
  type EmailCampaignDto,
  type EmailCampaignRecipientDto,
  type EmailCampaignPreviewDto,
  type EmailCampaignTimelineDto,
  type EmailCampaignReviewDto,
  type DemoLibraryItemDto,
  type ProductDto,
  type LeadSummary,
  type EmailSenderListDto
} from '@leadmate/shared';
import { useAuth } from '@/lib/auth-context';
import { apiClient } from '@/lib/api-client';
import { demoLibraryApi } from '@/lib/demo-library-api';
import {
  emailCampaignApi,
  blockReasonLabel,
  parseCountryInput,
  CAMPAIGN_STATUS_LABELS,
  CAMPAIGN_TIME_ZONES,
  DEFAULT_CAMPAIGN_STEPS,
  RECIPIENT_STATUS_LABELS,
  WEEKDAY_LABELS,
  type EmailCampaignForm,
  type EmailCampaignStepForm,
  type RecipientFilter
} from '@/lib/email-campaign-api';
import { emailSenderApi } from '@/lib/saved-list-api';
import { PdfPicker } from './pdf-picker';
import { CampaignSendingPanel } from './campaign-sending-panel';
import { CampaignReportPanel, CampaignTimeline } from './campaign-report-panel';

export const TEMPLATE_VARIABLE_HELP: { name: string; meaning: string }[] = [
  { name: 'business_name', meaning: 'Business name' },
  { name: 'city', meaning: 'City' },
  { name: 'country', meaning: 'Country name' },
  { name: 'category', meaning: 'Business category' },
  { name: 'demo_link', meaning: 'Link of the chosen demo' },
  { name: 'demo_title', meaning: 'Title of the chosen demo' },
  { name: 'pdf_link', meaning: 'Link of the chosen PDF' },
  { name: 'sender_name', meaning: 'Your company name' }
];

const inputClass =
  'w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-xs focus:ring-2 focus:ring-purple-500 focus:outline-none disabled:opacity-60';
const card = 'p-5 rounded-xl bg-slate-950/60 border border-slate-800 space-y-4';

export function formFromCampaign(c: EmailCampaignDto): EmailCampaignForm {
  return {
    name: c.name,
    productId: c.productId,
    demoLibraryItemId: c.demoLibraryItemId,
    allowedCountries: c.allowedCountries,
    unknownBasisPolicy: c.unknownBasisPolicy,
    dailyLimit: c.dailyLimit,
    timezone: c.timezone,
    sendWindowStart: c.sendWindowStart,
    sendWindowEnd: c.sendWindowEnd,
    sendDays: c.sendDays,
    trackClicks: c.trackClicks,
    trackOpens: c.trackOpens,
    fileId: c.file?.id ?? null,
    senderId: c.sender?.id ?? null,
    steps: c.steps.map((s) => ({ delayDays: s.delayDays, subjectTemplate: s.subjectTemplate, bodyTemplate: s.bodyTemplate }))
  };
}

export const EMPTY_CAMPAIGN_FORM: EmailCampaignForm = {
  name: '',
  productId: null,
  demoLibraryItemId: null,
  allowedCountries: [],
  unknownBasisPolicy: 'BLOCK',
  dailyLimit: 50,
  timezone: 'Europe/Berlin',
  sendWindowStart: '09:00',
  sendWindowEnd: '17:00',
  sendDays: [1, 2, 3, 4, 5],
  trackClicks: true,
  trackOpens: true,
  fileId: null,
  senderId: null,
  steps: DEFAULT_CAMPAIGN_STEPS
};

function StepEditor({
  index,
  step,
  disabled,
  onChange,
  onRemove
}: {
  index: number;
  step: EmailCampaignStepForm;
  disabled: boolean;
  onChange: (step: EmailCampaignStepForm) => void;
  onRemove?: () => void;
}) {
  return (
    <div className="p-4 rounded-lg bg-slate-900/60 border border-slate-800 space-y-2">
      <div className="flex items-center justify-between">
        <h4 className="text-xs font-semibold text-white">{index === 0 ? 'First email' : `Follow-up ${index}`}</h4>
        <div className="flex items-center gap-2">
          {index > 0 && (
            <label className="text-[11px] text-slate-400 flex items-center gap-1.5">
              Send
              <input
                type="number"
                min={1}
                max={EMAIL_CAMPAIGN_LIMITS.DELAY_DAYS_MAX}
                value={step.delayDays}
                disabled={disabled}
                onChange={(e) => onChange({ ...step, delayDays: Number(e.target.value) || 1 })}
                className="w-14 px-2 py-1 rounded bg-slate-950 border border-slate-700 text-slate-100 text-xs"
              />
              days after the previous email, if there is no reply
            </label>
          )}
          {onRemove && !disabled && (
            <button type="button" onClick={onRemove} aria-label={`Remove follow-up ${index}`} className="text-slate-500 hover:text-rose-400">
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
      <input
        aria-label={`Subject of ${index === 0 ? 'first email' : `follow-up ${index}`}`}
        value={step.subjectTemplate}
        maxLength={EMAIL_CAMPAIGN_LIMITS.SUBJECT_MAX}
        disabled={disabled}
        onChange={(e) => onChange({ ...step, subjectTemplate: e.target.value })}
        placeholder="Subject"
        className={inputClass}
      />
      <textarea
        aria-label={`Text of ${index === 0 ? 'first email' : `follow-up ${index}`}`}
        rows={index === 0 ? 9 : 5}
        value={step.bodyTemplate}
        maxLength={EMAIL_CAMPAIGN_LIMITS.BODY_MAX}
        disabled={disabled}
        onChange={(e) => onChange({ ...step, bodyTemplate: e.target.value })}
        className={`${inputClass} font-mono leading-relaxed`}
      />
    </div>
  );
}

function ContactPicker({ campaignId, onAdded }: { campaignId: string; onAdded: (campaign: EmailCampaignDto, added: number) => void }) {
  const [search, setSearch] = useState('');
  const [onlyWithEmail, setOnlyWithEmail] = useState(true);
  const [leads, setLeads] = useState<LeadSummary[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isAdding, setIsAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async (append: boolean) => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await apiClient.leads.list({
        search: search.trim() || undefined,
        hasEmail: onlyWithEmail ? true : undefined,
        limit: 200,
        cursor: append ? cursor ?? undefined : undefined
      });
      setLeads((prev) => (append ? [...prev, ...res.data] : res.data));
      setCursor(res.meta.nextCursor);
      setHasMore(res.meta.hasMore);
    } catch (err: any) {
      setError(err?.message || 'Could not load contacts');
    } finally {
      setIsLoading(false);
    }
  };

  const add = async () => {
    if (selected.length === 0) return;
    setIsAdding(true);
    setError(null);
    try {
      const res = await emailCampaignApi.addRecipients(campaignId, selected.slice(0, EMAIL_CAMPAIGN_LIMITS.RECIPIENTS_PER_CALL));
      setSelected([]);
      onAdded(res.campaign, res.added);
    } catch (err: any) {
      setError(err?.message || 'Could not add contacts');
    } finally {
      setIsAdding(false);
    }
  };

  const allSelected = leads.length > 0 && leads.every((l) => selected.includes(l.id));

  return (
    <div className="p-4 rounded-lg bg-slate-900/60 border border-slate-800 space-y-3">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          load(false);
        }}
        className="flex flex-wrap items-center gap-2"
      >
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
          <input
            aria-label="Search contacts"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, email or phone"
            className={`${inputClass} pl-8`}
          />
        </div>
        <label className="text-xs text-slate-300 flex items-center gap-1.5">
          <input type="checkbox" checked={onlyWithEmail} onChange={(e) => setOnlyWithEmail(e.target.checked)} />
          Only contacts with an email
        </label>
        <button type="submit" className="px-3 py-1.5 text-xs rounded-lg bg-slate-800 border border-slate-700 text-slate-200">
          {isLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Find contacts'}
        </button>
      </form>

      {error && (
        <p role="alert" className="text-xs text-rose-300">
          {error}
        </p>
      )}

      {leads.length > 0 && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <label className="flex items-center gap-2 text-slate-300">
              <input
                type="checkbox"
                checked={allSelected}
                onChange={(e) => setSelected(e.target.checked ? Array.from(new Set([...selected, ...leads.map((l) => l.id)])) : [])}
              />
              Select all shown ({leads.length})
            </label>
            <button
              type="button"
              onClick={add}
              disabled={selected.length === 0 || isAdding}
              className="px-3 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-semibold disabled:opacity-50 flex items-center gap-1.5"
            >
              {isAdding ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
              Add selected to campaign ({selected.length})
            </button>
          </div>
          <ul className="max-h-64 overflow-y-auto divide-y divide-slate-800/60 border border-slate-800 rounded-lg">
            {leads.map((lead) => (
              <li key={lead.id}>
                <label className="flex items-center gap-2.5 px-3 py-2 text-xs text-slate-300 hover:bg-slate-900 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={selected.includes(lead.id)}
                    onChange={(e) =>
                      setSelected((prev) => (e.target.checked ? [...prev, lead.id] : prev.filter((id) => id !== lead.id)))
                    }
                  />
                  <span className="font-medium text-white">{lead.name}</span>
                  <span className="text-slate-500">
                    {lead.city ? `${lead.city}, ` : ''}
                    {lead.country}
                  </span>
                  <span className="ml-auto font-mono text-[11px] text-slate-400">{lead.primaryEmail ?? '—'}</span>
                </label>
              </li>
            ))}
          </ul>
          {hasMore && (
            <button type="button" onClick={() => load(true)} disabled={isLoading} className="text-xs text-purple-300 hover:text-purple-200">
              Load more contacts
            </button>
          )}
        </>
      )}
    </div>
  );
}

export function EmailCampaignBuilder({ campaignId }: { campaignId: string | null }) {
  const router = useRouter();
  const { hasPermission } = useAuth();
  const canApprove = hasPermission(Permissions.OUTREACH_MANAGE);

  const [campaign, setCampaign] = useState<EmailCampaignDto | null>(null);
  const [form, setForm] = useState<EmailCampaignForm>(EMPTY_CAMPAIGN_FORM);
  const [file, setFile] = useState<EmailCampaignDto['file']>(null);
  const [countryText, setCountryText] = useState('');
  const [products, setProducts] = useState<ProductDto[]>([]);
  const [demos, setDemos] = useState<DemoLibraryItemDto[]>([]);
  const [senders, setSenders] = useState<EmailSenderListDto | null>(null);
  const [isLoading, setIsLoading] = useState(Boolean(campaignId));
  const [isSaving, setIsSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);

  const [recipients, setRecipients] = useState<EmailCampaignRecipientDto[]>([]);
  const [recipientFilter, setRecipientFilter] = useState<RecipientFilter>('ALL');
  const [preview, setPreview] = useState<EmailCampaignPreviewDto | null>(null);
  const [timeline, setTimeline] = useState<EmailCampaignTimelineDto | null>(null);
  const [review, setReview] = useState<EmailCampaignReviewDto | null>(null);
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [isReviewing, setIsReviewing] = useState(false);

  const editable = !campaign || campaign.status === 'DRAFT' || campaign.status === 'APPROVED';

  const applyCampaign = (c: EmailCampaignDto) => {
    setCampaign(c);
    setForm(formFromCampaign(c));
    setFile(c.file);
    setCountryText(c.allowedCountries.join(', '));
    setReview(null);
    setConfirmChecked(false);
  };

  const loadRecipients = useCallback(
    async (id: string, filter: RecipientFilter) => {
      try {
        setRecipients(await emailCampaignApi.listRecipients(id, filter, 1, 200));
      } catch (err: any) {
        setMessage({ type: 'error', text: err?.message || 'Could not load contacts' });
      }
    },
    []
  );

  useEffect(() => {
    apiClient.listProducts({ limit: 100 }).then((r) => setProducts(r.products)).catch(() => setProducts([]));
    demoLibraryApi.list({ status: 'ACTIVE' }).then(setDemos).catch(() => setDemos([]));
    emailSenderApi.list().then(setSenders).catch(() => setSenders(null));
  }, []);

  useEffect(() => {
    if (!campaignId) return;
    setIsLoading(true);
    emailCampaignApi
      .get(campaignId)
      .then(applyCampaign)
      .catch((err: any) => setMessage({ type: 'error', text: err?.message || 'Could not load the campaign' }))
      .finally(() => setIsLoading(false));
  }, [campaignId]);

  useEffect(() => {
    if (campaignId) loadRecipients(campaignId, recipientFilter);
  }, [campaignId, recipientFilter, loadRecipients]);

  const save = async () => {
    setIsSaving(true);
    setMessage(null);
    const payload: EmailCampaignForm = { ...form, allowedCountries: parseCountryInput(countryText) };
    try {
      if (!campaign) {
        const created = await emailCampaignApi.create(payload);
        router.replace(`/campaigns/${created.id}`);
        return;
      }
      const wasApproved = campaign.status === 'APPROVED';
      applyCampaign(await emailCampaignApi.update(campaign.id, payload));
      await loadRecipients(campaign.id, recipientFilter);
      setMessage({
        type: 'ok',
        text: wasApproved ? 'Saved. The campaign changed, so it needs approval again.' : 'Saved. Contacts were checked again.'
      });
    } catch (err: any) {
      setMessage({ type: 'error', text: err?.message || 'Could not save the campaign' });
    } finally {
      setIsSaving(false);
    }
  };

  const runReview = async () => {
    if (!campaign) return;
    setIsReviewing(true);
    setMessage(null);
    try {
      const r = await emailCampaignApi.review(campaign.id);
      setReview(r);
      setConfirmChecked(false);
      setCampaign(await emailCampaignApi.get(campaign.id));
      await loadRecipients(campaign.id, recipientFilter);
    } catch (err: any) {
      setMessage({ type: 'error', text: err?.message || 'Could not check the campaign' });
    } finally {
      setIsReviewing(false);
    }
  };

  const approve = async () => {
    if (!campaign || !review) return;
    setIsReviewing(true);
    setMessage(null);
    try {
      applyCampaign(await emailCampaignApi.approve(campaign.id, review.reviewHash));
      setMessage({ type: 'ok', text: 'Campaign approved. Nothing is sent until someone presses Start sending below.' });
    } catch (err: any) {
      setMessage({ type: 'error', text: err?.message || 'Could not approve the campaign' });
      setReview(null);
    } finally {
      setIsReviewing(false);
    }
  };

  const showPreview = async (recipientId: string) => {
    if (!campaign) return;
    try {
      setPreview(await emailCampaignApi.preview(campaign.id, recipientId));
    } catch (err: any) {
      setMessage({ type: 'error', text: err?.message || 'Could not build the preview' });
    }
  };

  const removeRecipient = async (recipientId: string) => {
    if (!campaign) return;
    try {
      applyCampaign(await emailCampaignApi.removeRecipient(campaign.id, recipientId));
      await loadRecipients(campaign.id, recipientFilter);
      if (preview?.recipientId === recipientId) setPreview(null);
    } catch (err: any) {
      setMessage({ type: 'error', text: err?.message || 'Could not remove the contact' });
    }
  };

  if (isLoading) {
    return (
      <p className="py-16 text-center text-sm text-slate-400">
        <Loader2 className="w-5 h-5 animate-spin inline mr-2" /> Loading campaign...
      </p>
    );
  }

  const setStep = (index: number, step: EmailCampaignStepForm) =>
    setForm((prev) => ({ ...prev, steps: prev.steps.map((s, i) => (i === index ? step : s)) }));

  return (
    <div className="space-y-6 max-w-5xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link href="/campaigns" className="text-xs text-slate-400 hover:text-slate-200 inline-flex items-center gap-1">
            <ArrowLeft className="w-3.5 h-3.5" /> Analysis
          </Link>
          <h1 className="text-xl font-bold text-white mt-1">{campaign ? campaign.name : 'New email campaign'}</h1>
          {campaign && (
            <p className="text-xs text-slate-400">
              {CAMPAIGN_STATUS_LABELS[campaign.status] ?? campaign.status}
              {campaign.approvedByName ? ` by ${campaign.approvedByName}` : ''}
            </p>
          )}
        </div>
        {editable && (
          <button
            onClick={save}
            disabled={isSaving}
            className="px-4 py-2 text-xs font-semibold rounded-lg bg-purple-600 hover:bg-purple-500 text-white disabled:opacity-50 flex items-center gap-1.5"
          >
            {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            {campaign ? 'Save changes' : 'Create campaign'}
          </button>
        )}
      </div>

      {message && (
        <p
          role={message.type === 'error' ? 'alert' : 'status'}
          className={`p-3 rounded-lg text-xs border ${
            message.type === 'error' ? 'bg-rose-500/10 border-rose-500/30 text-rose-300' : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
          }`}
        >
          {message.text}
        </p>
      )}

      {/* 1. Settings */}
      <section className={card} aria-labelledby="campaign-settings">
        <h2 id="campaign-settings" className="text-sm font-semibold text-white">
          1. Settings
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <label className="space-y-1 text-xs text-slate-300">
            <span>Campaign name *</span>
            <input
              value={form.name}
              disabled={!editable}
              maxLength={EMAIL_CAMPAIGN_LIMITS.NAME_MAX}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="Germany restaurants — January"
              className={inputClass}
            />
          </label>
          <label className="space-y-1 text-xs text-slate-300">
            <span>Allowed countries * (two-letter codes)</span>
            <input
              value={countryText}
              disabled={!editable}
              onChange={(e) => setCountryText(e.target.value)}
              placeholder="DE, AT, FR"
              className={inputClass}
            />
          </label>
          <label className="space-y-1 text-xs text-slate-300">
            <span>Product</span>
            <select
              value={form.productId ?? ''}
              disabled={!editable}
              onChange={(e) => setForm({ ...form, productId: e.target.value || null })}
              className={inputClass}
            >
              <option value="">None</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs text-slate-300">
            <span>Demo (fills {'{{demo_link}}'} and {'{{demo_title}}'})</span>
            <select
              value={form.demoLibraryItemId ?? ''}
              disabled={!editable}
              onChange={(e) => setForm({ ...form, demoLibraryItemId: e.target.value || null })}
              className={inputClass}
            >
              <option value="">None</option>
              {demos.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title} ({d.language})
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs text-slate-300">
            <span>Send from this address</span>
            <select
              value={form.senderId ?? ''}
              disabled={!editable}
              onChange={(e) => setForm({ ...form, senderId: e.target.value || null })}
              className={inputClass}
            >
              <option value="">{senders?.mainEmail ? `${senders.mainEmail} (main address)` : 'Main address'}</option>
              {campaign?.sender && !senders?.senders.some((s) => s.usable && s.id === campaign.sender?.id) && (
                <option value={campaign.sender.id}>{campaign.sender.email}</option>
              )}
              {senders?.senders
                .filter((s) => s.usable)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.email}
                  </option>
                ))}
            </select>
          </label>
          <label className="space-y-1 text-xs text-slate-300">
            <span>Daily limit (emails per day for this campaign)</span>
            <input
              type="number"
              min={1}
              max={EMAIL_CAMPAIGN_LIMITS.DAILY_LIMIT_MAX}
              value={form.dailyLimit}
              disabled={!editable}
              onChange={(e) => setForm({ ...form, dailyLimit: Number(e.target.value) || 1 })}
              className={inputClass}
            />
          </label>
          <fieldset className="space-y-1 text-xs text-slate-300">
            <legend>Contacts with no lawful basis recorded</legend>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="unknownBasisPolicy"
                checked={form.unknownBasisPolicy === 'BLOCK'}
                disabled={!editable}
                onChange={() => setForm({ ...form, unknownBasisPolicy: 'BLOCK' })}
              />
              Leave them out (safest)
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="unknownBasisPolicy"
                checked={form.unknownBasisPolicy === 'TREAT_AS_LEGITIMATE_INTEREST'}
                disabled={!editable}
                onChange={() => setForm({ ...form, unknownBasisPolicy: 'TREAT_AS_LEGITIMATE_INTEREST' })}
              />
              Treat as legitimate interest (B2B) — your decision, recorded at approval
            </label>
          </fieldset>
          <label className="space-y-1 text-xs text-slate-300">
            <span>Time zone of the sending window</span>
            <select
              value={form.timezone}
              disabled={!editable}
              onChange={(e) => setForm({ ...form, timezone: e.target.value })}
              className={inputClass}
            >
              {Array.from(new Set([form.timezone, ...CAMPAIGN_TIME_ZONES])).map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1 text-xs text-slate-300">
              <span>Send from</span>
              <input
                type="time"
                value={form.sendWindowStart}
                disabled={!editable}
                onChange={(e) => setForm({ ...form, sendWindowStart: e.target.value })}
                className={inputClass}
              />
            </label>
            <label className="space-y-1 text-xs text-slate-300">
              <span>until</span>
              <input
                type="time"
                value={form.sendWindowEnd}
                disabled={!editable}
                onChange={(e) => setForm({ ...form, sendWindowEnd: e.target.value })}
                className={inputClass}
              />
            </label>
          </div>
          <fieldset className="space-y-1 text-xs text-slate-300 md:col-span-2">
            <legend>Sending days</legend>
            <div className="flex flex-wrap gap-2">
              {WEEKDAY_LABELS.map((label, day) => (
                <label key={label} className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={form.sendDays.includes(day)}
                    disabled={!editable}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        sendDays: e.target.checked
                          ? [...form.sendDays, day].sort((a, b) => a - b)
                          : form.sendDays.filter((d) => d !== day)
                      })
                    }
                  />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
          <label className="flex items-start gap-2 text-xs text-slate-300 md:col-span-2">
            <input
              type="checkbox"
              checked={form.trackClicks}
              disabled={!editable}
              onChange={(e) => setForm({ ...form, trackClicks: e.target.checked })}
            />
            <span>
              Count link clicks
              <span className="block text-slate-500">
                Links in the emails go through our server first so the report can show who clicked.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-xs text-slate-300 md:col-span-2">
            <input
              type="checkbox"
              checked={form.trackOpens}
              disabled={!editable}
              onChange={(e) => setForm({ ...form, trackOpens: e.target.checked })}
            />
            <span>
              Count opens (approximate)
              <span className="block text-slate-500">
                An invisible image shows when an email is opened. Never used for contacts in the EU/EEA, the UK and Switzerland, where it needs consent.
              </span>
            </span>
          </label>
        </div>
      </section>

      {/* 2. Emails */}
      <section className={card} aria-labelledby="campaign-emails">
        <div className="flex items-center justify-between">
          <h2 id="campaign-emails" className="text-sm font-semibold text-white">
            2. Emails
          </h2>
          {editable && form.steps.length < EMAIL_CAMPAIGN_LIMITS.STEPS_MAX && (
            <button
              type="button"
              onClick={() =>
                setForm({ ...form, steps: [...form.steps, { delayDays: 3, subjectTemplate: 'Re: ', bodyTemplate: '' }] })
              }
              className="text-xs text-purple-300 hover:text-purple-200 flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" /> Add follow-up
            </button>
          )}
        </div>
        <p className="text-[11px] text-slate-400">
          Variables:{' '}
          {TEMPLATE_VARIABLE_HELP.map((v) => (
            <code key={v.name} title={v.meaning} className="mr-1.5 px-1 py-0.5 rounded bg-slate-800 text-purple-200">
              {`{{${v.name}}}`}
            </code>
          ))}
          Add a default after a bar, for example <code className="px-1 rounded bg-slate-800">{'{{city|your city}}'}</code>. Your
          footer and an unsubscribe link are added to every email automatically. Follow-ups stop for anyone who replies,
          unsubscribes or bounces.
        </p>
        <div className="text-xs text-slate-300 space-y-1">
          <p>PDF for customers (optional). Write {'{{pdf_link}}'} in the email where the link should be; the report shows who opened it.</p>
          <PdfPicker
            lang="en"
            disabled={!editable}
            file={file}
            onFile={(f) => {
              setFile(f);
              setForm((old) => ({ ...old, fileId: f?.id ?? null }));
            }}
          />
        </div>
        {form.steps.map((step, index) => (
          <StepEditor
            key={index}
            index={index}
            step={step}
            disabled={!editable}
            onChange={(s) => setStep(index, s)}
            onRemove={index > 0 ? () => setForm({ ...form, steps: form.steps.filter((_, i) => i !== index) }) : undefined}
          />
        ))}
      </section>

      {/* 3. Contacts */}
      <section className={card} aria-labelledby="campaign-contacts">
        <h2 id="campaign-contacts" className="text-sm font-semibold text-white flex items-center gap-2">
          <Users className="w-4 h-4 text-purple-300" /> 3. Contacts
        </h2>
        {!campaign ? (
          <p className="text-xs text-slate-400">Create the campaign first, then add contacts.</p>
        ) : (
          <>
            <p className="text-xs text-slate-300">
              {campaign.counts.total} contacts:{' '}
              {editable && (
                <>
                  <span className="text-emerald-300">{campaign.counts.ready} ready</span>,{' '}
                </>
              )}
              <span className="text-amber-300">{campaign.counts.blocked} blocked</span>
            </p>
            {editable && (
              <ContactPicker
                campaignId={campaign.id}
                onAdded={(c, added) => {
                  applyCampaign(c);
                  loadRecipients(c.id, recipientFilter);
                  setMessage({ type: 'ok', text: `${added} contacts added and checked.` });
                }}
              />
            )}
            <div role="tablist" aria-label="Contact status" className="flex gap-1 text-xs">
              {(editable
                ? (['ALL', 'READY', 'BLOCKED'] as const)
                : (['ALL', 'ACTIVE', 'REPLIED', 'COMPLETED', 'BOUNCED', 'UNSUBSCRIBED', 'SKIPPED', 'BLOCKED'] as const)
              ).map((f) => (
                <button
                  key={f}
                  role="tab"
                  aria-selected={recipientFilter === f}
                  onClick={() => setRecipientFilter(f)}
                  className={`px-2.5 py-1 rounded-md border ${
                    recipientFilter === f ? 'bg-purple-600/30 border-purple-500 text-white' : 'border-slate-800 text-slate-400'
                  }`}
                >
                  {f === 'ALL' ? 'All' : RECIPIENT_STATUS_LABELS[f] ?? f}
                </button>
              ))}
            </div>
            {recipients.length === 0 ? (
              <p className="text-xs text-slate-500">No contacts here yet.</p>
            ) : (
              <ul className="max-h-80 overflow-y-auto divide-y divide-slate-800/60 border border-slate-800 rounded-lg">
                {recipients.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs">
                    {['READY', 'ACTIVE', 'COMPLETED', 'REPLIED'].includes(r.status) ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <AlertCircle className="w-3.5 h-3.5 text-amber-400" />
                    )}
                    <Link href={`/leads/${r.leadId}`} className="font-medium text-white hover:text-purple-300">
                      {r.businessName}
                    </Link>
                    <span className="text-slate-500">{r.country}</span>
                    <span className="font-mono text-[11px] text-slate-400">{r.email ?? '—'}</span>
                    {!['READY', 'BLOCKED'].includes(r.status) && (
                      <span className="text-slate-300">
                        {RECIPIENT_STATUS_LABELS[r.status] ?? r.status}
                        {r.currentStep > 0 ? ` · ${r.currentStep} sent` : ''}
                        {r.status === 'ACTIVE' && r.nextSendAt ? ` · next ${new Date(r.nextSendAt).toLocaleDateString()}` : ''}
                      </span>
                    )}
                    {r.openCount > 0 && <span className="text-slate-300">opened</span>}
                    {r.fileViewCount > 0 && <span className="text-sky-300">viewed PDF</span>}
                    {r.clickCount > 0 && (
                      <span className="text-sky-300">
                        {r.clickCount} {r.clickCount === 1 ? 'click' : 'clicks'}
                      </span>
                    )}
                    {r.blockReason && <span className="text-amber-300">{blockReasonLabel(r.blockReason, r.blockDetail)}</span>}
                    <span className="ml-auto flex gap-1.5">
                      {!editable && (
                        <button
                          onClick={() =>
                            campaign &&
                            emailCampaignApi
                              .timeline(campaign.id, r.id)
                              .then(setTimeline)
                              .catch((err: any) => setMessage({ type: 'error', text: err?.message || 'Could not load the history' }))
                          }
                          className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-200"
                        >
                          History
                        </button>
                      )}
                      <button
                        onClick={() => showPreview(r.id)}
                        className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-200 flex items-center gap-1"
                      >
                        <Eye className="w-3 h-3" /> Preview
                      </button>
                      {editable && (
                        <button
                          onClick={() => removeRecipient(r.id)}
                          aria-label={`Remove ${r.businessName}`}
                          className="px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-400 hover:text-rose-300"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>

      {timeline && <CampaignTimeline timeline={timeline} onClose={() => setTimeline(null)} />}

      {preview && (
        <section className={card} aria-labelledby="campaign-preview">
          <div className="flex items-center justify-between">
            <h2 id="campaign-preview" className="text-sm font-semibold text-white">
              Preview for {preview.businessName} ({preview.email ?? 'no email'})
            </h2>
            <button onClick={() => setPreview(null)} className="text-xs text-slate-400 hover:text-white">
              Close
            </button>
          </div>
          {preview.blockReason && (
            <p className="text-xs text-amber-300">Not sent to this contact: {blockReasonLabel(preview.blockReason, preview.blockDetail)}</p>
          )}
          {preview.emails.map((e) => (
            <div key={e.stepNumber} className="p-3 rounded-lg bg-slate-900/70 border border-slate-800 space-y-1.5">
              <p className="text-[11px] text-slate-500">
                {e.stepNumber === 1 ? 'First email' : `Follow-up ${e.stepNumber - 1} — ${e.delayDays} days later if no reply`}
              </p>
              <p className="text-xs font-semibold text-white">{e.subject}</p>
              <pre className="text-xs text-slate-300 whitespace-pre-wrap font-sans">{e.body}</pre>
              <p className="text-[11px] text-slate-500 italic">{preview.footerPreview}</p>
            </div>
          ))}
        </section>
      )}

      {/* 4. Review and approve */}
      {campaign && (
        <section className={card} aria-labelledby="campaign-review">
          <h2 id="campaign-review" className="text-sm font-semibold text-white flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-300" /> 4. Review and approve
          </h2>
          <p className="text-xs text-slate-400">
            Approval covers the whole campaign: these contacts, this text and these limits. If anything changes later, the
            campaign needs approval again. Every email is still checked once more just before it is sent.
          </p>
          <button
            onClick={runReview}
            disabled={isReviewing || !editable}
            className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 disabled:opacity-50 flex items-center gap-1.5"
          >
            {isReviewing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
            Check the campaign
          </button>

          {review && (
            <div className="space-y-3">
              <p className="text-xs text-slate-200">
                {review.counts.ready} contacts will get this campaign. {review.counts.blocked} are left out
                {Object.keys(review.counts.blockedByReason).length > 0 ? ':' : '.'}
              </p>
              {Object.keys(review.counts.blockedByReason).length > 0 && (
                <ul className="text-xs text-amber-200 list-disc pl-5">
                  {Object.entries(review.counts.blockedByReason).map(([reason, n]) => (
                    <li key={reason}>
                      {n} — {blockReasonLabel(reason)}
                    </li>
                  ))}
                </ul>
              )}
              {review.problems.length > 0 && (
                <ul role="alert" className="text-xs text-rose-300 list-disc pl-5">
                  {review.problems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              )}
              {review.canApprove &&
                (canApprove ? (
                  <div className="space-y-2">
                    <label className="flex items-start gap-2 text-xs text-slate-200">
                      <input type="checkbox" checked={confirmChecked} onChange={(e) => setConfirmChecked(e.target.checked)} />
                      <span>
                        I checked the contacts, the email text and the countries, and we may contact these businesses
                        {form.unknownBasisPolicy === 'TREAT_AS_LEGITIMATE_INTEREST'
                          ? ' (contacts without a recorded lawful basis are treated as legitimate interest)'
                          : ''}
                        .
                      </span>
                    </label>
                    <button
                      onClick={approve}
                      disabled={!confirmChecked || isReviewing}
                      className="px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-50"
                    >
                      Approve campaign
                    </button>
                  </div>
                ) : (
                  <p className="text-xs text-slate-400">A sales manager or admin approves campaigns.</p>
                ))}
            </div>
          )}
        </section>
      )}

      {/* 5. Sending */}
      {campaign && (
        <CampaignSendingPanel
          campaign={campaign}
          canDecide={canApprove}
          onChange={(c, text) => {
            applyCampaign(c);
            loadRecipients(c.id, recipientFilter);
            setMessage({ type: 'ok', text });
          }}
        />
      )}

      {/* 6. Report */}
      {campaign && !editable && (
        <CampaignReportPanel key={campaign.status} campaignId={campaign.id} canExport={hasPermission(Permissions.LEADS_EXPORT)} />
      )}
    </div>
  );
}

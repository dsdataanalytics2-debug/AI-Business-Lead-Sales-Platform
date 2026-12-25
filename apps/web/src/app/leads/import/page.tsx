'use client';

/**
 * Add the owner's own contacts: one business by hand, or a CSV list.
 * Every lead records where it came from and the lawful basis for contacting it.
 * Nothing is sent from here.
 */
import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Loader2, Upload, UserPlus, AlertCircle, CheckCircle2 } from 'lucide-react';
import { Permissions, type LeadImportReport } from '@leadmate/shared';
import { useAuth } from '@/lib/auth-context';
import { AppShell } from '@/components/layout/app-shell';
import { CountrySelect } from '@/components/country-select';
import { ContactsTabs } from '@/components/leads/contacts-tabs';
import { apiClient, ApiClientError } from '@/lib/api-client';

const LAWFUL_BASIS_OPTIONS = [
  { value: 'UNKNOWN', label: 'Not recorded yet' },
  { value: 'CONSENT', label: 'Consent (they asked to hear from us)' },
  { value: 'EXISTING_CUSTOMER', label: 'Existing customer' },
  { value: 'LEGITIMATE_INTEREST', label: 'Legitimate interest (B2B, documented)' }
] as const;

const REASON_TEXT: Record<string, string> = {
  MISSING_NAME: 'No business name',
  MISSING_CONTACT: 'No email, phone or website',
  INVALID_EMAIL: 'Email is not valid',
  DISPOSABLE_EMAIL: 'Throwaway email domain',
  INVALID_COUNTRY: 'Country missing or not a 2-letter code',
  NO_MAIL_SERVER: 'Email domain has no mail server',
  SUPPRESSED: 'On the suppression list (opted out / blocked)',
  ALREADY_IN_CRM: 'Already in the CRM',
  DUPLICATE_IN_FILE: 'Repeated in this file'
};

const MAX_FILE_BYTES = 1024 * 1024;

const inputClass =
  'w-full px-3 py-2 text-xs bg-slate-900 border border-slate-700 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500';
const labelClass = 'block text-xs font-medium text-slate-300 mb-1';

function errorText(err: unknown): string {
  if (err instanceof ApiClientError) {
    if (err.statusCode === 409 && err.code === 'SUPPRESSED_CONTACT') return 'This contact is on the suppression list.';
    if (err.statusCode === 409) return 'A lead with this email or website already exists.';
    if (err.fields && Object.keys(err.fields).length) return Object.values(err.fields).join(' ');
    return err.message;
  }
  return 'Something went wrong. Please try again.';
}

export default function LeadImportPage() {
  const { isAuthenticated, isLoading, hasPermission } = useAuth();
  const router = useRouter();
  const canWrite = hasPermission(Permissions.LEADS_WRITE);

  useEffect(() => {
    if (!isLoading && !isAuthenticated) router.push('/login');
  }, [isLoading, isAuthenticated, router]);

  if (isLoading || !isAuthenticated) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-slate-950">
        <Loader2 className="w-6 h-6 text-indigo-400 animate-spin" />
      </div>
    );
  }

  return (
    <AppShell>
      <div className="max-w-5xl mx-auto space-y-6">
        <div>
          <h1 className="text-xl font-bold text-slate-100 tracking-tight">Add your own contacts</h1>
          <p className="text-xs text-slate-400 mt-1">
            Add businesses you already know. Each one keeps where it came from and why you may contact it. Nothing is sent from
            this page.
          </p>
        </div>

        <ContactsTabs active="import" />

        <Link href="/send" lang="bn" className="block p-4 rounded-xl bg-indigo-950/50 border border-indigo-700 text-sm text-indigo-100 hover:border-indigo-400">
          অনেকজনকে email পাঠাতে চান? <span className="font-semibold underline">এখানে চাপুন</span>: CSV দিন, কী পাঠাবেন লিখুন, পাঠান।
        </Link>

        {!canWrite ? (
          <div className="p-4 rounded-xl bg-amber-950/40 border border-amber-800/60 text-xs text-amber-200">
            You do not have permission to add leads.
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <ManualLeadForm />
            <CsvImportForm />
          </div>
        )}
      </div>
    </AppShell>
  );
}

function ProvenanceFields(props: {
  sourceNote: string;
  setSourceNote: (v: string) => void;
  lawfulBasis: string;
  setLawfulBasis: (v: string) => void;
  consentNote: string;
  setConsentNote: (v: string) => void;
  idPrefix: string;
}) {
  return (
    <>
      <div>
        <label htmlFor={`${props.idPrefix}-source`} className={labelClass}>
          Where did this come from? *
        </label>
        <input
          id={`${props.idPrefix}-source`}
          className={inputClass}
          value={props.sourceNote}
          onChange={(e) => props.setSourceNote(e.target.value)}
          placeholder="e.g. Trade fair Berlin 2026, our customer list"
          maxLength={300}
          required
        />
      </div>
      <div>
        <label htmlFor={`${props.idPrefix}-basis`} className={labelClass}>
          Reason you may contact them
        </label>
        <select
          id={`${props.idPrefix}-basis`}
          className={inputClass}
          value={props.lawfulBasis}
          onChange={(e) => props.setLawfulBasis(e.target.value)}
        >
          {LAWFUL_BASIS_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
      {props.lawfulBasis !== 'UNKNOWN' && (
        <div>
          <label htmlFor={`${props.idPrefix}-consent`} className={labelClass}>
            Note (how / when)
          </label>
          <input
            id={`${props.idPrefix}-consent`}
            className={inputClass}
            value={props.consentNote}
            onChange={(e) => props.setConsentNote(e.target.value)}
            maxLength={500}
          />
        </div>
      )}
    </>
  );
}

function ManualLeadForm() {
  const [form, setForm] = useState({ name: '', email: '', phone: '', website: '', city: '', country: '', category: '' });
  const [sourceNote, setSourceNote] = useState('');
  const [lawfulBasis, setLawfulBasis] = useState('UNKNOWN');
  const [consentNote, setConsentNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdId, setCreatedId] = useState<string | null>(null);

  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setCreatedId(null);
    try {
      const payload: Record<string, unknown> = { name: form.name, country: form.country, sourceNote, lawfulBasis };
      for (const key of ['email', 'phone', 'website', 'city', 'category'] as const) {
        if (form[key].trim()) payload[key] = form[key].trim();
      }
      if (lawfulBasis !== 'UNKNOWN' && consentNote.trim()) payload.consentNote = consentNote.trim();
      const res = await apiClient.createLead(payload);
      setCreatedId(res.data.leadId);
      setForm({ name: '', email: '', phone: '', website: '', city: '', country: form.country, category: form.category });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="p-5 rounded-xl bg-slate-950/60 border border-slate-800 space-y-3">
      <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
        <UserPlus className="w-4 h-4 text-indigo-400" /> Add one business
      </h2>
      <div>
        <label htmlFor="m-name" className={labelClass}>Business name *</label>
        <input id="m-name" className={inputClass} value={form.name} onChange={set('name')} maxLength={200} required />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="m-email" className={labelClass}>Email</label>
          <input id="m-email" type="email" className={inputClass} value={form.email} onChange={set('email')} />
        </div>
        <div>
          <label htmlFor="m-phone" className={labelClass}>Phone (+country code)</label>
          <input id="m-phone" className={inputClass} value={form.phone} onChange={set('phone')} placeholder="+49 30 123456" />
        </div>
        <div>
          <label htmlFor="m-website" className={labelClass}>Website</label>
          <input id="m-website" className={inputClass} value={form.website} onChange={set('website')} />
        </div>
        <div>
          <label htmlFor="m-category" className={labelClass}>Category</label>
          <input id="m-category" className={inputClass} value={form.category} onChange={set('category')} />
        </div>
        <div>
          <label htmlFor="m-city" className={labelClass}>City</label>
          <input id="m-city" className={inputClass} value={form.city} onChange={set('city')} />
        </div>
        <div>
          <label htmlFor="m-country" className={labelClass}>Country *</label>
          <CountrySelect
            id="m-country"
            className={inputClass}
            value={form.country}
            onChange={(country) => setForm((f) => ({ ...f, country }))}
            emptyLabel="Choose a country"
            required
          />
        </div>
      </div>
      <ProvenanceFields
        idPrefix="m"
        sourceNote={sourceNote}
        setSourceNote={setSourceNote}
        lawfulBasis={lawfulBasis}
        setLawfulBasis={setLawfulBasis}
        consentNote={consentNote}
        setConsentNote={setConsentNote}
      />
      {error && (
        <p role="alert" className="text-xs text-rose-300 flex items-center gap-1.5">
          <AlertCircle className="w-3.5 h-3.5" /> {error}
        </p>
      )}
      {createdId && (
        <p className="text-xs text-emerald-300 flex items-center gap-1.5">
          <CheckCircle2 className="w-3.5 h-3.5" /> Lead added.{' '}
          <Link href={`/leads/${createdId}`} className="underline">Open it</Link>
        </p>
      )}
      <button
        type="submit"
        disabled={busy}
        className="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 rounded-lg inline-flex items-center gap-2"
      >
        {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />} Add lead
      </button>
    </form>
  );
}

function CsvImportForm() {
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState('');
  const [defaultCountry, setDefaultCountry] = useState('');
  const [defaultCategory, setDefaultCategory] = useState('');
  const [checkMx, setCheckMx] = useState(true);
  const [sourceNote, setSourceNote] = useState('');
  const [lawfulBasis, setLawfulBasis] = useState('UNKNOWN');
  const [consentNote, setConsentNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<LeadImportReport | null>(null);

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    setReport(null);
    setError(null);
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      setError('The file is larger than 1 MB. Split it into smaller files.');
      return;
    }
    setFileName(file.name);
    setCsv(await file.text());
  }

  async function run(dryRun: boolean) {
    setBusy(true);
    setError(null);
    try {
      const payload: Record<string, unknown> = { csv, sourceNote, lawfulBasis, checkMx, dryRun };
      if (defaultCountry.trim()) payload.defaultCountry = defaultCountry.trim();
      if (defaultCategory.trim()) payload.defaultCategory = defaultCategory.trim();
      if (lawfulBasis !== 'UNKNOWN' && consentNote.trim()) payload.consentNote = consentNote.trim();
      const res = await apiClient.importLeads(payload);
      setReport(res.data);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const ready = csv.length > 0 && sourceNote.trim().length > 0 && !busy;

  return (
    <div className="p-5 rounded-xl bg-slate-950/60 border border-slate-800 space-y-3">
      <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
        <Upload className="w-4 h-4 text-indigo-400" /> Import a CSV list
      </h2>
      <p className="text-[11px] text-slate-400">
        Columns: name (or company), email, phone, website, city, country, category. Comma or semicolon separated, up to
        1000 rows / 1 MB.
      </p>
      <div>
        <label htmlFor="c-file" className={labelClass}>CSV file *</label>
        <input id="c-file" type="file" accept=".csv,text/csv" onChange={onFile} className="text-xs text-slate-300" />
        {fileName && <p className="text-[11px] text-slate-500 mt-1">{fileName}</p>}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="c-country" className={labelClass}>Country if a row has none</label>
          <CountrySelect id="c-country" className={inputClass} value={defaultCountry} onChange={setDefaultCountry} emptyLabel="None" />
        </div>
        <div>
          <label htmlFor="c-category" className={labelClass}>Category if a row has none</label>
          <input id="c-category" className={inputClass} value={defaultCategory} onChange={(e) => setDefaultCategory(e.target.value)} />
        </div>
      </div>
      <label className="flex items-center gap-2 text-xs text-slate-300">
        <input type="checkbox" checked={checkMx} onChange={(e) => setCheckMx(e.target.checked)} />
        Skip emails whose domain has no mail server (MX check, up to 100 domains)
      </label>
      <ProvenanceFields
        idPrefix="c"
        sourceNote={sourceNote}
        setSourceNote={setSourceNote}
        lawfulBasis={lawfulBasis}
        setLawfulBasis={setLawfulBasis}
        consentNote={consentNote}
        setConsentNote={setConsentNote}
      />
      {error && (
        <p role="alert" className="text-xs text-rose-300 flex items-center gap-1.5">
          <AlertCircle className="w-3.5 h-3.5" /> {error}
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="button"
          disabled={!ready}
          onClick={() => run(true)}
          className="px-4 py-2 text-xs font-semibold text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700 disabled:opacity-50 rounded-lg"
        >
          Check file
        </button>
        <button
          type="button"
          disabled={!ready}
          onClick={() => run(false)}
          className="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 rounded-lg inline-flex items-center gap-2"
        >
          {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />} Import
        </button>
      </div>
      {report && <ImportReportView report={report} />}
    </div>
  );
}

function ImportReportView({ report }: { report: LeadImportReport }) {
  const issues = [...report.duplicates, ...report.rejected].sort((a, b) => a.row - b.row);
  return (
    <div className="mt-2 p-3 rounded-lg bg-slate-900 border border-slate-800 space-y-2" data-testid="import-report">
      <p className="text-xs text-slate-200">
        {report.dryRun ? 'Check only, nothing saved. ' : ''}
        {report.totalRows} rows: <span className="text-emerald-300">{report.created} {report.dryRun ? 'would be added' : 'added'}</span>,{' '}
        <span className="text-amber-300">{report.duplicates.length} duplicates</span>,{' '}
        <span className="text-rose-300">{report.rejected.length} skipped</span>
      </p>
      {issues.length > 0 && (
        <ul className="max-h-48 overflow-auto text-[11px] text-slate-400 space-y-0.5">
          {issues.map((i) => (
            <li key={`${i.row}-${i.reason}`}>
              Row {i.row}: {REASON_TEXT[i.reason] ?? i.reason}
              {i.existingLeadId && (
                <>
                  {' '}
                  (<Link href={`/leads/${i.existingLeadId}`} className="underline">existing lead</Link>)
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

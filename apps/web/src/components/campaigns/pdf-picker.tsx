'use client';

/** Choose one PDF for a campaign. Customers get it as a link, so views can be counted. */
import React, { useEffect, useRef, useState } from 'react';
import { FileText, Loader2, X } from 'lucide-react';
import { EMAIL_CAMPAIGN_FILE_MAX_BYTES, type EmailCampaignFileDto } from '@leadmate/shared';
import { emailCampaignApi } from '@/lib/email-campaign-api';

const TEXT = {
  bn: {
    choose: 'PDF বাছুন',
    change: 'অন্য PDF দিন',
    remove: 'PDF বাদ দিন',
    view: 'দেখুন',
    offline: 'App এখনো online না, তাই এই PDF-এর link customer খুলতে পারবেন না। App online হলে PDF দিয়ে পাঠানো যাবে।',
    big: 'PDF-টা ১০ MB-এর বেশি বড়। ছোট করে দিন।',
    notPdf: 'এটা PDF file না। PDF file দিন।',
    failed: 'PDF upload হয়নি। একটু পরে আবার চেষ্টা করুন।'
  },
  en: {
    choose: 'Choose a PDF',
    change: 'Change PDF',
    remove: 'Remove PDF',
    view: 'View',
    offline: 'The app is not online yet, so customers could not open this PDF. A campaign with a PDF can be sent once the app is online.',
    big: 'The PDF is larger than 10 MB.',
    notPdf: 'This file is not a PDF.',
    failed: 'The PDF could not be uploaded. Please try again.'
  }
};

export function PdfPicker(props: {
  file: EmailCampaignFileDto | null;
  onFile: (file: EmailCampaignFileDto | null) => void;
  lang: 'bn' | 'en';
  disabled?: boolean;
  onBusy?: (busy: boolean) => void;
}) {
  const t = TEXT[props.lang];
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [trackingReady, setTrackingReady] = useState(true);

  useEffect(() => {
    let active = true;
    emailCampaignApi.senderStatus().then((s) => active && setTrackingReady(s.trackingReady), () => undefined);
    return () => {
      active = false;
    };
  }, []);

  async function upload(file: File) {
    setError(null);
    if (file.size > EMAIL_CAMPAIGN_FILE_MAX_BYTES) return setError(t.big);
    if (!/\.pdf$/i.test(file.name)) return setError(t.notPdf);
    setBusy(true);
    props.onBusy?.(true);
    try {
      props.onFile(await emailCampaignApi.uploadFile(file));
    } catch (err) {
      setError(/not a PDF/i.test((err as Error).message) ? t.notPdf : t.failed);
    } finally {
      setBusy(false);
      props.onBusy?.(false);
    }
  }

  const button = 'px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-100 inline-flex items-center gap-2';
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        {props.file && (
          <a href={emailCampaignApi.fileUrl(props.file.id)} target="_blank" rel="noopener" className="inline-flex items-center gap-2 text-slate-100 underline decoration-slate-500 break-all">
            <FileText className="w-5 h-5 shrink-0 text-rose-300" /> {props.file.fileName} ({t.view})
          </a>
        )}
        <button type="button" className={button} disabled={busy || props.disabled} onClick={() => inputRef.current?.click()}>
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileText className="w-4 h-4" />} {props.file ? t.change : t.choose}
        </button>
        {props.file && (
          <button type="button" className={button} disabled={busy || props.disabled} onClick={() => props.onFile(null)}>
            <X className="w-4 h-4" /> {t.remove}
          </button>
        )}
        <input
          ref={inputRef}
          type="file"
          accept="application/pdf,.pdf"
          className="hidden"
          data-testid="pdf-input"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void upload(file);
          }}
        />
      </div>
      {props.file && !trackingReady && <p className="text-amber-200">{t.offline}</p>}
      {error && (
        <p role="alert" className="text-rose-300">
          {error}
        </p>
      )}
    </div>
  );
}

'use client';

/** A red box while campaign emails are not going out. Shows nothing when all is well. */
import React, { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { CampaignSenderStatus } from '@leadmate/shared';
import { emailCampaignApi } from '@/lib/email-campaign-api';

const CHECK_EVERY_MS = 30_000;
/** The worker needs a few seconds after a restart, so a bad answer is checked once more first. */
const RECHECK_MS = 6_000;

const WHAT_TO_DO: Record<Exclude<CampaignSenderStatus, 'RUNNING'>, string> = {
  REDIS_DOWN: 'Memurai (Redis) বন্ধ আছে। PowerShell "Run as administrator" দিয়ে খুলে লিখুন: Start-Service Memurai',
  SENDER_DOWN: 'App-এর যে অংশ email পাঠায়, সেটা চলছে না। App বন্ধ করে আবার চালান (Ctrl+C, তারপর npm run dev)।',
  SWITCHED_OFF: 'Campaign email পাঠানো settings-এ বন্ধ রাখা আছে (CAMPAIGN_SENDING_ENABLED)।'
};

export function SenderWarningBox({ status }: { status: CampaignSenderStatus | null }) {
  if (!status || status === 'RUNNING') return null;
  return (
    <div role="alert" lang="bn" className="mb-6 flex items-start gap-3 p-4 md:p-5 rounded-xl bg-rose-950/60 border border-rose-700 text-rose-50">
      <AlertTriangle className="w-6 h-6 mt-0.5 shrink-0 text-rose-300" />
      <div className="min-w-0 space-y-1">
        <p className="text-lg font-bold">এখন কোনো email যাচ্ছে না</p>
        <p className="text-base break-words">{WHAT_TO_DO[status]}</p>
        <p className="text-base text-rose-200">আপনার campaign হারায়নি। ঠিক হলে বাকি email নিজে থেকেই যাবে, তাই আবার নতুন করে বানাবেন না।</p>
      </div>
    </div>
  );
}

export function SenderWarning() {
  const [status, setStatus] = useState<CampaignSenderStatus | null>(null);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let badBefore = false;
    const check = async () => {
      // An unreachable API is reported by the page itself.
      const next = await emailCampaignApi.senderStatus().then((r) => r.status, () => null);
      if (!active) return;
      const bad = next !== null && next !== 'RUNNING';
      if (!bad || badBefore) setStatus(next);
      timer = setTimeout(check, bad && !badBefore ? RECHECK_MS : CHECK_EVERY_MS);
      badBefore = bad;
    };
    void check();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, []);

  return <SenderWarningBox status={status} />;
}

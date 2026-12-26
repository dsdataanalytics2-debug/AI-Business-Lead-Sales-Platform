'use client';

import React from 'react';
import { useParams } from 'next/navigation';
import { SenderWarning } from '@/components/easy/sender-warning';
import { AppShell } from '@/components/layout/app-shell';
import { EmailCampaignBuilder } from '@/components/campaigns/email-campaign-builder';

/** /campaigns/new creates a campaign; /campaigns/<id> edits, checks and approves one. */
export default function EmailCampaignPage() {
  const params = useParams<{ id: string }>();
  const id = params?.id && params.id !== 'new' ? params.id : null;
  return (
    <AppShell>
      <SenderWarning />
      <EmailCampaignBuilder key={id ?? 'new'} campaignId={id} />
    </AppShell>
  );
}

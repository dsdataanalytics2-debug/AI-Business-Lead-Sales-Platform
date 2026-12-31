import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Role, type EmailCampaignDto } from '@leadmate/shared';
import { EmailCampaignList } from '../components/campaigns/email-campaign-list.js';
import { EmailCampaignBuilder } from '../components/campaigns/email-campaign-builder.js';
import CampaignsPage from '../app/campaigns/page.js';
import { CampaignSendingPanel, describeSchedule } from '../components/campaigns/campaign-sending-panel.js';
import {
  blockReasonLabel,
  parseCountryInput,
  DEFAULT_CAMPAIGN_STEPS,
  BLOCK_REASON_LABELS
} from '../lib/email-campaign-api.js';
import { CAMPAIGN_TEMPLATE_VARIABLES, findUnknownTemplateVariables } from '@leadmate/core';

vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({
    user: { id: 'u1', name: 'Manager', role: Role.SALES_MANAGER },
    hasPermission: () => true,
    logout: vi.fn(),
    isLoading: false,
    isAuthenticated: true
  })
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/campaigns',
  useParams: () => ({ id: 'new' })
}));

vi.mock('@/lib/api-client', () => ({
  apiClient: {
    listProducts: vi.fn().mockResolvedValue({ products: [], total: 0, page: 1, totalPages: 1 }),
    leads: { list: vi.fn() },
    getCampaigns: vi.fn().mockResolvedValue({ data: [] })
  },
  request: vi.fn()
}));

vi.mock('@/lib/demo-library-api', () => ({ demoLibraryApi: { list: vi.fn().mockResolvedValue([]) } }));

const campaign: EmailCampaignDto = {
  id: 'c1',
  organizationId: 'o1',
  name: 'Germany restaurants',
  status: 'APPROVED',
  productId: null,
  productName: null,
  demoLibraryItemId: null,
  demoTitle: null,
  allowedCountries: ['DE', 'AT'],
  unknownBasisPolicy: 'BLOCK',
  dailyLimit: 60,
  timezone: 'Europe/Berlin',
  sendWindowStart: '09:00',
  sendWindowEnd: '17:00',
  sendDays: [1, 2, 3, 4, 5],
  pauseReason: null,
  trackClicks: true,
  trackOpens: true,
  file: null,
  sender: null,
  startedAt: null,
  pausedAt: null,
  completedAt: null,
  cancelledAt: null,
  approvedAt: '2026-12-25',
  approvedByName: 'Manager',
  createdAt: '2026-12-25',
  updatedAt: '2026-12-25',
  steps: [
    { id: 's1', stepNumber: 1, delayDays: 0, subjectTemplate: 'Hi', bodyTemplate: 'Text' },
    { id: 's2', stepNumber: 2, delayDays: 3, subjectTemplate: 'Re: Hi', bodyTemplate: 'Again' }
  ],
  counts: { total: 10, ready: 7, blocked: 3, blockedByReason: { NO_EMAIL: 3 }, byStatus: { READY: 7, BLOCKED: 3 } },
  sendStats: { queued: 0, sent: 0, delivered: 0, bounced: 0, complained: 0, failed: 0, skipped: 0, clickedContacts: 0, repliedContacts: 0, today: 0 }
};

describe('Email campaigns UI', () => {
  it('opens Campaigns on the email campaigns tab, with the old draft batches as a second tab', () => {
    const html = renderToStaticMarkup(<CampaignsPage />);
    expect(html).toContain('Email campaigns');
    expect(html).toContain('AI draft batches');
    expect(html).toContain('New email campaign');
    expect(html).toContain('Nothing is sent until a manager reviews and approves');
  });

  it('lists campaigns with status, follow-ups and contact counts', () => {
    const html = renderToStaticMarkup(<EmailCampaignList initialCampaigns={[campaign]} />);
    expect(html).toContain('href="/campaigns/c1"');
    expect(html).toContain('Approved — ready to start');
    expect(html).toContain('1 email + 1 follow-up');
    expect(html).toContain('60 / day');
    expect(html).toContain('DE, AT');
  });

  it('shows the four builder steps for a new campaign', () => {
    const html = renderToStaticMarkup(<EmailCampaignBuilder campaignId={null} />);
    expect(html).toContain('New email campaign');
    expect(html).toContain('1. Settings');
    expect(html).toContain('2. Emails');
    expect(html).toContain('3. Contacts');
    expect(html).toContain('Create the campaign first, then add contacts.');
    expect(html).toContain('Leave them out (safest)');
    expect(html).toContain('Create campaign');
  });

  it('starter emails use only supported variables', () => {
    for (const step of DEFAULT_CAMPAIGN_STEPS) {
      expect(findUnknownTemplateVariables(step.subjectTemplate + step.bodyTemplate)).toEqual([]);
    }
    expect(CAMPAIGN_TEMPLATE_VARIABLES).toContain('demo_link');
  });

  it('explains every block reason and parses country codes', () => {
    for (const reason of ['NO_EMAIL', 'INVALID_EMAIL', 'SUPPRESSED', 'LAWFUL_BASIS_UNKNOWN', 'COUNTRY_NOT_ALLOWED', 'DUPLICATE_EMAIL', 'MISSING_FIELD']) {
      expect(BLOCK_REASON_LABELS[reason]).toBeTruthy();
    }
    expect(blockReasonLabel('COUNTRY_NOT_ALLOWED', 'US')).toBe('Country not allowed in this campaign (US)');
    expect(parseCountryInput('de, at;fr  GBR x DE')).toEqual(['DE', 'AT', 'FR']);
  });

  it('an approved campaign starts only after the manager confirms; others are told who starts it', () => {
    const html = renderToStaticMarkup(<CampaignSendingPanel campaign={campaign} canDecide onChange={() => {}} />);
    expect(html).toContain('5. Sending');
    expect(html).toContain('Start sending to the 7 ready contacts');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*Start sending/);
    expect(html).toContain('Mon, Tue, Wed, Thu, Fri · 09:00–17:00 (Europe/Berlin)');
    const viewer = renderToStaticMarkup(<CampaignSendingPanel campaign={campaign} canDecide={false} onChange={() => {}} />);
    expect(viewer).toContain('A sales manager or admin starts the campaign.');
    expect(viewer).not.toContain('Start sending to');
  });

  it('a paused campaign shows why it paused, its numbers, and Resume', () => {
    const paused: EmailCampaignDto = {
      ...campaign,
      status: 'PAUSED',
      pauseReason: 'Paused automatically: 3 of 40 emails bounced (7.5%). Remove bad addresses before resuming.',
      counts: { ...campaign.counts, byStatus: { ACTIVE: 30, BOUNCED: 3, COMPLETED: 4, REPLIED: 2 } },
      sendStats: { queued: 0, sent: 40, delivered: 35, bounced: 3, complained: 0, failed: 0, skipped: 2, clickedContacts: 6, repliedContacts: 2, today: 12 }
    };
    const html = renderToStaticMarkup(<CampaignSendingPanel campaign={paused} canDecide onChange={() => {}} />);
    expect(html).toContain('3 of 40 emails bounced');
    expect(html).toContain('Clicked a link');
    expect(html).toContain('2 replied');
    expect(html).toContain('Resume');
    expect(html).toContain('Cancel campaign');
    expect(html).toContain('30 contacts still in the sequence');
    expect(html).not.toContain('Start sending');
  });

  it('describes the sending days in order', () => {
    expect(describeSchedule({ sendDays: [5, 1, 3], sendWindowStart: '08:00', sendWindowEnd: '12:00', timezone: 'Europe/Paris' })).toBe(
      'Mon, Wed, Fri · 08:00–12:00 (Europe/Paris)'
    );
  });
});

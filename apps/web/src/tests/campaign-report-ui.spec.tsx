import React from 'react';
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { EmailCampaignStatus, type EmailCampaignReportDto } from '@leadmate/shared';
import { CampaignReportView, CampaignTimeline, fillDays, percent } from '../components/campaigns/campaign-report-panel';

const report: EmailCampaignReportDto = {
  campaignId: 'c1',
  name: 'Cafes',
  status: EmailCampaignStatus.RUNNING,
  timezone: 'Europe/Berlin',
  trackClicks: true,
  startedAt: null,
  completedAt: null,
  totals: { contacts: 100, contacted: 80, clicked: 6, replied: 4, unsubscribed: 1, bounced: 2, emailsSent: 120, complained: 0, failed: 0, autoReplies: 3, openReplies: 2 },
  steps: [{ stepNumber: 1, subject: 'Hi', sent: 80, bounced: 2, clicked: 5, replied: 3 }],
  days: [
    { date: '2026-12-21', sent: 50, clicked: 2, replied: 1 },
    { date: '2026-12-23', sent: 70, clicked: 4, replied: 3 }
  ],
  links: [{ url: 'https://demo.example', clicks: 9, contacts: 6 }],
  topics: [{ topic: 'PRICE_REQUEST', replies: 2 }],
  countries: [{ country: 'DE', contacted: 80, clicked: 6, replied: 4, unsubscribed: 1, bounced: 2 }]
};

describe('Campaign report UI', () => {
  it('shows rates of contacted people, tables and the days', () => {
    const html = renderToStaticMarkup(<CampaignReportView report={report} />);
    expect(html).toContain('7.5% of contacted');
    expect(html).toContain('2 replies waiting for an answer');
    expect(html).toContain('aria-label="2026-12-22: 0"');
    expect(html).toContain('Asks the price');
  });

  it('hides clicks when they are not counted, and explains an empty report', () => {
    expect(renderToStaticMarkup(<CampaignReportView report={{ ...report, trackClicks: false }} />)).not.toContain('Clicked a link');
    expect(renderToStaticMarkup(<CampaignReportView report={{ ...report, totals: { ...report.totals, emailsSent: 0 } }} />)).toContain('No email has been sent yet');
    expect(percent(0, 0)).toBe('–');
    expect(fillDays([{ ...report.days[0], date: '2026-01-01' }, report.days[1]])).toHaveLength(60);
  });

  it('shows the history of a contact as text', () => {
    const html = renderToStaticMarkup(
      <CampaignTimeline
        onClose={() => {}}
        timeline={{ recipientId: 'r', leadId: 'l', businessName: 'Cafe', email: 'a@b.example', status: 'REPLIED', events: [{ type: 'REPLIED', at: '2026-12-23T10:00:00Z', title: 'Replied', detail: '<i>yes</i>' }] }}
      />
    );
    expect(html).toContain('&lt;i&gt;yes');
  });
});

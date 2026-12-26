import React from 'react';
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { EmailCampaignStatus, type EmailCampaignReportDto } from '@leadmate/shared';
import { EmailResultsCards } from '../components/campaigns/email-results';
import { CampaignReportView, CampaignTimeline, fillDays, percent } from '../components/campaigns/campaign-report-panel';

const report: EmailCampaignReportDto = {
  campaignId: 'c1',
  name: 'Cafes',
  status: EmailCampaignStatus.RUNNING,
  timezone: 'Europe/Berlin',
  trackClicks: true,
  trackOpens: true,
  fileName: 'Prices.pdf',
  trackingReady: true,
  startedAt: null,
  completedAt: null,
  totals: { contacts: 100, contacted: 80, openTracked: 50, opened: 20, clickTracked: 80, clicked: 6, pdfSent: 80, pdfViewed: 12, replied: 4, unsubscribed: 1, bounced: 2, emailsSent: 120, complained: 0, failed: 0, autoReplies: 3, openReplies: 2 },
  steps: [{ stepNumber: 1, subject: 'Hi', sent: 80, bounced: 2, opened: 20, clicked: 5, pdfViewed: 12, replied: 3 }],
  days: [
    { date: '2026-12-21', sent: 50, opened: 8, clicked: 2, pdfViewed: 5, replied: 1 },
    { date: '2026-12-23', sent: 70, opened: 12, clicked: 4, pdfViewed: 7, replied: 3 }
  ],
  links: [{ url: 'https://demo.example', clicks: 9, contacts: 6 }],
  topics: [{ topic: 'PRICE_REQUEST', replies: 2 }],
  countries: [{ country: 'DE', contacted: 80, opened: 0, clicked: 6, pdfViewed: 12, replied: 4, unsubscribed: 1, bounced: 2 }]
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

  it('shows opens and PDF views as shares of the contacts that could be counted', () => {
    const html = renderToStaticMarkup(<CampaignReportView report={report} />);
    expect(html).toContain('40% of 50 counted');
    expect(html).toContain('15% of contacted');
    expect(html).toContain('Contacts who first viewed the PDF');
    expect(html).toContain('Opens are approximate');
  });

  it('says that nothing is counted yet instead of showing zero', () => {
    const none = { openTracked: 0, opened: 0, clickTracked: 0, clicked: 0, pdfSent: 0, pdfViewed: 0 };
    const offline = renderToStaticMarkup(<CampaignReportView report={{ ...report, trackingReady: false, totals: { ...report.totals, ...none } }} />);
    expect(offline.match(/Not counted yet: starts when the app is online/g)).toHaveLength(3);
    const europe = renderToStaticMarkup(<CampaignReportView report={{ ...report, totals: { ...report.totals, openTracked: 0, opened: 0 } }} />);
    expect(europe).toContain('Not counted for contacts in Europe');
  });

  it('compares opens, clicks, PDF views and replies with the period before', () => {
    const current = { from: '2026-11-26T00:00:00Z', to: '2026-12-26T00:00:00Z', sent: 200, openTracked: 100, opened: 56, clickTracked: 200, clicked: 10, pdfSent: 0, pdfViewed: 0, replied: 8 };
    const previous = { ...current, from: '2026-10-27T00:00:00Z', to: '2026-11-26T00:00:00Z', opened: 40, clicked: 20 };
    const html = renderToStaticMarkup(<EmailResultsCards results={{ days: 30, trackingReady: true, current, previous }} />);
    expect(html).toContain('৫৬%');
    expect(html).toContain('১০০টি email-এর মধ্যে ৫৬টি খোলা');
    expect(html).toContain('▲ বেড়েছে');
    expect(html).toContain('▼ কমেছে');
    expect(html).toContain('PDF দিয়ে কোনো email যায়নি');
    expect(html).not.toContain('online না');
    const offline = renderToStaticMarkup(<EmailResultsCards results={{ days: 30, trackingReady: false, current: { ...current, openTracked: 0, opened: 0 }, previous }} />);
    expect(offline).toContain('এখনো গোনা হচ্ছে না');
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

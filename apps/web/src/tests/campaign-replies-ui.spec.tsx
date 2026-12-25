import React from 'react';
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CampaignReplyDetailDto } from '@leadmate/shared';
import { CampaignRepliesInbox, ReplyDetail } from '../components/campaigns/campaign-replies-inbox';

const reply: CampaignReplyDetailDto = {
  id: 'r1',
  campaignId: 'c1',
  campaignName: 'Cafes in Berlin',
  recipientId: 'p1',
  leadId: 'l1',
  businessName: 'Cafe Eins',
  fromEmail: 'chef@cafe.example',
  subject: 'Re: Hello',
  snippet: 'What does it cost?',
  classification: 'PRICE_REQUEST',
  isAutoReply: false,
  status: 'OPEN',
  receivedAt: '2026-12-25T10:00:00Z',
  answerStatus: 'DRAFT',
  city: 'Berlin',
  country: 'DE',
  conversation: [
    { kind: 'OUR_EMAIL', at: '2026-12-24T10:00:00Z', subject: 'Hello', body: 'Our demo' },
    { kind: 'REPLY', at: '2026-12-25T10:00:00Z', subject: 'Re: Hello', body: '<b>What</b> does it cost?' }
  ],
  answer: {
    id: 'a1',
    status: 'DRAFT',
    source: 'AI',
    model: 'm',
    subject: 'Re: Hello',
    body: 'A colleague will confirm the price.',
    warnings: ['The AI had no information for: price'],
    toEmail: 'chef@cafe.example',
    approvedAt: null,
    approvedByName: null,
    sentAt: null,
    safeError: null,
    updatedAt: '2026-12-25T10:05:00Z'
  },
  suppressed: false,
  cannotAnswerReason: null
};

const html = (r: CampaignReplyDetailDto) => renderToStaticMarkup(<ReplyDetail reply={r} onChange={() => {}} />);
const buttonTag = (markup: string, label: string) => markup.slice(0, markup.indexOf(label)).split('<button').at(-1)!;

describe('Campaign replies UI', () => {
  it('shows the list with topic, campaign and answer state', () => {
    const list = renderToStaticMarkup(
      <CampaignRepliesInbox initial={{ replies: [reply], counts: { OPEN: 1, ANSWERED: 4, CLOSED: 2 }, total: 1, page: 1, totalPages: 1 }} />
    );
    expect(list).toContain('To answer (1)');
    expect(list).toContain('Asks the price');
    expect(list).toContain('Draft — not sent');
  });

  it('an AI draft shows what to check and cannot be sent before the person confirms', () => {
    const out = html(reply);
    expect(out).toContain('written by AI');
    expect(out).toContain('The AI had no information for: price');
    expect(buttonTag(out, 'Approve and send')).toContain('disabled=""');
    expect(out).toContain('&lt;b&gt;What&lt;/b&gt;'); // customer text is never HTML
  });

  it('a suppressed contact cannot be answered', () => {
    const out = html({ ...reply, answer: null, suppressed: true, cannotAnswerReason: 'This contact asked for no more email or is on the suppression list.' });
    expect(out).toContain('asked for no more email');
    expect(out).not.toContain('Write a draft with AI');
    expect(out).not.toContain('Approve and send');
  });

  it('an approved answer can only be taken back; a sent one only read', () => {
    const approved = html({ ...reply, answer: { ...reply.answer!, status: 'APPROVED', approvedByName: 'Rahim' } });
    expect(approved).toContain('Take back and edit');
    expect(approved).toContain('approved by Rahim');
    expect(approved).not.toContain('<textarea');
    const sent = html({ ...reply, status: 'ANSWERED', answer: { ...reply.answer!, status: 'SENT', sentAt: '2026-12-25T11:00:00Z' } });
    expect(sent).not.toContain('Take back and edit');
    expect(sent).not.toContain('Approve and send');
  });
});

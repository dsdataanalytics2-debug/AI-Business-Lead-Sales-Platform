import { describe, it, expect } from 'vitest';
import {
  renderCampaignTemplate,
  findUnknownTemplateVariables,
  hasBrokenPlaceholder,
  toSubjectLine
} from '../campaigns/campaign-template.js';
import {
  checkCampaignRecipient,
  pickRecipientEmail,
  renderCampaignEmails,
  CampaignBlockReason
} from '../campaigns/campaign-recipient.js';
import { computeCampaignApprovalHash } from '../campaigns/campaign-approval.js';

describe('Campaign templates', () => {
  it('fills variables, uses defaults and reports missing values once', () => {
    const out = renderCampaignTemplate('Hi {{business_name}} in {{ city | your city }}, {{category}} {{category}}', {
      business_name: '  Berlin   Bistro ',
      city: '',
      category: null
    });
    expect(out.text).toBe('Hi Berlin Bistro in your city,  ');
    expect(out.missing).toEqual(['category']);
  });

  it('finds unknown variables and unclosed placeholders', () => {
    expect(findUnknownTemplateVariables('{{business_name}} {{first_name}} {{FIRST_NAME}}')).toEqual(['first_name']);
    expect(hasBrokenPlaceholder('Hello {{city')).toBe(true);
    expect(hasBrokenPlaceholder('Hello {{ }}')).toBe(true);
    expect(hasBrokenPlaceholder('Hello {{city|there}}')).toBe(false);
  });

  it('keeps subjects on one line', () => {
    expect(toSubjectLine('Offer for\r\nBcc: x@y.z  you')).toBe('Offer for Bcc: x@y.z you');
  });

  it('renders every step in order', () => {
    const emails = renderCampaignEmails(
      [
        { stepNumber: 2, subjectTemplate: 'Re: {{business_name}}', bodyTemplate: 'Follow up' },
        { stepNumber: 1, subjectTemplate: 'For {{business_name}}', bodyTemplate: 'Demo: {{demo_link}}\n' }
      ],
      { business_name: 'Bistro', demo_link: 'https://demo.example' }
    );
    expect(emails).toEqual([
      { stepNumber: 1, subject: 'For Bistro', body: 'Demo: https://demo.example' },
      { stepNumber: 2, subject: 'Re: Bistro', body: 'Follow up' }
    ]);
  });
});

describe('Campaign recipient checks', () => {
  const base = {
    email: 'hello@bistro.example',
    country: 'de',
    lawfulBasis: 'LEGITIMATE_INTEREST',
    isSuppressed: false,
    allowedCountries: ['DE', 'FR'],
    unknownBasisPolicy: 'BLOCK' as const,
    templateValues: { business_name: 'Bistro' },
    templates: [{ subjectTemplate: 'Hi {{business_name}}', bodyTemplate: 'Text' }]
  };

  it('accepts a clean recipient', () => {
    expect(checkCampaignRecipient(base)).toEqual({ status: 'READY', reason: null, detail: null });
  });

  it('reports the most important block reason first', () => {
    expect(checkCampaignRecipient({ ...base, isSuppressed: true, email: null }).reason).toBe(CampaignBlockReason.SUPPRESSED);
    expect(checkCampaignRecipient({ ...base, email: null }).reason).toBe(CampaignBlockReason.NO_EMAIL);
    expect(checkCampaignRecipient({ ...base, email: 'not-an-email' }).reason).toBe(CampaignBlockReason.INVALID_EMAIL);
    expect(checkCampaignRecipient({ ...base, isDuplicateEmail: true }).reason).toBe(CampaignBlockReason.DUPLICATE_EMAIL);
    expect(checkCampaignRecipient({ ...base, country: 'US' })).toEqual({
      status: 'BLOCKED',
      reason: CampaignBlockReason.COUNTRY_NOT_ALLOWED,
      detail: 'US'
    });
    expect(checkCampaignRecipient({ ...base, lawfulBasis: 'UNKNOWN' }).reason).toBe(CampaignBlockReason.LAWFUL_BASIS_UNKNOWN);
    expect(
      checkCampaignRecipient({ ...base, templates: [{ subjectTemplate: '{{city}}', bodyTemplate: '{{category}}' }] })
    ).toEqual({ status: 'BLOCKED', reason: CampaignBlockReason.MISSING_FIELD, detail: 'city, category' });
  });

  it('lets the owner treat unknown lawful basis as legitimate interest', () => {
    expect(
      checkCampaignRecipient({ ...base, lawfulBasis: 'UNKNOWN', unknownBasisPolicy: 'TREAT_AS_LEGITIMATE_INTEREST' }).status
    ).toBe('READY');
  });

  it('picks the primary email, then a verified contact, and skips invalid ones', () => {
    expect(pickRecipientEmail({ primaryEmail: 'Info@Shop.example', contacts: [] })).toBe('info@shop.example');
    expect(
      pickRecipientEmail({
        primaryEmail: null,
        contacts: [
          { type: 'EMAIL', normalizedValue: 'found@shop.example', status: 'FOUND' },
          { type: 'EMAIL', normalizedValue: 'bad', status: 'INVALID_FORMAT' },
          { type: 'EMAIL', normalizedValue: 'verified@shop.example', status: 'VERIFIED' },
          { type: 'PHONE', normalizedValue: '+491234', status: 'FOUND' }
        ]
      })
    ).toBe('verified@shop.example');
    expect(pickRecipientEmail({ primaryEmail: null, contacts: [] })).toBeNull();
  });
});

describe('Campaign approval hash', () => {
  const snapshot = {
    name: 'DE restaurants',
    productId: null,
    demoLibraryItemId: null,
    allowedCountries: ['DE', 'AT'],
    unknownBasisPolicy: 'BLOCK',
    dailyLimit: 50,
    steps: [{ stepNumber: 1, delayDays: 0, subjectTemplate: 'Hi', bodyTemplate: 'Text' }],
    readyLeadIds: ['b', 'a']
  };

  it('ignores order but changes with any approved content', () => {
    const hash = computeCampaignApprovalHash(snapshot);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(computeCampaignApprovalHash({ ...snapshot, allowedCountries: ['at', 'DE'], readyLeadIds: ['a', 'b'] })).toBe(hash);
    expect(computeCampaignApprovalHash({ ...snapshot, readyLeadIds: ['a'] })).not.toBe(hash);
    expect(computeCampaignApprovalHash({ ...snapshot, dailyLimit: 60 })).not.toBe(hash);
    expect(
      computeCampaignApprovalHash({ ...snapshot, steps: [{ ...snapshot.steps[0], bodyTemplate: 'Changed' }] })
    ).not.toBe(hash);
  });
});

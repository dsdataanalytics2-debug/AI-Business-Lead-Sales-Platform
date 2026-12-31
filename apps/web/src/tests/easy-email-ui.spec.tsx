import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createEmailCampaignSchema, type LeadImportReport } from '@leadmate/shared';
import { findUnknownTemplateVariables } from '@leadmate/core';
import { EasyEmailWizard, ListSummary, ReviewStep } from '../components/easy/easy-email-wizard';
import { AiDraftNotes, AiDraftPanel, EMPTY_AI_DRAFT, chooseSubject, type AiDraftState } from '../components/easy/ai-draft-panel';
import { SenderWarningBox } from '../components/easy/sender-warning';
import { ApiClientError } from '../lib/api-client';
import { todayItems } from '../components/dashboard/easy-home';
import { CountrySelect } from '../components/country-select';
import { emailCampaignApi } from '../lib/email-campaign-api';
import {
  DEFAULT_REMINDER,
  EASY_TEMPLATES,
  approveAndStart,
  buildCampaignForm,
  decodeListFile,
  errorBn,
  nextOpeningBn,
  sendTimes,
  mergeListReports,
  unfilledParts,
  withPdfLine,
  type EasyEmail,
  type ReadyToSend
} from '../lib/easy-email';

const report = (over: Partial<LeadImportReport>): LeadImportReport => ({
  dryRun: false, totalRows: 0, created: 0, createdLeadIds: [], existingLeadIds: [], countries: [], withoutName: 0, duplicates: [], rejected: [], columns: {}, ...over
});
const email: EasyEmail = { productId: null, demoLibraryItemId: null, subject: 'Hello {{business_name}}', body: 'Text', reminder: null, fileId: null, when: 'OFFICE_HOURS', perDay: 50 };

const ready = (over: { ready?: number; blocked?: Record<string, number> } = {}) =>
  ({
    campaign: { id: 'c1', dailyLimit: 50, timezone: 'Asia/Dhaka', sendWindowStart: '00:00', sendWindowEnd: '23:59', sendDays: [0, 1, 2, 3, 4, 5, 6] },
    review: { campaignId: 'c1', reviewHash: 'h', canApprove: (over.ready ?? 2) > 0, problems: [], counts: { total: 3, ready: over.ready ?? 2, blocked: 1, blockedByReason: over.blocked ?? { SUPPRESSED: 1 }, byStatus: {} } },
    preview: { email: 'a@a.example', footerPreview: 'ZeroX, Tangail', emails: [{ stepNumber: 1, delayDays: 0, subject: 'Hi', body: '<b>x</b>' }] },
    recipients: [{ email: 'a@a.example' }, { email: 'b@b.example' }]
  }) as unknown as ReadyToSend;

const review = (props: Partial<React.ComponentProps<typeof ReviewStep>>) =>
  renderToStaticMarkup(<ReviewStep ready={ready()} canSend busy={false} error={null} confirmed={false} onConfirm={() => {}} onBack={() => {}} onSend={() => {}} {...props} />);

describe('Easy email', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('puts the PDF link before the closing lines, once, and only when a PDF is chosen', () => {
    expect(withPdfLine('Hello\n\nBest\n{{sender_name}}')).toBe('Hello\n\nPDF: {{pdf_link}}\n\nBest\n{{sender_name}}');
    expect(withPdfLine('Hello')).toBe('Hello\n\nPDF: {{pdf_link}}');
    expect(withPdfLine('See {{pdf_link}} now')).toBe('See {{pdf_link}} now');
    const form = (fileId: string | null) => buildCampaignForm({ ...email, fileId }, ['BD'], 'CONSENT', new Date());
    expect(form('f1')).toMatchObject({ fileId: 'f1', trackOpens: true, steps: [{ bodyTemplate: 'Text\n\nPDF: {{pdf_link}}' }] });
    expect(form(null).steps[0].bodyTemplate).toBe('Text');
  });

  it('explains that a PDF needs the app to be online', () => {
    const r = ready({ blocked: {} });
    const html = review({ ready: { ...r, review: { ...r.review, canApprove: false, problems: ['The PDF cannot be sent yet: (PUBLIC_API_URL)'] } } });
    expect(html).toContain('app online না হলে customer PDF-টা খুলতে পারবেন না');
    expect(html).not.toContain('কেউ email পাওয়ার মতো অবস্থায় নেই');
  });

  it('starts with the list and cannot go on before a list and its origin are given', () => {
    const html = renderToStaticMarkup(<EasyEmailWizard canSend />);
    expect(html).toContain('Excel বা CSV file বাছতে এখানে চাপুন');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>List দেখে নিন/);
    expect(html).not.toContain('checked=""');
  });

  it('adds up the parts of a list; a contact is counted once', () => {
    const result = mergeListReports(5, [
      report({ created: 2, createdLeadIds: ['a', 'b'], countries: [{ country: 'DE', contacts: 2 }], withoutName: 1 }),
      report({
        created: 0,
        existingLeadIds: ['c'],
        countries: [{ country: 'DE', contacts: 1 }],
        duplicates: [{ row: 1, reason: 'ALREADY_IN_CRM', existingLeadId: 'c' }, { row: 2, reason: 'DUPLICATE_IN_FILE' }],
        rejected: [{ row: 3, reason: 'INVALID_EMAIL' }]
      })
    ]);
    expect(result).toMatchObject({ added: 2, existing: 1, leadIds: ['a', 'b', 'c'], withoutName: 1, countries: [{ country: 'DE', contacts: 3 }] });
    expect(result.skipped).toEqual([{ reason: 'INVALID_EMAIL', rows: 1 }, { reason: 'DUPLICATE_IN_FILE', rows: 1 }]);
    const html = renderToStaticMarkup(<ListSummary result={result} countries={['DE']} onCountries={() => {}} />);
    expect(html).toContain('email ঠিকানা ভুল');
    expect(html).toContain('Germany (জার্মানি)');
  });

  it('builds a campaign the API accepts, in office hours of the main country', () => {
    const form = buildCampaignForm({ ...email, reminder: DEFAULT_REMINDER }, ['DE', 'FR'], 'CONSENT', new Date('2026-12-25T10:00:00Z'));
    expect(createEmailCampaignSchema.safeParse(form).success).toBe(true);
    expect(form).toMatchObject({ timezone: 'Europe/Berlin', sendWindowStart: '09:00', sendDays: [1, 2, 3, 4, 5], allowedCountries: ['DE', 'FR'], unknownBasisPolicy: 'BLOCK' });
    expect(form.steps).toHaveLength(2);
    expect(buildCampaignForm({ ...email, when: 'ANY_TIME' }, ['BD'], 'LEGITIMATE_INTEREST', new Date())).toMatchObject({ timezone: 'Asia/Dhaka', sendDays: [0, 1, 2, 3, 4, 5, 6], unknownBasisPolicy: 'TREAT_AS_LEGITIMATE_INTEREST' });
  });

  it('templates use known fields only and must be filled in', () => {
    for (const t of EASY_TEMPLATES) {
      expect(findUnknownTemplateVariables(t.subject + t.body)).toEqual([]);
      expect(unfilledParts(t.subject, t.body).length).toBeGreaterThan(0);
    }
    expect(unfilledParts('Hi [name]', 'and [name]')).toEqual(['[name]']);
    expect(unfilledParts('Hi', DEFAULT_REMINDER)).toEqual([]);
  });

  it('reads files saved by Excel in other encodings', () => {
    expect(decodeListFile(new Uint8Array([0x4d, 0xfc, 0x6c]).buffer)).toBe('Mül');
    expect(decodeListFile(new Uint8Array([0xff, 0xfe, 0x41, 0x00]).buffer)).toBe('A');
    expect(decodeListFile(new TextEncoder().encode('ঢাকা').buffer as ArrayBuffer)).toBe('ঢাকা');
  });

  it('shows who gets it and why others do not; sending needs the tick, a ready contact and permission', () => {
    const html = review({});
    expect(html).toContain('আর email চান না');
    expect(html).toContain('unsubscribe link নিজে থেকেই বসবে');
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
    const button = /<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*জনকে পাঠান/;
    expect(html).toMatch(button);
    expect(review({ confirmed: true })).not.toMatch(button);
    expect(review({ confirmed: true, ready: ready({ ready: 0 }) })).toMatch(button);
    expect(review({ confirmed: true, canSend: false })).not.toContain('জনকে পাঠান');
  });

  it('approves the version on the screen, then starts; a retry does not approve twice', async () => {
    const get = vi.spyOn(emailCampaignApi, 'get').mockResolvedValue({ status: 'DRAFT' } as never);
    const approve = vi.spyOn(emailCampaignApi, 'approve').mockResolvedValue({} as never);
    const start = vi.spyOn(emailCampaignApi, 'start').mockResolvedValue({} as never);
    await approveAndStart('c1', 'hash');
    expect(approve).toHaveBeenCalledWith('c1', 'hash');
    expect(start).toHaveBeenCalledTimes(1);
    get.mockResolvedValue({ status: 'APPROVED' } as never);
    await approveAndStart('c1', 'hash');
    expect(approve).toHaveBeenCalledTimes(1);
  });

  it('a failed approval never starts the campaign', async () => {
    vi.spyOn(emailCampaignApi, 'get').mockResolvedValue({ status: 'DRAFT' } as never);
    vi.spyOn(emailCampaignApi, 'approve').mockRejectedValue(new Error('changed'));
    const start = vi.spyOn(emailCampaignApi, 'start').mockResolvedValue({} as never);
    await expect(approveAndStart('c1', 'old')).rejects.toThrow();
    expect(start).not.toHaveBeenCalled();
  });

  it('AI draft: needs a product, and suggests the language of the country', () => {
    const panel = (state: Partial<AiDraftState>, countries = ['DE']) =>
      renderToStaticMarkup(<AiDraftPanel state={{ ...EMPTY_AI_DRAFT, ...state }} onState={() => {}} countries={countries} useContactName hasOwnText={false} onDraft={() => {}} />);
    const off = /<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*AI দিয়ে লেখান/;
    expect(panel({})).toMatch(off);
    expect(panel({ other: true, productName: ' ' })).toMatch(off);
    expect(panel({ other: true, productName: 'Lamp' })).not.toMatch(off);
    expect(panel({ productId: 'p1' })).not.toMatch(off);
    expect(panel({})).toContain('value="de" selected=""');
    expect(panel({}, ['DE', 'FR'])).toContain('value="en" selected=""');
    expect(panel({ language: 'fr' })).toContain('value="fr" selected=""');
  });

  it('AI draft: a demo brings its link; a link typed by hand is kept', () => {
    const products = [{ id: 'p1', productUrl: null }, { id: 'p2', productUrl: 'https://p.example/2' }] as never;
    const demos = [{ id: 'd1', productId: null, demoUrl: 'https://demo.example/a' }] as never;
    const demo = chooseSubject(EMPTY_AI_DRAFT, 'demo:d1', products, demos);
    expect(demo).toMatchObject({ demoId: 'd1', productId: '', other: false, link: 'https://demo.example/a' });
    expect(chooseSubject(demo, 'p1', products, demos)).toMatchObject({ demoId: '', productId: 'p1', link: '' });
    expect(chooseSubject(demo, 'p2', products, demos).link).toBe('https://p.example/2');
    const typed = { ...EMPTY_AI_DRAFT, link: 'https://own.example' };
    expect(chooseSubject(typed, 'demo:d1', products, demos).link).toBe('https://own.example');
    expect(chooseSubject(typed, 'OTHER', products, demos)).toMatchObject({ other: true, link: 'https://own.example' });
    expect(buildCampaignForm({ ...email, demoLibraryItemId: 'd1' }, ['DE'], 'CONSENT', new Date()).demoLibraryItemId).toBe('d1');
  });

  it('AI draft: shows the Bangla meaning and what to check', () => {
    const html = renderToStaticMarkup(<AiDraftNotes draft={{ subject: 's', body: 'b', reminder: 'r', meaningBn: 'বাতির কথা', warnings: [{ code: 'UNKNOWN_AMOUNT', value: '50%' }] }} />);
    expect(html).toContain('বাতির কথা');
    expect(html).toContain('50%');
    expect(errorBn(new ApiClientError('CONFLICT', 'AI is not set up (Settings → AI Models)', 409))).toContain('Gemini key');
    expect(errorBn(new ApiClientError('EXTERNAL_SERVICE_ERROR', 'The AI could not write a draft this time. Try again.', 502))).toContain('আবার চাপুন');
    expect(buildCampaignForm({ ...email, productId: 'p1' }, ['DE'], 'CONSENT', new Date()).productId).toBe('p1');
  });

  it('warns only while emails are not going out', () => {
    const box = (status: React.ComponentProps<typeof SenderWarningBox>['status']) => renderToStaticMarkup(<SenderWarningBox status={status} />);
    expect(box(null) + box('RUNNING')).toBe('');
    expect(box('REDIS_DOWN')).toContain('Start-Service Memurai');
    for (const s of ['REDIS_DOWN', 'SENDER_DOWN', 'SWITCHED_OFF'] as const) expect(box(s)).toContain('এখন কোনো email যাচ্ছে না');
  });

  it('says when waiting emails go out, with the working week of the country', () => {
    const saturday = new Date('2026-12-26T06:00:00Z');
    expect(sendTimes('OFFICE_HOURS', ['BD']).sendDays).toEqual([0, 1, 2, 3, 4]);
    expect(nextOpeningBn(sendTimes('OFFICE_HOURS', ['BD']), saturday)).toBe('আগামীকাল (রবিবার) সকাল ৯টা');
    expect(nextOpeningBn(sendTimes('OFFICE_HOURS', ['DE']), saturday)).toBe('সোমবার সকাল ৯টা (তাদের দেশের সময়)');
    expect(nextOpeningBn(sendTimes('ANY_TIME', ['BD']), saturday)).toBeNull();
    expect(nextOpeningBn(sendTimes('OFFICE_HOURS', ['BD']), new Date('2026-12-27T04:00:00Z'))).toBeNull();
    expect(nextOpeningBn(sendTimes('OFFICE_HOURS', ['BD']), new Date('2026-12-27T01:00:00Z'))).toBe('আজ সকাল ৯টা');
    expect(nextOpeningBn(sendTimes('OFFICE_HOURS', ['BD']), new Date('2026-12-31T12:00:00Z'))).toBe('রবিবার সকাল ৯টা');
    expect(nextOpeningBn({ ...sendTimes('ANY_TIME', ['BD']), sendDays: [6], sendWindowStart: '13:05' }, saturday)).toBe('আজ দুপুর ১:০৫');
    const waiting = { id: '3', name: 'C', status: 'RUNNING', sendStats: { today: 0 }, ...sendTimes('OFFICE_HOURS', ['BD']) } as never;
    expect(todayItems(0, [waiting], saturday)[0].text).toContain('আগামীকাল (রবিবার) সকাল ৯টা থেকে');
    const closed = ready();
    closed.campaign = { ...closed.campaign, sendDays: [(new Date().getUTCDay() + 3) % 7] };
    expect(review({ ready: closed })).toContain('এখনই যাবে না');
    expect(review({})).not.toContain('এখনই যাবে না');
  });

  it('lists what waits today', () => {
    const items = todayItems(2, [
      { id: '1', name: 'A', status: 'PAUSED', sendStats: { today: 0 } },
      { id: '2', name: 'B', status: 'COMPLETED', sendStats: { today: 0 } }
    ] as never);
    expect(items.map((i) => i.href)).toEqual(['/campaigns?tab=replies', '/campaigns/1']);
    expect(todayItems(0, [])).toEqual([]);
  });

  it('country picker shows names and keeps an unknown saved value', () => {
    const html = renderToStaticMarkup(<CountrySelect id="c" value="Xland" onChange={() => {}} emptyLabel="-" />);
    expect(html).toContain('>Bangladesh<');
    expect(html).toContain('value="Xland" selected=""');
  });
});

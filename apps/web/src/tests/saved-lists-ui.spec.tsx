import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { splitContactList, type ContactListDetailDto, type EmailSenderDto } from '@leadmate/shared';

const request = vi.hoisted(() => vi.fn());
vi.mock('../lib/api-client', async (original) => ({ ...(await original<typeof import('../lib/api-client')>()), request }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

import { createSavedList, excelSheetsToCsv, processList, sendableToResult } from '../lib/easy-email';
import { SenderSelect } from '../components/easy/easy-email-wizard';
import { AiDraftPanel, EMPTY_AI_DRAFT } from '../components/easy/ai-draft-panel';
import { SavedLists } from '../components/lists/saved-lists';
import { SavedListTable, rowStatusBn } from '../components/lists/saved-list-view';
import { senderStateBn } from '../components/campaigns/email-sender-settings';

const sender = (over: Partial<EmailSenderDto> = {}): EmailSenderDto => ({
  id: 's1', email: 'sales@our.example', displayName: null, dailyLimit: 200, isActive: true, usable: true, testStatus: 'SENT', testToEmail: null, testError: null, ...over
});

describe('Reading an Excel file', () => {
  it('takes the sheet that has emails, drops empty rows and columns, and keeps commas and dates', () => {
    const csv = excelSheetsToCsv([
      { data: [['Notes'], ['nothing here']] },
      {
        data: [
          ['Company', null, 'Email', 'Phone', 'Since'],
          [null, null, null, null, null],
          ['Shop, One', null, 'a@one.example', 4930123, new Date('2026-01-02T00:00:00Z')],
          ['Two', null, 'b@two.example', null, null]
        ]
      }
    ]);
    expect(csv).toBe('Company,Email,Phone,Since\n"Shop, One",a@one.example,4930123,2026-01-02\nTwo,b@two.example,,');
    expect(splitContactList(csv, 100).rows).toBe(2);
    expect(excelSheetsToCsv([{ data: [[null]] }])).toBe('');
  });
});

describe('Saving and using lists', () => {
  beforeEach(() => request.mockReset());

  it('saves the list under its file name and numbers the rows across parts', async () => {
    const report = { created: 0, withoutName: 0, createdLeadIds: [], existingLeadIds: [], countries: [], duplicates: [], rejected: [] };
    request.mockImplementation(async (url: string) => (url === '/contact-lists' ? { id: 'list-1' } : report));
    const text = ['email,country', ...Array.from({ length: 150 }, (_, i) => `p${i}@x${i}.example,DE`)].join('\n');
    const list = { text, defaultCountry: '', basis: 'CONSENT' as const, sourceNote: 'n' };
    const id = await createSavedList(list, 'Berlin shops.xlsx', new Date());
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({ name: 'Berlin shops', fileName: 'Berlin shops.xlsx', columns: ['email', 'country'], lawfulBasis: 'CONSENT' });
    await processList(list, true, () => {}, id);
    expect(request.mock.calls.slice(1).map((c) => JSON.parse(c[1].body).savedList)).toEqual([{ id: 'list-1', firstRow: 1 }, { id: 'list-1', firstRow: 101 }]);
    request.mockClear();
    await processList(list, false, () => {}, id);
    expect(request.mock.calls.every((c) => !('savedList' in JSON.parse(c[1].body)))).toBe(true);
  });

  it('a saved list shows who is left out', () => {
    const result = sendableToResult({
      id: 'l', name: 'n', lawfulBasis: 'CONSENT', rows: 5, leadIds: ['a', 'b'], countries: [{ country: 'DE', contacts: 2 }], withoutName: 0,
      counts: { ACTIVE: 2, BOUNCED: 2, STOPPED: 1, SKIPPED: 0 }
    });
    expect(result).toMatchObject({ existing: 2, leadIds: ['a', 'b'], skipped: [{ reason: 'BOUNCED', rows: 2 }, { reason: 'STOPPED', rows: 1 }] });
  });

  it('shows the lists with their bounces, and the rows as they were in the file', () => {
    const html = renderToStaticMarkup(<SavedLists initial={[{ id: 'l1', name: 'Berlin', fileName: null, createdAt: '2026-12-31', createdByName: 'R', rows: 3, bounced: 1 }]} />);
    expect(html).toContain('/send?list=l1');
    expect(html).toContain('১টি bounce');
    const list = {
      columns: ['email', 'note'],
      entries: [{ rowNumber: 1, cells: ['a@a.example', '<b>x</b>'], email: 'a@a.example', state: 'BOUNCED', reason: null, detail: 'status 5.1.1', lastEmail: null }]
    } as unknown as ContactListDetailDto;
    const table = renderToStaticMarkup(<SavedListTable list={list} />);
    expect(table).toContain('Bounce');
    expect(table).toContain('status 5.1.1');
    expect(table).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(rowStatusBn({ state: 'ACTIVE', reason: null, lastEmail: null }).text).toBe('এখনো email যায়নি');
    expect(rowStatusBn({ state: 'ACTIVE', reason: null, lastEmail: { status: 'REPLIED', sentAt: '2026-12-01', repliedAt: '2026-12-02' } }).text).toContain('উত্তর দিয়েছেন');
  });
});

describe('Sending addresses', () => {
  it('offers only tested addresses, with the main one first', () => {
    const html = renderToStaticMarkup(
      <SenderSelect senders={{ mainEmail: 'main@our.example', senders: [sender(), sender({ id: 's2', email: 'new@our.example', usable: false })] }} value="" onChange={() => {}} />
    );
    expect(html).toContain('main@our.example (মূল mail)');
    expect(html).toContain('sales@our.example');
    expect(html).not.toContain('new@our.example');
  });

  it('explains a refused test', () => {
    expect(senderStateBn(sender({ usable: false, testStatus: 'FAILED', testError: 'SMTP server refused the message (policy or content)' })).text).toContain('SES-এ verify');
    expect(senderStateBn(sender({ usable: false, testStatus: null })).text).toContain('test করুন');
    expect(senderStateBn(sender({ isActive: false, usable: false })).text).toBe('বন্ধ আছে');
  });
});

it('says why the AI button is off', () => {
  const panel = (state: typeof EMPTY_AI_DRAFT) =>
    renderToStaticMarkup(<AiDraftPanel state={state} onState={() => {}} countries={['BD']} useContactName={false} hasOwnText={false} onDraft={() => {}} />);
  expect(panel(EMPTY_AI_DRAFT)).toContain('থেকে একটা বেছে নিন');
  expect(panel({ ...EMPTY_AI_DRAFT, other: true })).toContain('আগে লিখুন কী বিক্রি করবেন');
  expect(panel({ ...EMPTY_AI_DRAFT, other: true, productName: 'CRM' })).not.toContain('বাটন চালু হবে');
});

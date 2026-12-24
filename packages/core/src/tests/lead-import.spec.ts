import { describe, it, expect } from 'vitest';
import {
  parseCsv,
  mapCsvHeader,
  csvRowsToRecords,
  normalizeImportRow,
  normalizeImportPhone,
  sanitizeImportText,
  domainAcceptsMail
} from '../import/lead-import.js';

describe('parseCsv', () => {
  it('handles quotes, doubled quotes, embedded commas and line breaks, CRLF and BOM', () => {
    const csv = '\uFEFFName,Email,Notes\r\n"Acme, ""Best"" GmbH",info@acme.de,"line1\nline2"\r\n\r\nShop,,x\n';
    expect(parseCsv(csv)).toEqual([
      ['Name', 'Email', 'Notes'],
      ['Acme, "Best" GmbH', 'info@acme.de', 'line1\nline2'],
      ['Shop', '', 'x']
    ]);
  });

  it('detects semicolon-delimited European Excel exports', () => {
    expect(parseCsv('Firma;E-Mail;Land\nMüller AG;kontakt@mueller.de;DE')).toEqual([
      ['Firma', 'E-Mail', 'Land'],
      ['Müller AG', 'kontakt@mueller.de', 'DE']
    ]);
  });
});

describe('mapCsvHeader / csvRowsToRecords', () => {
  it('matches header aliases case-insensitively and ignores unknown columns', () => {
    expect(mapCsvHeader(['Company Name', 'E-mail', 'Telefon', 'Webseite', 'Land', 'Owner'])).toEqual({
      name: 0,
      email: 1,
      phone: 2,
      website: 3,
      country: 4
    });
    const { records } = csvRowsToRecords([['business', 'email'], ['Shop', 'a@shop.fr']]);
    expect(records).toEqual([{ name: 'Shop', email: 'a@shop.fr' }]);
  });
});

describe('normalizeImportRow', () => {
  it('normalizes a complete European row', () => {
    const res = normalizeImportRow({
      name: '  Müller   Bäckerei  ',
      email: ' Kontakt@Mueller-Baeckerei.DE ',
      phone: '+49 30 1234 5678',
      website: 'https://www.mueller-baeckerei.de/kontakt',
      city: 'Berlin',
      country: 'de'
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.row.name).toBe('Müller Bäckerei');
    expect(res.row.email).toBe('kontakt@mueller-baeckerei.de');
    expect(res.row.emailDomain).toBe('mueller-baeckerei.de');
    expect(res.row.phone).toBe('+493012345678');
    expect(res.row.normalizedWebsite).toBe('mueller-baeckerei.de');
    expect(res.row.country).toBe('DE');
    expect(res.row.category).toBe('Uncategorized');
  });

  it('uses the default country only when the row has none, and never defaults to BD silently', () => {
    expect(normalizeImportRow({ name: 'A', email: 'a@a.fr' }, { country: 'FR' })).toMatchObject({ ok: true, row: { country: 'FR' } });
    expect(normalizeImportRow({ name: 'A', email: 'a@a.fr' })).toEqual({ ok: false, reason: 'INVALID_COUNTRY' });
    expect(normalizeImportRow({ name: 'A', email: 'a@a.fr', country: 'France' })).toEqual({ ok: false, reason: 'INVALID_COUNTRY' });
  });

  it.each([
    [{ email: 'a@a.fr', country: 'FR' }, 'MISSING_NAME'],
    [{ name: 'A', country: 'FR' }, 'MISSING_CONTACT'],
    [{ name: 'A', email: 'not-an-email', country: 'FR' }, 'INVALID_EMAIL'],
    [{ name: 'A', email: 'x@mailinator.com', country: 'FR' }, 'DISPOSABLE_EMAIL']
  ] as const)('rejects %j with %s', (input, reason) => {
    expect(normalizeImportRow(input as any)).toEqual({ ok: false, reason });
  });

  it('drops spreadsheet formula triggers and control characters from text', () => {
    expect(sanitizeImportText('=HYPERLINK("x")\u0007', 200)).toBe('HYPERLINK("x")');
    expect(sanitizeImportText('@SUM(A1)', 200)).toBe('SUM(A1)');
    expect(sanitizeImportText('x'.repeat(500), 10)).toBe('x'.repeat(10));
  });
});

describe('normalizeImportPhone', () => {
  it('keeps BD canonical form and accepts international +CC numbers', () => {
    expect(normalizeImportPhone('01712345678')).toBe('+8801712345678');
    expect(normalizeImportPhone('0049 89 123456')).toBe('+4989123456');
    expect(normalizeImportPhone('+44 (20) 7946-0958')).toBe('+442079460958');
    expect(normalizeImportPhone('12345')).toBeNull();
    expect(normalizeImportPhone('')).toBeNull();
  });
});

describe('domainAcceptsMail', () => {
  it('is true with MX records, false for missing domains / no records, true on transient DNS errors', async () => {
    expect(await domainAcceptsMail('ok.example', async () => [{ exchange: 'mx.ok.example', priority: 10 }])).toBe(true);
    expect(await domainAcceptsMail('null-mx.example', async () => [{ exchange: '.', priority: 0 }])).toBe(false);
    const fail = (code: string) => async () => {
      throw Object.assign(new Error(code), { code });
    };
    expect(await domainAcceptsMail('gone.example', fail('ENOTFOUND'))).toBe(false);
    expect(await domainAcceptsMail('nodata.example', fail('ENODATA'))).toBe(false);
    expect(await domainAcceptsMail('flaky.example', fail('ETIMEOUT'))).toBe(true);
  });
});

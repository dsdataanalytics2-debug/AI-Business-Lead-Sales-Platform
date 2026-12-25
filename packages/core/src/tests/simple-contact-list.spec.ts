import { describe, it, expect } from 'vitest';
import { COUNTRY_CODES, countryName, findEmails, parseCsv, splitContactList, toCountryCode } from '@leadmate/shared';
import { normalizeImportRow } from '../import/lead-import.js';

describe('Country names', () => {
  it('knows codes and names in several languages', () => {
    for (const [text, code] of [['de', 'DE'], ['Germany', 'DE'], ['Deutschland', 'DE'], ['UK', 'GB'], ['USA', 'US'], [' bangladesh ', 'BD'], ['বাংলাদেশ', 'BD'], ['Allemagne', 'DE']]) {
      expect(toCountryCode(text), text).toBe(code);
    }
    for (const text of ['', 'Atlantis', 'ZZ', null]) expect(toCountryCode(text)).toBeNull();
  });

  it('has a real name for every code', () => {
    expect(new Set(COUNTRY_CODES).size).toBe(249);
    expect(COUNTRY_CODES.filter((c) => countryName(c) === c)).toEqual([]);
  });
});

describe('Reading a contact list', () => {
  it('splits a list and repeats the header in each part', () => {
    const { rows, parts } = splitContactList('name,email\n"Shop, One",a@a.example\nTwo,b@b.example\nThree,c@c.example', 2);
    expect(rows).toBe(3);
    expect(parts.map(parseCsv)).toEqual([
      [['name', 'email'], ['Shop, One', 'a@a.example'], ['Two', 'b@b.example']],
      [['name', 'email'], ['Three', 'c@c.example']]
    ]);
  });

  it('reads a list without a header: only the email column, no row lost', () => {
    const { rows, parts } = splitContactList('One;a@a.example\nTwo;b@b.example', 10);
    expect(rows).toBe(2);
    expect(parseCsv(parts[0])).toEqual([['email'], ['a@a.example'], ['b@b.example']]);
    expect(splitContactList('', 10)).toEqual({ rows: 0, parts: [] });
  });

  it('finds the email column under any title', () => {
    expect(parseCsv(splitContactList('Shop,Kontakt\nOne,a@a.example', 10).parts[0])[0]).toEqual(['Shop', 'email']);
    expect(parseCsv(splitContactList('Old mail,Email\nx@x.example,a@a.example', 10).parts[0])[0]).toEqual(['Old mail', 'Email']);
  });

  it('finds each email in pasted text once', () => {
    expect(findEmails('Anna <a@a.example>, b@b.example; A@A.example\nmailto:c@c.example.')).toEqual(['a@a.example', 'b@b.example', 'c@c.example']);
  });
});

describe('Simple list rows', () => {
  const row = (input: Record<string, string>) => normalizeImportRow(input, { simpleList: true });

  it('lists a contact without a name under its domain, or its address for free mailboxes', () => {
    expect(row({ email: 'Info@Cafe-Klick.example', country: 'Germany' })).toMatchObject({ ok: true, row: { name: 'cafe-klick.example', country: 'DE' } });
    expect(row({ email: 'anna@gmail.com', country: 'FR' })).toMatchObject({ ok: true, row: { name: 'anna@gmail.com' } });
    expect(row({ name: 'Klick', email: 'a@b.example', country: 'FR' })).toMatchObject({ ok: true, row: { name: 'Klick' } });
  });

  it('never swaps an unknown country for the default one', () => {
    expect(normalizeImportRow({ email: 'a@b.example', country: 'Atlantis' }, { simpleList: true, country: 'DE' })).toEqual({ ok: false, reason: 'INVALID_COUNTRY' });
    expect(normalizeImportRow({ email: 'a@b.example' }, { simpleList: true, country: 'DE' })).toMatchObject({ ok: true, row: { country: 'DE' } });
  });
});

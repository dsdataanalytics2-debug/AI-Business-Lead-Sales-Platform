import { describe, it, expect } from 'vitest';
import { buildCsv, toCsvCell } from '../lib/csv.js';

describe('CSV export helpers', () => {
  it('quotes cells and doubles inner quotes', () => {
    expect(toCsvCell('Acme "Best" Ltd')).toBe('"Acme ""Best"" Ltd"');
    expect(toCsvCell(null)).toBe('""');
    expect(toCsvCell(undefined)).toBe('""');
    expect(toCsvCell(42)).toBe('"42"');
  });

  it.each(['=HYPERLINK("http://evil")', '+8801711000000', '-2+3', '@SUM(A1)', '\tcmd', '\rcmd'])(
    'neutralises spreadsheet formula trigger %j',
    (value) => {
      expect(toCsvCell(value).startsWith(`"'`)).toBe(true);
    }
  );

  it('leaves ordinary text untouched apart from quoting', () => {
    expect(toCsvCell('https://shop.example.com/?a=1')).toBe('"https://shop.example.com/?a=1"');
  });

  it('builds CRLF rows with a header line', () => {
    const csv = buildCsv(['Name', 'Phone'], [['A, B', '=1+1']]);
    expect(csv).toBe('"Name","Phone"\r\n"A, B","\'=1+1"');
  });
});

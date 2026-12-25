import { describe, it, expect } from 'vitest';
import { csvCell, csvRow } from '../export/csv.js';

describe('CSV', () => {
  it('quotes separators and stops spreadsheet formulas', () => {
    expect(csvRow(['a,b', 'say "hi"', 'two\nlines', null, 5])).toBe('"a,b","say ""hi""","two\nlines",,5\r\n');
    for (const evil of ['=1+1', '+49 30', '-2', '@SUM(A1)', '\t=1', ' =1']) expect(csvCell(evil).startsWith("'")).toBe(true);
    expect(csvCell(-2)).toBe('-2');
  });
});

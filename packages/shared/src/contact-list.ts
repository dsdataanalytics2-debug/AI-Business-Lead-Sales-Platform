// Reading a contact list a person gives us (CSV file or pasted emails). Pure, used by the
// browser and by the importer.

/**
 * Parses CSV text into rows of cells. Handles quoted fields with commas,
 * doubled quotes and line breaks; strips a UTF-8 BOM; skips blank lines.
 * Also accepts ';' as the delimiter when the header line contains more
 * semicolons than commas (common in European Excel exports).
 */
export function parseCsv(text: string): string[][] {
  const input = text.replace(/^\uFEFF/, '');
  const firstLine = input.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && cell.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && input[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

const EMAIL_IN_TEXT = /[^\s@,;:<>()[\]"']+@[^\s@,;:<>()[\]"']+\.[^\s@,;:<>()[\]"']+/g;
const LOOKS_LIKE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const csvCell = (value: string) => (/[",\r\n;]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
export const csvText = (rows: readonly (readonly string[])[]) => rows.map((row) => row.map(csvCell).join(',')).join('\n');

/** Every email address in a text, once each. */
export function findEmails(text: string): string[] {
  const seen = new Map<string, string>();
  for (const match of text.match(EMAIL_IN_TEXT) ?? []) {
    const email = match.replace(/[.]+$/, '');
    if (!seen.has(email.toLowerCase())) seen.set(email.toLowerCase(), email);
  }
  return [...seen.values()];
}

/** "Mail ID", "Kontakt", ...: the column holding emails is the email column, whatever its title. */
function nameEmailColumn(header: string[], firstRow: string[] | undefined): string[] {
  const column = firstRow?.findIndex((cell) => LOOKS_LIKE_EMAIL.test(cell.trim())) ?? -1;
  if (column < 0 || header.some((cell) => /^e-?mail$/i.test(cell.trim()))) return header;
  return header.map((cell, i) => (i === column ? 'email' : cell));
}

/**
 * Splits a list into CSV parts the importer accepts, each with the header row. A list
 * without a header row only has its email column read: the other columns are not guessed.
 */
export function splitContactList(text: string, rowsPerPart: number): { rows: number; parts: string[] } {
  const all = parseCsv(text);
  if (all.length === 0) return { rows: 0, parts: [] };
  const emailColumn = all[0].findIndex((cell) => LOOKS_LIKE_EMAIL.test(cell.trim()));
  const header = emailColumn >= 0 ? ['email'] : nameEmailColumn(all[0], all[1]);
  const body = emailColumn >= 0 ? all.map((row) => [row[emailColumn] ?? '']) : all.slice(1);
  const parts: string[] = [];
  for (let i = 0; i < body.length; i += rowsPerPart) parts.push(csvText([header, ...body.slice(i, i + rowsPerPart)]));
  return { rows: body.length, parts };
}

/**
 * CSV helpers for client-side exports.
 *
 * - Every cell is quoted and inner quotes are doubled (RFC 4180).
 * - Cells that a spreadsheet would run as a formula (leading =, +, -, @, tab,
 *   carriage return) get a leading apostrophe so they open as plain text.
 */
const FORMULA_TRIGGER = /^[=+\-@\t\r]/;

export function toCsvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  const neutralised = FORMULA_TRIGGER.test(text) ? `'${text}` : text;
  return `"${neutralised.replace(/"/g, '""')}"`;
}

export function buildCsv(headers: readonly string[], rows: readonly (readonly unknown[])[]): string {
  return [headers, ...rows].map((row) => row.map(toCsvCell).join(',')).join('\r\n');
}

/** Triggers a browser download of CSV text (UTF-8 with BOM so Excel keeps accents). */
export function downloadCsv(filename: string, csv: string): void {
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

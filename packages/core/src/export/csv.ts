/**
 * CSV writing for files people open in Excel. Pure.
 * A cell that starts like a formula gets a leading ' so a spreadsheet never
 * runs text that came from outside (CSV injection).
 */
export function csvCell(value: string | number | Date | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return String(value);
  let text = value instanceof Date ? value.toISOString() : value.replace(/[\u0000\r]/g, '');
  if (/^[\s]*[=+\-@\t]/.test(text)) text = `'${text}`;
  return /[",;\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function csvRow(cells: readonly (string | number | Date | null | undefined)[]): string {
  return `${cells.map(csvCell).join(',')}\r\n`;
}

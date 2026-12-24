/**
 * Lead import: CSV parsing and row normalization (pure, no I/O).
 *
 * Used by manual "Add lead" and CSV import of the owner's own contact lists.
 * - RFC 4180 CSV (quoted fields, doubled quotes, CRLF/LF, BOM).
 * - Header names are matched loosely (name/company/business, e-mail, ...).
 * - Values are trimmed, control characters removed, lengths capped, and a
 *   leading spreadsheet formula trigger (= + - @) is dropped from text fields.
 * - Country must be an ISO 3166-1 alpha-2 code; there is no silent "BD" default.
 * - Nothing here guesses contact data: empty stays empty.
 */
import { normalizeEmail } from '../normalization/email.js';
import { normalizePhone } from '../normalization/phone.js';
import { normalizeWebsite } from '../normalization/website.js';
import { normalizeBusinessName } from '../normalization/business-name.js';

export const LEAD_IMPORT_MAX_ROWS = 1000;
export const LEAD_IMPORT_MAX_BYTES = 1024 * 1024;

export type LeadImportField = 'name' | 'email' | 'phone' | 'website' | 'city' | 'country' | 'category' | 'address' | 'notes';

const HEADER_ALIASES: Record<LeadImportField, readonly string[]> = {
  name: ['name', 'business', 'business name', 'company', 'company name', 'organisation', 'organization', 'firma', 'entreprise', 'empresa'],
  email: ['email', 'e-mail', 'email address', 'mail', 'e-mail address'],
  phone: ['phone', 'telephone', 'tel', 'phone number', 'mobile', 'telefon'],
  website: ['website', 'web', 'url', 'site', 'homepage', 'webseite'],
  city: ['city', 'town', 'stadt', 'ville', 'ciudad'],
  country: ['country', 'country code', 'land', 'pays', 'pais', 'país'],
  category: ['category', 'industry', 'sector', 'type', 'branche'],
  address: ['address', 'street', 'adresse', 'direccion'],
  notes: ['notes', 'note', 'comment', 'comments']
};

const FIELD_MAX_LENGTH: Record<LeadImportField, number> = {
  name: 200,
  email: 320,
  phone: 40,
  website: 500,
  city: 120,
  country: 2,
  category: 120,
  address: 300,
  notes: 1000
};

/** ISO 3166-1 alpha-2 codes accepted for imported leads. */
const ISO_COUNTRY = /^[A-Z]{2}$/;

/** Throwaway-inbox domains: never worth emailing. */
export const DISPOSABLE_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  'mailinator.com',
  'guerrillamail.com',
  'guerrillamail.net',
  '10minutemail.com',
  'tempmail.com',
  'temp-mail.org',
  'yopmail.com',
  'trashmail.com',
  'sharklasers.com',
  'getnada.com',
  'dispostable.com',
  'maildrop.cc',
  'throwawaymail.com',
  'fakeinbox.com'
]);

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

/** Maps header cells to import fields. Unknown columns are ignored. */
export function mapCsvHeader(header: readonly string[]): Partial<Record<LeadImportField, number>> {
  const mapping: Partial<Record<LeadImportField, number>> = {};
  header.forEach((raw, index) => {
    const key = raw.trim().toLowerCase().replace(/[_]+/g, ' ').replace(/\s+/g, ' ');
    for (const field of Object.keys(HEADER_ALIASES) as LeadImportField[]) {
      if (mapping[field] === undefined && HEADER_ALIASES[field].includes(key)) {
        mapping[field] = index;
      }
    }
  });
  return mapping;
}

/** Trims, removes control characters, drops a leading formula trigger, caps length. */
export function sanitizeImportText(value: unknown, maxLength: number, stripFormula = true): string {
  if (value === null || value === undefined) return '';
  const cleaned = String(value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return (stripFormula ? cleaned.replace(/^[=+\-@]+/, '').trim() : cleaned).slice(0, maxLength);
}

/**
 * Normalizes a phone number. Bangladesh numbers use the canonical BD
 * normalizer; other numbers must be in international form (+CC...) with
 * 8–15 digits and are stored as +digits. Returns null when unusable.
 */
export function normalizeImportPhone(raw: string): string | null {
  if (!raw) return null;
  const bd = normalizePhone(raw);
  if (bd.isValid && bd.normalizedValue) return bd.normalizedValue;
  const compact = raw.replace(/[\s\-–—().\/]/g, '').replace(/^00/, '+');
  if (/^\+[1-9]\d{7,14}$/.test(compact)) return compact;
  return null;
}

export interface NormalizedImportRow {
  name: string;
  normalizedName: string;
  email: string | null;
  emailDomain: string | null;
  phone: string | null;
  website: string | null;
  normalizedWebsite: string | null;
  city: string | null;
  country: string;
  category: string;
  address: string | null;
  notes: string | null;
}

export type ImportRowRejectReason =
  | 'MISSING_NAME'
  | 'MISSING_CONTACT'
  | 'INVALID_EMAIL'
  | 'DISPOSABLE_EMAIL'
  | 'INVALID_COUNTRY';

export type ImportRowResult =
  | { ok: true; row: NormalizedImportRow }
  | { ok: false; reason: ImportRowRejectReason };

export interface ImportRowDefaults {
  /** ISO-2 country used when the row has none. */
  country?: string | null;
  category?: string | null;
}

/**
 * Validates and normalizes one import row. A row needs a business name and
 * at least one of email / phone / website. An invalid email rejects the row
 * (better to fix the file than to import a half-broken contact).
 */
export function normalizeImportRow(
  input: Partial<Record<LeadImportField, unknown>>,
  defaults: ImportRowDefaults = {}
): ImportRowResult {
  const text = (field: LeadImportField) => sanitizeImportText(input[field], FIELD_MAX_LENGTH[field] === 2 ? 10 : FIELD_MAX_LENGTH[field]);

  const name = text('name');
  if (!name) return { ok: false, reason: 'MISSING_NAME' };

  const rawCountry = (text('country') || defaults.country || '').toUpperCase();
  if (!ISO_COUNTRY.test(rawCountry)) return { ok: false, reason: 'INVALID_COUNTRY' };

  let email: string | null = null;
  let emailDomain: string | null = null;
  const rawEmail = text('email').toLowerCase();
  if (rawEmail) {
    const norm = normalizeEmail(rawEmail);
    if (!norm.isValid || !norm.normalizedValue) return { ok: false, reason: 'INVALID_EMAIL' };
    email = norm.normalizedValue;
    emailDomain = email.split('@')[1] ?? null;
    if (emailDomain && DISPOSABLE_EMAIL_DOMAINS.has(emailDomain)) return { ok: false, reason: 'DISPOSABLE_EMAIL' };
  }

  // Phones keep their leading '+'; the phone normalizer rejects anything else.
  const phone = normalizeImportPhone(sanitizeImportText(input.phone, FIELD_MAX_LENGTH.phone, false));

  let website: string | null = null;
  let normalizedWebsite: string | null = null;
  const rawWebsite = text('website');
  if (rawWebsite) {
    const norm = normalizeWebsite(rawWebsite);
    if (norm.isValid && norm.normalizedDomain) {
      website = norm.normalizedUrl ?? rawWebsite;
      normalizedWebsite = norm.normalizedDomain;
    }
  }

  if (!email && !phone && !website) return { ok: false, reason: 'MISSING_CONTACT' };

  return {
    ok: true,
    row: {
      name,
      normalizedName: normalizeBusinessName(name),
      email,
      emailDomain,
      phone,
      website,
      normalizedWebsite,
      city: text('city') || null,
      country: rawCountry,
      category: text('category') || sanitizeImportText(defaults.category, 120) || 'Uncategorized',
      address: text('address') || null,
      notes: text('notes') || null
    }
  };
}

/** Turns parsed CSV rows (header first) into field-keyed records. */
export function csvRowsToRecords(rows: readonly string[][]): {
  records: Array<Partial<Record<LeadImportField, string>>>;
  mapping: Partial<Record<LeadImportField, number>>;
} {
  const [header, ...body] = rows;
  const mapping = header ? mapCsvHeader(header) : {};
  const records = body.map((cells) => {
    const record: Partial<Record<LeadImportField, string>> = {};
    for (const [field, index] of Object.entries(mapping) as Array<[LeadImportField, number]>) {
      record[field] = cells[index] ?? '';
    }
    return record;
  });
  return { records, mapping };
}

export type MxResolver = (domain: string) => Promise<Array<{ exchange: string; priority: number }>>;

/**
 * True when the domain publishes at least one MX record (a mail server).
 * DNS errors other than "no such domain / no records" count as unknown (true)
 * so a flaky resolver never silently drops good contacts.
 */
export async function domainAcceptsMail(domain: string, resolveMx: MxResolver): Promise<boolean> {
  try {
    const records = await resolveMx(domain);
    return records.some((r) => typeof r.exchange === 'string' && r.exchange.length > 0 && r.exchange !== '.');
  } catch (err: any) {
    const code = err?.code;
    if (code === 'ENOTFOUND' || code === 'ENODATA' || code === 'NXDOMAIN') return false;
    return true;
  }
}

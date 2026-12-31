/**
 * The easy way to email a list: read the list, write one email, look, send.
 * Everything runs through the normal campaign API, so all its checks stay in force.
 */
import {
  CONTACT_LIST_LIMITS,
  EmailCampaignStatus,
  UnknownBasisPolicy,
  countryName,
  csvText,
  parseCsv,
  splitContactList,
  type ContactListSendableDto,
  type EmailCampaignDto,
  type EmailCampaignPreviewDto,
  type EmailCampaignRecipientDto,
  type EmailCampaignReviewDto,
  type LawfulBasis,
  type LeadImportReport
} from '@leadmate/shared';
import { ApiClientError, request } from './api-client';
import { emailCampaignApi, type EmailCampaignForm } from './email-campaign-api';
import { contactListApi } from './saved-list-api';

/** The importer looks up at most 100 mail domains per request. */
const ROWS_PER_PART = 100;
const RECIPIENTS_PER_CALL = 2000;
export const EASY_LIST_MAX_ROWS = 5000;
export const EASY_LIST_MAX_BYTES = 5 * 1024 * 1024;

export type EasyBasis = Exclude<LawfulBasis, 'UNKNOWN'>;

export const EASY_BASIS_OPTIONS: { value: EasyBasis; label: string }[] = [
  { value: 'EXISTING_CUSTOMER', label: 'আমাদের পুরনো customer' },
  { value: 'CONSENT', label: 'তারা নিজেরাই email চেয়েছেন' },
  { value: 'LEGITIMATE_INTEREST', label: 'ব্যবসার email, তাদের website বা কার্ড থেকে নেওয়া' }
];

export const REJECT_REASON_BN: Record<string, string> = {
  MISSING_NAME: 'নাম নেই',
  MISSING_CONTACT: 'email নেই',
  INVALID_EMAIL: 'email ঠিকানা ভুল',
  DISPOSABLE_EMAIL: 'অস্থায়ী (ভুয়া) email',
  INVALID_COUNTRY: 'দেশ লেখা নেই বা চেনা যায়নি',
  NO_MAIL_SERVER: 'এই ঠিকানায় email পৌঁছাবে না',
  SUPPRESSED: 'আর email চান না, বা আগের email ফেরত এসেছে',
  DUPLICATE_IN_FILE: 'list-এ দুবার আছে',
  BOUNCED: 'আগের email ফেরত এসেছে (bounce)',
  STOPPED: 'আর email চান না বলে জানিয়েছেন',
  SKIPPED: 'list-এর এই লাইনগুলোয় ঠিক email নেই',
  CONTACT_DELETED: 'contact-টা app থেকে মুছে ফেলা হয়েছে'
};

export const BLOCK_REASON_BN: Record<string, string> = {
  NO_EMAIL: 'email নেই',
  INVALID_EMAIL: 'email ঠিকানা ভুল',
  SUPPRESSED: 'আর email চান না, বা আগের email ফেরত এসেছে',
  LAWFUL_BASIS_UNKNOWN: 'কোথায় পাওয়া contact, তা আগে লেখা হয়নি',
  COUNTRY_NOT_ALLOWED: 'এই দেশ বাদ দেওয়া আছে',
  DUPLICATE_EMAIL: 'একই email আরেকবার আছে',
  MISSING_FIELD: 'email-এ বসানোর মতো তথ্য নেই'
};

export interface EmailTemplate {
  key: string;
  label: string;
  subject: string;
  body: string;
}

/** Starting points only: the parts in [brackets] must be filled in before sending. */
export const EASY_TEMPLATES: EmailTemplate[] = [
  {
    key: 'intro',
    label: 'পরিচয় দেওয়া',
    subject: 'A quick introduction',
    body: 'Hello,\n\nWe are {{sender_name}}. We help businesses with [what you do].\n\nYou can see more here: [your website link]\n\nWould you like to know more? Just reply to this email.\n\nBest regards,\n[your name]\n{{sender_name}}'
  },
  {
    key: 'product',
    label: 'Product দেখানো',
    subject: '[product name] for your business',
    body: 'Hello,\n\nWe would like to show you [product name]. It helps you [main benefit].\n\nSee it here: [product link]\n\nIf you want the price or a short demo, just reply to this email.\n\nBest regards,\n[your name]\n{{sender_name}}'
  },
  {
    key: 'offer',
    label: 'অফার জানানো',
    subject: 'An offer for you: [short offer]',
    body: 'Hello,\n\nWe have an offer for you: [your offer].\n\nIt is valid until [date].\n\nTo use it, just reply to this email.\n\nBest regards,\n[your name]\n{{sender_name}}'
  }
];

export const DEFAULT_REMINDER = 'Hello,\n\nI wanted to ask if you had time to read my last email.\n\nIf you have any question, just reply.\n\nBest regards,\n{{sender_name}}';

/** "[your name]" and similar parts a person still has to fill in. */
export function unfilledParts(...texts: string[]): string[] {
  return [...new Set(texts.flatMap((t) => t.match(/\[[^\]\n]{1,80}\]/g) ?? []))];
}

/** Excel saves CSV as UTF-8, UTF-16 or Windows-1252 depending on the version. */
export function decodeListFile(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(buffer);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(buffer);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('windows-1252').decode(buffer);
  }
}

type ExcelCell = string | number | boolean | Date | null;

/** The first sheet that has an email address, as CSV text; the first sheet with anything in it when none has. */
export function excelSheetsToCsv(sheets: readonly { data: readonly (readonly ExcelCell[])[] }[]): string {
  const filled = sheets.filter((s) => s.data.some((row) => row.some((cell) => cell !== null && cell !== '')));
  const sheet = filled.find((s) => s.data.some((row) => row.some((cell) => typeof cell === 'string' && /\S@\S/.test(cell)))) ?? filled[0];
  if (!sheet) return '';
  const text = (cell: ExcelCell | undefined) =>
    cell === null || cell === undefined ? '' : cell instanceof Date ? cell.toISOString().slice(0, 10) : String(cell).replace(/\s+/g, ' ').trim();
  const rows = sheet.data.map((row) => Array.from(row, text)).filter((row) => row.some((cell) => cell !== ''));
  // Columns without a title and without any value are only formatting.
  const used = (rows[0] ?? []).map((_, column) => column).filter((column) => rows.some((row) => row[column]));
  return csvText(rows.map((row) => used.map((column) => row[column] ?? '')));
}

/** Reads a chosen .xlsx or CSV file as CSV text. The file stays in the browser. */
export async function readListFile(file: File): Promise<string> {
  if (!/\.xlsx$/i.test(file.name)) return decodeListFile(await file.arrayBuffer());
  const { default: readSheets } = await import('read-excel-file/universal-single-thread');
  return excelSheetsToCsv(await readSheets(await file.arrayBuffer()));
}

/** Keeps the list as a saved Excel; its rows are added by processList. */
export async function createSavedList(list: EasyList, fileName: string, now: Date): Promise<string> {
  const { parts } = splitContactList(list.text, ROWS_PER_PART);
  const header = parseCsv(parts[0] ?? '')[0] ?? ['email'];
  const name = fileName.replace(/\.[a-z0-9]+$/i, '').trim() || `Paste করা list ${now.toISOString().slice(0, 10)}`;
  const { id } = await contactListApi.create({
    name: name.slice(0, CONTACT_LIST_LIMITS.NAME_MAX),
    fileName: fileName || null,
    columns: header.slice(0, CONTACT_LIST_LIMITS.COLUMNS_MAX),
    lawfulBasis: list.basis
  });
  return id;
}

/** A saved list as a checked list: only people who may still get email. */
export function sendableToResult(list: ContactListSendableDto): ListResult {
  const left = (['BOUNCED', 'STOPPED', 'SKIPPED'] as const).map((state) => ({ reason: state, rows: list.counts[state] }));
  return {
    rows: list.rows,
    added: 0,
    existing: list.leadIds.length,
    leadIds: list.leadIds,
    countries: list.countries,
    withoutName: list.withoutName,
    skipped: left.filter((s) => s.rows > 0)
  };
}

export interface EasyList {
  text: string;
  defaultCountry: string;
  basis: EasyBasis;
  sourceNote: string;
}

export interface ListResult {
  rows: number;
  /** Contacts that were not in the CRM yet. */
  added: number;
  existing: number;
  leadIds: string[];
  countries: { country: string; contacts: number }[];
  withoutName: number;
  skipped: { reason: string; rows: number }[];
}

export function mergeListReports(rows: number, reports: readonly LeadImportReport[]): ListResult {
  const ids = new Set<string>();
  const existing = new Set<string>();
  const countries = new Map<string, number>();
  const skipped = new Map<string, number>();
  let added = 0;
  let withoutName = 0;
  for (const r of reports) {
    added += r.created;
    withoutName += r.withoutName;
    r.createdLeadIds.forEach((id) => ids.add(id));
    r.existingLeadIds.forEach((id) => {
      existing.add(id);
      ids.add(id);
    });
    r.countries.forEach((c) => countries.set(c.country, (countries.get(c.country) ?? 0) + c.contacts));
    [...r.rejected, ...r.duplicates.filter((d) => !d.existingLeadId)].forEach((i) => skipped.set(i.reason, (skipped.get(i.reason) ?? 0) + 1));
  }
  return {
    rows,
    added,
    existing: existing.size,
    leadIds: [...ids],
    countries: [...countries].map(([country, contacts]) => ({ country, contacts })).sort((a, b) => b.contacts - a.contacts),
    withoutName,
    skipped: [...skipped].map(([reason, n]) => ({ reason, rows: n })).sort((a, b) => b.rows - a.rows)
  };
}

/**
 * Checks (save = false) or saves the list, part by part; saving also fills the saved list.
 * Safe to repeat: contacts and rows are never added twice.
 */
export async function processList(
  list: EasyList,
  save: boolean,
  onProgress: (done: number, total: number) => void,
  savedListId?: string
): Promise<ListResult> {
  const { rows, parts } = splitContactList(list.text, ROWS_PER_PART);
  const reports: LeadImportReport[] = [];
  onProgress(0, rows);
  for (const csv of parts) {
    const report = await request<LeadImportReport>('/leads/import', {
      method: 'POST',
      body: JSON.stringify({
        csv,
        sourceNote: list.sourceNote,
        lawfulBasis: list.basis,
        ...(list.defaultCountry ? { defaultCountry: list.defaultCountry } : {}),
        checkMx: true,
        simpleList: true,
        ...(save && savedListId ? { savedList: { id: savedListId, firstRow: reports.length * ROWS_PER_PART + 1 } } : {}),
        dryRun: !save
      })
    });
    reports.push(report);
    onProgress(Math.min(reports.length * ROWS_PER_PART, rows), rows);
  }
  return mergeListReports(rows, reports);
}

const ZONES: Record<string, string> = {
  BD: 'Asia/Dhaka', DE: 'Europe/Berlin', AT: 'Europe/Vienna', CH: 'Europe/Zurich', GB: 'Europe/London', IE: 'Europe/Dublin',
  FR: 'Europe/Paris', ES: 'Europe/Madrid', IT: 'Europe/Rome', NL: 'Europe/Amsterdam', BE: 'Europe/Brussels', LU: 'Europe/Brussels',
  SE: 'Europe/Stockholm', DK: 'Europe/Copenhagen', NO: 'Europe/Oslo', FI: 'Europe/Helsinki', PL: 'Europe/Warsaw', CZ: 'Europe/Prague',
  PT: 'Europe/Lisbon', GR: 'Europe/Athens', RO: 'Europe/Bucharest', HU: 'Europe/Prague', SK: 'Europe/Prague', SI: 'Europe/Vienna', HR: 'Europe/Vienna'
};

/** Countries whose working week is Sunday to Thursday. */
const SUNDAY_WEEK = new Set(['BD', 'SA', 'KW', 'QA', 'BH', 'OM', 'JO', 'IQ', 'EG', 'DZ', 'LY', 'SY', 'YE', 'IL']);

export interface SendTimes {
  timezone: string;
  sendWindowStart: string;
  sendWindowEnd: string;
  sendDays: number[];
}

/** Office hours follow the country with the most contacts. */
export function sendTimes(when: EasyEmail['when'], countries: readonly string[]): SendTimes {
  const main = countries[0] ?? '';
  const timezone = ZONES[main] ?? 'Asia/Dhaka';
  if (when === 'ANY_TIME') return { timezone, sendWindowStart: '00:00', sendWindowEnd: '23:59', sendDays: [0, 1, 2, 3, 4, 5, 6] };
  return { timezone, sendWindowStart: '09:00', sendWindowEnd: '17:00', sendDays: SUNDAY_WEEK.has(main) ? [0, 1, 2, 3, 4] : [1, 2, 3, 4, 5] };
}

const DAYS_BN = ['রবিবার', 'সোমবার', 'মঙ্গলবার', 'বুধবার', 'বৃহস্পতিবার', 'শুক্রবার', 'শনিবার'];
const toMinutes = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));

function clockBn(hm: string): string {
  const [h, m] = [Number(hm.slice(0, 2)), Number(hm.slice(3, 5))];
  const part = h < 5 ? 'রাত' : h < 12 ? 'সকাল' : h < 15 ? 'দুপুর' : h < 18 ? 'বিকাল' : h < 20 ? 'সন্ধ্যা' : 'রাত';
  return `${part} ${bnNumber(h % 12 || 12)}${m ? `:${bnNumber(m).padStart(2, '০')}` : 'টা'}`;
}

/** "রবিবার সকাল ৯টা" when emails wait for the next sending time; null when they can go now. */
export function nextOpeningBn(t: SendTimes, now: Date): string | null {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: t.timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const today = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  const minutes = Number(get('hour')) * 60 + Number(get('minute'));
  const start = toMinutes(t.sendWindowStart);
  if (t.sendDays.includes(today) && minutes >= start && minutes < toMinutes(t.sendWindowEnd)) return null;
  for (let ahead = 0; ahead <= 7; ahead++) {
    const day = (today + ahead) % 7;
    if (!t.sendDays.includes(day) || (ahead === 0 && minutes >= start)) continue;
    const name = ahead === 0 ? 'আজ' : ahead === 1 ? `আগামীকাল (${DAYS_BN[day]})` : DAYS_BN[day];
    return `${name} ${clockBn(t.sendWindowStart)}${t.timezone === 'Asia/Dhaka' ? '' : ' (তাদের দেশের সময়)'}`;
  }
  return null;
}

export interface EasyEmail {
  productId: string | null;
  demoLibraryItemId: string | null;
  subject: string;
  body: string;
  reminder: string | null;
  fileId: string | null;
  /** Null: the main address of the app. */
  senderId?: string | null;
  when: 'OFFICE_HOURS' | 'ANY_TIME';
  perDay: number;
}

const PDF_FIELD = /\{\{\s*pdf_link\s*(?:\|[^{}]*)?\}\}/i;

/** Puts "PDF: <link>" before the closing lines, unless the person placed it already. */
export function withPdfLine(body: string): string {
  if (PDF_FIELD.test(body)) return body;
  const parts = body.trimEnd().split(/\n[ \t]*\n/);
  const closing = parts.length > 1 && /\{\{\s*sender_name/i.test(parts[parts.length - 1]!) ? parts.pop() : null;
  return [...parts, 'PDF: {{pdf_link}}', ...(closing ? [closing] : [])].join('\n\n');
}

export function buildCampaignForm(email: EasyEmail, countries: readonly string[], basis: EasyBasis, now: Date): EmailCampaignForm {
  return {
    name: `${email.subject.replace(/\{\{[^}]*\}\}/g, '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Email'} · ${now.toISOString().slice(0, 10)}`,
    productId: email.productId,
    demoLibraryItemId: email.demoLibraryItemId,
    allowedCountries: [...countries],
    // The person said where this whole list comes from; contacts saved earlier without a note are covered by that answer.
    unknownBasisPolicy: basis === 'LEGITIMATE_INTEREST' ? UnknownBasisPolicy.TREAT_AS_LEGITIMATE_INTEREST : UnknownBasisPolicy.BLOCK,
    dailyLimit: email.perDay,
    ...sendTimes(email.when, countries),
    trackClicks: true,
    trackOpens: true,
    fileId: email.fileId,
    senderId: email.senderId ?? null,
    steps: [
      { delayDays: 0, subjectTemplate: email.subject, bodyTemplate: email.fileId ? withPdfLine(email.body) : email.body },
      ...(email.reminder ? [{ delayDays: 3, subjectTemplate: `Re: ${email.subject}`.slice(0, 200), bodyTemplate: email.reminder }] : [])
    ]
  };
}

export interface ReadyToSend {
  campaign: EmailCampaignDto;
  review: EmailCampaignReviewDto;
  preview: EmailCampaignPreviewDto | null;
  recipients: EmailCampaignRecipientDto[];
}

/** Creates (or updates) the draft campaign and checks every contact. Nothing is sent. */
export async function prepareCampaign(campaignId: string | null, form: EmailCampaignForm, leadIds: readonly string[], onCreated: (id: string) => void): Promise<ReadyToSend> {
  let id = campaignId;
  if (id) {
    await emailCampaignApi.update(id, form);
  } else {
    id = (await emailCampaignApi.create(form)).id;
    onCreated(id);
  }
  for (let i = 0; i < leadIds.length; i += RECIPIENTS_PER_CALL) await emailCampaignApi.addRecipients(id, leadIds.slice(i, i + RECIPIENTS_PER_CALL));
  const review = await emailCampaignApi.review(id);
  const [campaign, ready] = await Promise.all([emailCampaignApi.get(id), emailCampaignApi.listRecipients(id, 'READY', 1, 10)]);
  const preview = ready[0] ? await emailCampaignApi.preview(id, ready[0].id) : null;
  return { campaign, review, preview, recipients: ready };
}

/** The person has seen the review and confirmed: approve exactly that version, then start it. */
export async function approveAndStart(id: string, reviewHash: string): Promise<EmailCampaignDto> {
  const current = await emailCampaignApi.get(id);
  if (current.status !== EmailCampaignStatus.APPROVED) await emailCampaignApi.approve(id, reviewHash);
  return emailCampaignApi.start(id);
}

export function countryLabel(code: string): string {
  const en = countryName(code, 'en');
  const bn = countryName(code, 'bn');
  return bn === en ? en : `${en} (${bn})`;
}

export const bnNumber = (n: number) => n.toLocaleString('bn-BD');

export function errorBn(err: unknown): string {
  if (!(err instanceof ApiClientError)) return 'Internet বা app-এর সাথে যোগাযোগ হয়নি। একটু পরে আবার চেষ্টা করুন।';
  if (err.statusCode === 401) return 'আপনার login শেষ হয়ে গেছে। আবার login করুন।';
  if (err.statusCode === 403) return 'এই কাজের অনুমতি আপনার account-এ নেই। Manager-কে বলুন।';
  if (/email, phone or website column|name column/i.test(err.message)) return 'File-এ email-এর column পাওয়া যায়নি। প্রথম লাইনে "email" লেখা আছে কি না দেখুন।';
  if (/AI is not set up/i.test(err.message)) return 'AI এখনো চালু করা নেই। Settings → AI Models-এ Gemini key বসাতে হবে। ততক্ষণ নিচে নিজে লিখতে পারেন।';
  if (/AI key was refused/i.test(err.message)) return 'Gemini key কাজ করছে না। Settings → AI Models-এ নতুন key বসান। ততক্ষণ নিচে নিজে লিখতে পারেন।';
  if (/AI limit|Too many AI/i.test(err.message)) return 'AI-এর আজকের বা এই মুহূর্তের সীমা শেষ। একটু পরে আবার চেষ্টা করুন, অথবা নিচে নিজে লিখুন।';
  if (/AI could not/i.test(err.message)) return 'AI এবার লিখতে পারেনি। আবার চাপুন, অথবা নিচে নিজে লিখুন।';
  if (/link must start/i.test(err.message)) return 'Link-টা ঠিক নেই। https:// দিয়ে শুরু করে পুরো link দিন।';
  if (/sending address is switched off/i.test(err.message)) return 'যে mail থেকে পাঠাতে চান সেটা বন্ধ, বা test করা হয়নি। Settings → আমাদের Email-এ দেখুন, অথবা অন্য mail বাছুন।';
  if (/changed/i.test(err.message)) return 'এর মধ্যে কিছু বদলে গেছে। একবার "পেছনে" গিয়ে আবার দেখুন।';
  const detail = err.fields && Object.keys(err.fields).length ? Object.values(err.fields).join(' ') : err.message;
  return `কাজটা হয়নি: ${detail}`;
}

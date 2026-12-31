import type {
  CampaignEmailDraftDto,
  CampaignSenderStatus,
  DraftLanguage,
  EmailCampaignDto,
  EmailCampaignFileDto,
  EmailResultsDto,
  EmailCampaignRecipientDto,
  EmailCampaignPreviewDto,
  EmailCampaignReviewDto,
  EmailCampaignReportDto,
  EmailCampaignTimelineDto,
  UnknownBasisPolicy
} from '@leadmate/shared';
import { request } from './api-client';

export interface EmailCampaignStepForm {
  delayDays: number;
  subjectTemplate: string;
  bodyTemplate: string;
}

export interface EmailCampaignForm {
  name: string;
  productId: string | null;
  demoLibraryItemId: string | null;
  allowedCountries: string[];
  unknownBasisPolicy: UnknownBasisPolicy;
  dailyLimit: number;
  timezone: string;
  sendWindowStart: string;
  sendWindowEnd: string;
  sendDays: number[];
  trackClicks: boolean;
  trackOpens: boolean;
  fileId: string | null;
  /** Null: the main address of the app. */
  senderId: string | null;
  steps: EmailCampaignStepForm[];
}

export type RecipientFilter = 'ALL' | 'READY' | 'BLOCKED' | 'ACTIVE' | 'COMPLETED' | 'SKIPPED' | 'BOUNCED' | 'COMPLAINED' | 'UNSUBSCRIBED' | 'FAILED' | 'CANCELLED' | 'REPLIED';

export interface CampaignDraftForm {
  productId: string | null;
  demoLibraryItemId: string | null;
  productName?: string;
  details?: string;
  link?: string;
  countries: string[];
  language: DraftLanguage;
  useContactName: boolean;
}

const base = '/email-campaigns';
const one = (id: string) => `${base}/${encodeURIComponent(id)}`;

export const emailCampaignApi = {
  list: () => request<EmailCampaignDto[]>(base),
  senderStatus: () => request<{ status: CampaignSenderStatus; trackingReady: boolean }>(`${base}/sender-status`),
  results: (days: number) => request<EmailResultsDto>(`${base}/results?days=${days}`),
  uploadFile: (file: File) =>
    request<EmailCampaignFileDto>(`${base}/files?name=${encodeURIComponent(file.name.slice(-200))}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/pdf' },
      body: file
    }),
  /** Opened by the browser itself (login cookie included). Our own look is not counted as a customer view. */
  fileUrl: (fileId: string) => `${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1'}${base}/files/${encodeURIComponent(fileId)}`,
  aiDraft: (form: CampaignDraftForm) => request<CampaignEmailDraftDto>(`${base}/ai-draft`, { method: 'POST', body: JSON.stringify(form) }),
  get: (id: string) => request<EmailCampaignDto>(one(id)),
  create: (form: EmailCampaignForm) => request<EmailCampaignDto>(base, { method: 'POST', body: JSON.stringify(form) }),
  update: (id: string, form: Partial<EmailCampaignForm>) =>
    request<EmailCampaignDto>(one(id), { method: 'PATCH', body: JSON.stringify(form) }),
  listRecipients: (id: string, status: RecipientFilter = 'ALL', page = 1, limit = 100) =>
    request<EmailCampaignRecipientDto[]>(`${one(id)}/recipients?status=${status}&page=${page}&limit=${limit}`),
  addRecipients: (id: string, leadIds: string[]) =>
    request<{ added: number; alreadyInCampaign: number; notFound: number; campaign: EmailCampaignDto }>(`${one(id)}/recipients`, {
      method: 'POST',
      body: JSON.stringify({ leadIds })
    }),
  removeRecipient: (id: string, recipientId: string) =>
    request<EmailCampaignDto>(`${one(id)}/recipients/${encodeURIComponent(recipientId)}`, { method: 'DELETE' }),
  preview: (id: string, recipientId: string) =>
    request<EmailCampaignPreviewDto>(`${one(id)}/recipients/${encodeURIComponent(recipientId)}/preview`),
  report: (id: string) => request<EmailCampaignReportDto>(`${one(id)}/report`),
  timeline: (id: string, recipientId: string) =>
    request<EmailCampaignTimelineDto>(`${one(id)}/recipients/${encodeURIComponent(recipientId)}/timeline`),
  /** Opened by the browser itself (login cookie included), so large files are not held in memory. */
  reportCsvUrl: (id: string) => `${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1'}${one(id)}/report.csv`,
  review: (id: string) => request<EmailCampaignReviewDto>(`${one(id)}/review`, { method: 'POST' }),
  approve: (id: string, reviewHash: string) =>
    request<EmailCampaignDto>(`${one(id)}/approve`, { method: 'POST', body: JSON.stringify({ confirm: true, reviewHash }) }),
  start: (id: string) => request<EmailCampaignDto>(`${one(id)}/start`, { method: 'POST', body: JSON.stringify({ confirm: true }) }),
  pause: (id: string, reason?: string) =>
    request<EmailCampaignDto>(`${one(id)}/pause`, { method: 'POST', body: JSON.stringify(reason ? { reason } : {}) }),
  resume: (id: string) => request<EmailCampaignDto>(`${one(id)}/resume`, { method: 'POST', body: JSON.stringify({ confirm: true }) }),
  cancel: (id: string) => request<EmailCampaignDto>(`${one(id)}/cancel`, { method: 'POST', body: JSON.stringify({ confirm: true }) })
};

/** Plain-language text for each block reason (shown next to a contact). */
export const BLOCK_REASON_LABELS: Record<string, string> = {
  NO_EMAIL: 'No email address',
  INVALID_EMAIL: 'Email address is not valid',
  SUPPRESSED: 'On the suppression list (opted out or bounced)',
  LAWFUL_BASIS_UNKNOWN: 'No lawful basis recorded',
  COUNTRY_NOT_ALLOWED: 'Country not allowed in this campaign',
  DUPLICATE_EMAIL: 'Same email as another contact in this campaign',
  MISSING_FIELD: 'A template field is empty',
  CONTACT_STOPPED: 'Contact had already stopped',
  STEP_MISSING: 'This email step no longer exists'
};

/** What a contact's status means once sending started. */
export const RECIPIENT_STATUS_LABELS: Record<string, string> = {
  READY: 'Ready',
  BLOCKED: 'Blocked',
  ACTIVE: 'In sequence',
  COMPLETED: 'All emails sent',
  SKIPPED: 'Skipped at send time',
  BOUNCED: 'Bounced',
  COMPLAINED: 'Marked as spam',
  UNSUBSCRIBED: 'Unsubscribed',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled',
  REPLIED: 'Replied — follow-ups stopped'
};

/** Time zones offered for the send window (the main European markets first). */
export const CAMPAIGN_TIME_ZONES: string[] = [
  'Europe/Berlin',
  'Europe/London',
  'Europe/Paris',
  'Europe/Madrid',
  'Europe/Rome',
  'Europe/Amsterdam',
  'Europe/Brussels',
  'Europe/Vienna',
  'Europe/Zurich',
  'Europe/Stockholm',
  'Europe/Copenhagen',
  'Europe/Oslo',
  'Europe/Helsinki',
  'Europe/Warsaw',
  'Europe/Prague',
  'Europe/Lisbon',
  'Europe/Dublin',
  'Europe/Athens',
  'Europe/Bucharest',
  'Asia/Dhaka',
  'UTC'
];

export const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function blockReasonLabel(reason: string | null, detail?: string | null): string {
  if (!reason) return '';
  const label = BLOCK_REASON_LABELS[reason] ?? reason;
  return detail ? `${label} (${detail})` : label;
}

export const CAMPAIGN_STATUS_LABELS: Record<string, string> = {
  DRAFT: 'Draft',
  APPROVED: 'Approved — ready to start',
  RUNNING: 'Sending',
  PAUSED: 'Paused',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled'
};

/** Starter text for a new campaign. Every variable here is supported. */
export const DEFAULT_CAMPAIGN_STEPS: EmailCampaignStepForm[] = [
  {
    delayDays: 0,
    subjectTemplate: 'A quick idea for {{business_name}}',
    bodyTemplate:
      'Hello {{business_name}} team,\n\nWe help {{category|businesses}} in {{city|your city}} manage customers and sales in one place.\n\nYou can see a short demo here: {{demo_link}}\n\nWould a 15-minute call next week suit you?\n\nBest regards,\n{{sender_name}}'
  },
  {
    delayDays: 3,
    subjectTemplate: 'Re: A quick idea for {{business_name}}',
    bodyTemplate: 'Hello again,\n\nJust checking whether you had a moment to look at the demo.\n\nBest regards,\n{{sender_name}}'
  }
];

export function parseCountryInput(value: string): string[] {
  return Array.from(
    new Set(
      value
        .split(/[\s,;]+/)
        .map((c) => c.trim().toUpperCase())
        .filter((c) => /^[A-Z]{2}$/.test(c))
    )
  );
}

import type {
  EmailCampaignDto,
  EmailCampaignRecipientDto,
  EmailCampaignPreviewDto,
  EmailCampaignReviewDto,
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
  steps: EmailCampaignStepForm[];
}

const base = '/email-campaigns';
const one = (id: string) => `${base}/${encodeURIComponent(id)}`;

export const emailCampaignApi = {
  list: () => request<EmailCampaignDto[]>(base),
  get: (id: string) => request<EmailCampaignDto>(one(id)),
  create: (form: EmailCampaignForm) => request<EmailCampaignDto>(base, { method: 'POST', body: JSON.stringify(form) }),
  update: (id: string, form: Partial<EmailCampaignForm>) =>
    request<EmailCampaignDto>(one(id), { method: 'PATCH', body: JSON.stringify(form) }),
  listRecipients: (id: string, status: 'READY' | 'BLOCKED' | 'ALL' = 'ALL', page = 1, limit = 100) =>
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
  review: (id: string) => request<EmailCampaignReviewDto>(`${one(id)}/review`, { method: 'POST' }),
  approve: (id: string, reviewHash: string) =>
    request<EmailCampaignDto>(`${one(id)}/approve`, { method: 'POST', body: JSON.stringify({ confirm: true, reviewHash }) })
};

/** Plain-language text for each block reason (shown next to a contact). */
export const BLOCK_REASON_LABELS: Record<string, string> = {
  NO_EMAIL: 'No email address',
  INVALID_EMAIL: 'Email address is not valid',
  SUPPRESSED: 'On the suppression list (opted out or bounced)',
  LAWFUL_BASIS_UNKNOWN: 'No lawful basis recorded',
  COUNTRY_NOT_ALLOWED: 'Country not allowed in this campaign',
  DUPLICATE_EMAIL: 'Same email as another contact in this campaign',
  MISSING_FIELD: 'A template field is empty'
};

export function blockReasonLabel(reason: string | null, detail?: string | null): string {
  if (!reason) return '';
  const label = BLOCK_REASON_LABELS[reason] ?? reason;
  return detail ? `${label} (${detail})` : label;
}

export const CAMPAIGN_STATUS_LABELS: Record<string, string> = {
  DRAFT: 'Draft',
  APPROVED: 'Approved — not sending yet',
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

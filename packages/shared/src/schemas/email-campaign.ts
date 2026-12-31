import { z } from 'zod';

/* =========================================================
 * M10 Email campaigns (rule 2.1.7, amended 2026-12-24):
 * nothing is sent until a person approves the whole campaign,
 * and every email is still checked before it goes out.
 * ========================================================= */

export const EmailCampaignStatus = {
  DRAFT: 'DRAFT',
  APPROVED: 'APPROVED',
  RUNNING: 'RUNNING',
  PAUSED: 'PAUSED',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED'
} as const;
export type EmailCampaignStatus = (typeof EmailCampaignStatus)[keyof typeof EmailCampaignStatus];

export const UnknownBasisPolicy = {
  BLOCK: 'BLOCK',
  TREAT_AS_LEGITIMATE_INTEREST: 'TREAT_AS_LEGITIMATE_INTEREST'
} as const;
export type UnknownBasisPolicy = (typeof UnknownBasisPolicy)[keyof typeof UnknownBasisPolicy];

export const EMAIL_CAMPAIGN_LIMITS = {
  NAME_MAX: 120,
  SUBJECT_MAX: 200,
  BODY_MAX: 10000,
  STEPS_MAX: 3,
  DELAY_DAYS_MAX: 60,
  DAILY_LIMIT_MAX: 2000,
  COUNTRIES_MAX: 60,
  RECIPIENTS_PER_CALL: 2000
} as const;

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

const cleanText = (min: number, max: number, label: string) =>
  z
    .string()
    .transform((v) => v.replace(CONTROL_CHARS, '').trim())
    .pipe(z.string().min(min, `${label} is required`).max(max, `${label} is too long`));

const countryCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{2}$/, 'Use two-letter country codes such as DE, FR or GB');

export const emailCampaignStepInputSchema = z
  .object({
    delayDays: z.coerce.number().int().min(0).max(EMAIL_CAMPAIGN_LIMITS.DELAY_DAYS_MAX).default(0),
    subjectTemplate: cleanText(1, EMAIL_CAMPAIGN_LIMITS.SUBJECT_MAX, 'Subject'),
    bodyTemplate: cleanText(1, EMAIL_CAMPAIGN_LIMITS.BODY_MAX, 'Email text')
  })
  .strict();
export type EmailCampaignStepInput = z.infer<typeof emailCampaignStepInputSchema>;

const stepsSchema = z
  .array(emailCampaignStepInputSchema)
  .min(1, 'Add the first email')
  .max(EMAIL_CAMPAIGN_LIMITS.STEPS_MAX, 'At most two follow-ups')
  .superRefine((steps, ctx) => {
    steps.forEach((step, index) => {
      if (index > 0 && step.delayDays < 1) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [index, 'delayDays'], message: 'A follow-up waits at least 1 day' });
      }
    });
  })
  // The first email goes out without delay.
  .transform((steps) => steps.map((step, index) => (index === 0 ? { ...step, delayDays: 0 } : step)));

const clockTime = z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a 24-hour time such as 09:00');

const timeZone = z
  .string()
  .trim()
  .min(1, 'Choose a time zone')
  .max(64)
  .refine((tz) => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, 'Unknown time zone');

const sendDays = z
  .array(z.coerce.number().int().min(0).max(6))
  .min(1, 'Choose at least one sending day')
  .max(7)
  .transform((days) => Array.from(new Set(days)).sort((a, b) => a - b));

const toMinutes = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));

/** The window must be at least one hour, start before end, on the same day. */
const windowRefinement = (v: { sendWindowStart?: string; sendWindowEnd?: string }, ctx: z.RefinementCtx) => {
  if (v.sendWindowStart === undefined || v.sendWindowEnd === undefined) return;
  if (toMinutes(v.sendWindowEnd) - toMinutes(v.sendWindowStart) < 60) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['sendWindowEnd'], message: 'The sending window must be at least one hour, ending after it starts' });
  }
};

const campaignFields = {
  name: cleanText(1, EMAIL_CAMPAIGN_LIMITS.NAME_MAX, 'Campaign name'),
  productId: z.string().uuid('Invalid product').nullable().optional(),
  demoLibraryItemId: z.string().uuid('Invalid demo').nullable().optional(),
  allowedCountries: z
    .array(countryCode)
    .min(1, 'Choose at least one country')
    .max(EMAIL_CAMPAIGN_LIMITS.COUNTRIES_MAX)
    .transform((list) => Array.from(new Set(list))),
  unknownBasisPolicy: z.enum([UnknownBasisPolicy.BLOCK, UnknownBasisPolicy.TREAT_AS_LEGITIMATE_INTEREST]),
  dailyLimit: z.coerce.number().int().min(1).max(EMAIL_CAMPAIGN_LIMITS.DAILY_LIMIT_MAX),
  timezone: timeZone,
  sendWindowStart: clockTime,
  sendWindowEnd: clockTime,
  sendDays,
  trackClicks: z.boolean(),
  trackOpens: z.boolean(),
  fileId: z.string().uuid('Invalid PDF').nullable().optional(),
  /** Address the emails come from; null is the main address of the app. */
  senderId: z.string().uuid('Invalid sending address').nullable().optional(),
  steps: stepsSchema
};

export const createEmailCampaignSchema = z
  .object({
    ...campaignFields,
    productId: campaignFields.productId.transform((v) => v ?? null),
    demoLibraryItemId: campaignFields.demoLibraryItemId.transform((v) => v ?? null),
    unknownBasisPolicy: campaignFields.unknownBasisPolicy.default(UnknownBasisPolicy.BLOCK),
    dailyLimit: campaignFields.dailyLimit.default(50),
    timezone: campaignFields.timezone.default('Europe/Berlin'),
    sendWindowStart: campaignFields.sendWindowStart.default('09:00'),
    sendWindowEnd: campaignFields.sendWindowEnd.default('17:00'),
    sendDays: campaignFields.sendDays.default([1, 2, 3, 4, 5]),
    trackClicks: campaignFields.trackClicks.default(true),
    trackOpens: campaignFields.trackOpens.default(true),
    fileId: campaignFields.fileId.transform((v) => v ?? null),
    senderId: campaignFields.senderId.transform((v) => v ?? null)
  })
  .strict()
  .superRefine(windowRefinement);
export type CreateEmailCampaignInput = z.infer<typeof createEmailCampaignSchema>;

export const updateEmailCampaignSchema = z
  .object({
    name: campaignFields.name.optional(),
    productId: campaignFields.productId,
    demoLibraryItemId: campaignFields.demoLibraryItemId,
    allowedCountries: campaignFields.allowedCountries.optional(),
    unknownBasisPolicy: campaignFields.unknownBasisPolicy.optional(),
    dailyLimit: campaignFields.dailyLimit.optional(),
    timezone: campaignFields.timezone.optional(),
    sendWindowStart: campaignFields.sendWindowStart.optional(),
    sendWindowEnd: campaignFields.sendWindowEnd.optional(),
    sendDays: campaignFields.sendDays.optional(),
    trackClicks: campaignFields.trackClicks.optional(),
    trackOpens: campaignFields.trackOpens.optional(),
    fileId: campaignFields.fileId,
    senderId: campaignFields.senderId,
    steps: stepsSchema.optional()
  })
  .strict()
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Nothing to update')
  .superRefine(windowRefinement);
export type UpdateEmailCampaignInput = z.infer<typeof updateEmailCampaignSchema>;

export const addEmailCampaignRecipientsSchema = z
  .object({
    leadIds: z
      .array(z.string().uuid('Invalid lead'))
      .min(1, 'Choose at least one contact')
      .max(EMAIL_CAMPAIGN_LIMITS.RECIPIENTS_PER_CALL, `At most ${EMAIL_CAMPAIGN_LIMITS.RECIPIENTS_PER_CALL} contacts at a time`)
      .transform((ids) => Array.from(new Set(ids)))
  })
  .strict();
export type AddEmailCampaignRecipientsInput = z.infer<typeof addEmailCampaignRecipientsSchema>;

export const approveEmailCampaignSchema = z
  .object({
    /** The approver ticks "I checked the contacts, the emails and the countries". */
    confirm: z.literal(true, { errorMap: () => ({ message: 'Confirm before approving' }) }),
    /** Hash shown on the review screen; approval fails if the campaign changed since. */
    reviewHash: z.string().regex(/^[a-f0-9]{64}$/, 'Invalid review hash')
  })
  .strict();
export type ApproveEmailCampaignInput = z.infer<typeof approveEmailCampaignSchema>;

/** Start, resume and cancel are deliberate: the person confirms. Pause needs no confirmation. */
export const emailCampaignActionSchema = z
  .object({
    confirm: z.literal(true, { errorMap: () => ({ message: 'Confirm first' }) })
  })
  .strict();
export type EmailCampaignActionInput = z.infer<typeof emailCampaignActionSchema>;

export const pauseEmailCampaignSchema = z
  .object({
    reason: z
      .string()
      .transform((v) => v.replace(CONTROL_CHARS, '').trim())
      .pipe(z.string().max(300))
      .optional()
  })
  .strict();
export type PauseEmailCampaignInput = z.infer<typeof pauseEmailCampaignSchema>;

export const EMAIL_CAMPAIGN_RECIPIENT_STATUSES = [
  'READY',
  'BLOCKED',
  'ACTIVE',
  'COMPLETED',
  'SKIPPED',
  'BOUNCED',
  'COMPLAINED',
  'UNSUBSCRIBED',
  'FAILED',
  'CANCELLED',
  'REPLIED'
] as const;

export const listEmailCampaignRecipientsQuerySchema = z
  .object({
    status: z.enum([...EMAIL_CAMPAIGN_RECIPIENT_STATUSES, 'ALL']).default('ALL'),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(200).default(50)
  })
  .strict();
export type ListEmailCampaignRecipientsQuery = z.infer<typeof listEmailCampaignRecipientsQuerySchema>;

export interface EmailCampaignStepDto {
  id: string;
  stepNumber: number;
  delayDays: number;
  subjectTemplate: string;
  bodyTemplate: string;
}

export interface EmailCampaignCounts {
  total: number;
  ready: number;
  blocked: number;
  blockedByReason: Record<string, number>;
  /** Recipients per status (ACTIVE, COMPLETED, BOUNCED, ...). */
  byStatus: Record<string, number>;
}

/** Emails of a campaign by what happened to them (step C). */
export interface EmailCampaignSendStats {
  queued: number;
  sent: number;
  delivered: number;
  bounced: number;
  complained: number;
  failed: number;
  skipped: number;
  /** Contacts who clicked a link at least once (step D). */
  clickedContacts: number;
  /** Contacts who replied (automatic answers not counted). */
  repliedContacts: number;
  /** Emails queued since today's window opened (counts against the daily limit). */
  today: number;
}

/** A PDF customers open through {{pdf_link}}. */
export interface EmailCampaignFileDto {
  id: string;
  fileName: string;
  sizeBytes: number;
}
export const EMAIL_CAMPAIGN_FILE_MAX_BYTES = 10 * 1024 * 1024;

/**
 * Opens are counted with an invisible image. In the EU/EEA, the UK and Switzerland
 * that needs consent, so emails to those countries never carry it.
 */
const NO_OPEN_TRACKING = new Set(
  'AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO GB UK CH'.split(' ')
);
export function canTrackOpens(country: string | null | undefined): boolean {
  const code = country?.trim().toUpperCase() ?? '';
  return /^[A-Z]{2}$/.test(code) && !NO_OPEN_TRACKING.has(code);
}

export interface EmailCampaignDto {
  id: string;
  organizationId: string;
  name: string;
  status: EmailCampaignStatus;
  productId: string | null;
  productName: string | null;
  demoLibraryItemId: string | null;
  demoTitle: string | null;
  allowedCountries: string[];
  unknownBasisPolicy: UnknownBasisPolicy;
  dailyLimit: number;
  timezone: string;
  sendWindowStart: string;
  sendWindowEnd: string;
  sendDays: number[];
  pauseReason: string | null;
  trackClicks: boolean;
  trackOpens: boolean;
  file: EmailCampaignFileDto | null;
  /** Null: the main address of the app. */
  sender: { id: string; email: string; displayName: string | null } | null;
  startedAt: string | Date | null;
  pausedAt: string | Date | null;
  completedAt: string | Date | null;
  cancelledAt: string | Date | null;
  approvedAt: string | Date | null;
  approvedByName: string | null;
  createdAt: string | Date;
  updatedAt: string | Date;
  steps: EmailCampaignStepDto[];
  counts: EmailCampaignCounts;
  sendStats: EmailCampaignSendStats;
}

export interface EmailCampaignRecipientDto {
  id: string;
  leadId: string;
  businessName: string;
  country: string;
  city: string;
  email: string | null;
  status: string;
  blockReason: string | null;
  blockDetail: string | null;
  currentStep: number;
  nextSendAt: string | Date | null;
  lastSentAt: string | Date | null;
  clickCount: number;
  firstClickedAt: string | Date | null;
  openCount: number;
  fileViewCount: number;
  repliedAt: string | Date | null;
}

export interface EmailCampaignPreviewDto {
  recipientId: string;
  leadId: string;
  businessName: string;
  email: string | null;
  status: string;
  blockReason: string | null;
  blockDetail: string | null;
  emails: { stepNumber: number; delayDays: number; subject: string; body: string }[];
  /** Added by the sender to every email; shown so the approver sees the real message. */
  footerPreview: string;
}

export interface EmailCampaignReviewDto {
  campaignId: string;
  counts: EmailCampaignCounts;
  /** Pass back to approve: approval fails if the campaign changed after this review. */
  reviewHash: string;
  canApprove: boolean;
  problems: string[];
}

/** M10 step F: campaign report. "Contacts" are counted once, however often they clicked or replied. */
export interface EmailCampaignReportRow {
  contacted: number;
  opened: number;
  clicked: number;
  pdfViewed: number;
  replied: number;
  unsubscribed: number;
  bounced: number;
}

export interface EmailCampaignReportDto {
  campaignId: string;
  name: string;
  status: EmailCampaignStatus;
  timezone: string;
  trackClicks: boolean;
  trackOpens: boolean;
  fileName: string | null;
  /** The app has a public address, so opens, clicks and PDF views can reach it. */
  trackingReady: boolean;
  startedAt: string | Date | null;
  completedAt: string | Date | null;
  totals: EmailCampaignReportRow & {
    contacts: number;
    /** Contacted contacts whose emails could be counted; the rates are shares of these. */
    openTracked: number;
    clickTracked: number;
    pdfSent: number;
    /** Emails that left the mailbox, follow-ups included. */
    emailsSent: number;
    complained: number;
    failed: number;
    autoReplies: number;
    /** Replies still waiting for an answer. */
    openReplies: number;
  };
  steps: { stepNumber: number; subject: string; sent: number; bounced: number; opened: number; clicked: number; pdfViewed: number; replied: number }[];
  /** Per day in the campaign time zone (YYYY-MM-DD). */
  days: { date: string; sent: number; opened: number; clicked: number; pdfViewed: number; replied: number }[];
  links: { url: string; clicks: number; contacts: number }[];
  topics: { topic: string; replies: number }[];
  countries: ({ country: string } & EmailCampaignReportRow)[];
}

export type EmailCampaignTimelineType =
  | 'ADDED'
  | 'SENT'
  | 'DELIVERED'
  | 'OPENED'
  | 'CLICKED'
  | 'PDF_VIEWED'
  | 'BOUNCED'
  | 'COMPLAINED'
  | 'FAILED'
  | 'SKIPPED'
  | 'REPLIED'
  | 'AUTO_REPLY'
  | 'ANSWERED'
  | 'UNSUBSCRIBED';

export interface EmailCampaignTimelineDto {
  recipientId: string;
  leadId: string;
  businessName: string;
  email: string | null;
  status: string;
  events: { type: EmailCampaignTimelineType; at: string | Date; title: string; detail: string | null }[];
}

/** Emails sent in one period, over all campaigns. */
export interface EmailResultsPeriod {
  from: string | Date;
  to: string | Date;
  sent: number;
  openTracked: number;
  opened: number;
  clickTracked: number;
  clicked: number;
  pdfSent: number;
  pdfViewed: number;
  replied: number;
}
export interface EmailResultsDto {
  days: number;
  trackingReady: boolean;
  current: EmailResultsPeriod;
  /** The same number of days just before. */
  previous: EmailResultsPeriod;
}
export const EMAIL_RESULT_DAYS = [7, 30, 90] as const;
export const emailResultsQuerySchema = z
  .object({ days: z.coerce.number().refine((d) => (EMAIL_RESULT_DAYS as readonly number[]).includes(d), 'Choose 7, 30 or 90 days').default(30) })
  .strict();

/** The worker writes this key every few seconds; when it is gone, nobody is sending. */
export const SENDER_HEARTBEAT = { KEY: 'campaign-sender:heartbeat', INTERVAL_MS: 15_000, TTL_SECONDS: 45 } as const;
export type SenderHeartbeatValue = 'ON' | 'OFF';
export type CampaignSenderStatus = 'RUNNING' | 'SENDER_DOWN' | 'REDIS_DOWN' | 'SWITCHED_OFF';

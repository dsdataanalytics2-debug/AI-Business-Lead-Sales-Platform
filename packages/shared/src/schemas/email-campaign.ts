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
  steps: stepsSchema
};

export const createEmailCampaignSchema = z
  .object({
    ...campaignFields,
    productId: campaignFields.productId.transform((v) => v ?? null),
    demoLibraryItemId: campaignFields.demoLibraryItemId.transform((v) => v ?? null),
    unknownBasisPolicy: campaignFields.unknownBasisPolicy.default(UnknownBasisPolicy.BLOCK),
    dailyLimit: campaignFields.dailyLimit.default(50)
  })
  .strict();
export type CreateEmailCampaignInput = z.infer<typeof createEmailCampaignSchema>;

export const updateEmailCampaignSchema = z
  .object({
    name: campaignFields.name.optional(),
    productId: campaignFields.productId,
    demoLibraryItemId: campaignFields.demoLibraryItemId,
    allowedCountries: campaignFields.allowedCountries.optional(),
    unknownBasisPolicy: campaignFields.unknownBasisPolicy.optional(),
    dailyLimit: campaignFields.dailyLimit.optional(),
    steps: stepsSchema.optional()
  })
  .strict()
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Nothing to update');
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

export const listEmailCampaignRecipientsQuerySchema = z
  .object({
    status: z.enum(['READY', 'BLOCKED', 'ALL']).default('ALL'),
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
  approvedAt: string | Date | null;
  approvedByName: string | null;
  createdAt: string | Date;
  updatedAt: string | Date;
  steps: EmailCampaignStepDto[];
  counts: EmailCampaignCounts;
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

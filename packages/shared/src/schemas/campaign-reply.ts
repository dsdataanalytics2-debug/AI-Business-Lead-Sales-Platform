/**
 * M10 step E: inbox of replies to email campaigns, and our answers to them.
 */
import { z } from 'zod';
import type { ReplyClassificationCategory } from './outreach-governance.js';

export const CAMPAIGN_REPLY_STATUSES = ['OPEN', 'ANSWERED', 'CLOSED'] as const;
export type CampaignReplyStatus = (typeof CAMPAIGN_REPLY_STATUSES)[number];
export type CampaignAnswerStatus = 'DRAFT' | 'APPROVED' | 'SENDING' | 'SENT' | 'FAILED';
export type CampaignAnswerSource = 'AI' | 'TEMPLATE' | 'PERSON';

export const listCampaignRepliesQuerySchema = z
  .object({
    status: z.enum([...CAMPAIGN_REPLY_STATUSES, 'ALL']).default('OPEN'),
    campaignId: z.string().uuid().optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(50)
  })
  .strict();
export type ListCampaignRepliesQuery = z.infer<typeof listCampaignRepliesQuerySchema>;

// Control characters except tab and newline.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F]/g;

const answerText = {
  subject: z
    .string()
    .transform((v) => v.replace(/[\r\n\t]+/g, ' ').replace(CONTROL, '').trim())
    .pipe(z.string().min(1, 'Write a subject').max(200)),
  body: z
    .string()
    .transform((v) => v.replace(/\r\n?/g, '\n').replace(CONTROL, '').trim())
    .pipe(z.string().min(1, 'Write an answer').max(10_000))
};

export const saveCampaignAnswerSchema = z.object(answerText).strict();
export type SaveCampaignAnswerInput = z.infer<typeof saveCampaignAnswerSchema>;

/** The approver sends back the exact text they read; that text is what goes out. */
export const approveCampaignAnswerSchema = z
  .object({ ...answerText, confirm: z.literal(true, { errorMap: () => ({ message: 'Confirm first' }) }) })
  .strict();
export type ApproveCampaignAnswerInput = z.infer<typeof approveCampaignAnswerSchema>;

export interface CampaignReplyListItemDto {
  id: string;
  campaignId: string;
  campaignName: string;
  recipientId: string;
  leadId: string;
  businessName: string;
  fromEmail: string;
  subject: string | null;
  snippet: string;
  /** Null for automatic answers. */
  classification: ReplyClassificationCategory | null;
  isAutoReply: boolean;
  status: CampaignReplyStatus;
  receivedAt: string | Date;
  answerStatus: CampaignAnswerStatus | null;
}

export interface CampaignReplyListDto {
  replies: CampaignReplyListItemDto[];
  counts: Record<CampaignReplyStatus, number>;
  total: number;
  page: number;
  totalPages: number;
}

export interface CampaignAnswerDto {
  id: string;
  status: CampaignAnswerStatus;
  source: CampaignAnswerSource;
  model: string | null;
  subject: string;
  body: string;
  warnings: string[];
  toEmail: string;
  approvedAt: string | Date | null;
  approvedByName: string | null;
  sentAt: string | Date | null;
  safeError: string | null;
  updatedAt: string | Date;
}

export interface CampaignReplyDetailDto extends CampaignReplyListItemDto {
  city: string;
  country: string;
  /** Emails both ways with this contact in this campaign, oldest first. */
  conversation: { kind: 'OUR_EMAIL' | 'REPLY' | 'AUTO_REPLY' | 'OUR_ANSWER'; at: string | Date; subject: string | null; body: string }[];
  answer: CampaignAnswerDto | null;
  suppressed: boolean;
  /** Why it cannot be answered, or null. */
  cannotAnswerReason: string | null;
}

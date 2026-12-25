import dotenv from 'dotenv';
import path from 'node:path';
import { z } from 'zod';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

const workerEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  REDIS_URL: z.string().default('redis://localhost:6379/0'),
  REDIS_KEY_PREFIX: z.string().default('leadmate'),
  OUTREACH_WHATSAPP_PROVIDER: z.enum(['mock', 'meta']).optional(),
  META_WHATSAPP_ACCESS_TOKEN: z.string().optional(),
  META_WHATSAPP_PHONE_NUMBER_ID: z.string().optional(),
  META_WHATSAPP_API_VERSION: z.string().default('v22.0'),
  META_WHATSAPP_BASE_URL: z.string().default('https://graph.facebook.com'),
  META_WHATSAPP_TIMEOUT_MS: z.coerce.number().default(10000),

  OUTREACH_EMAIL_PROVIDER: z.enum(['mock', 'resend', 'smtp']).optional(),
  RESEND_API_KEY: z.string().optional(),
  RESEND_FROM_EMAIL: z.string().optional(),
  RESEND_FROM_NAME: z.string().optional(),
  RESEND_API_BASE_URL: z.string().default('https://api.resend.com'),
  RESEND_TIMEOUT_MS: z.coerce.number().default(10000),

  // SMTP (e.g. Hostinger business mailbox)
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(465),
  SMTP_SECURE: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_FROM_EMAIL: z.string().optional(),
  SMTP_FROM_NAME: z.string().optional(),
  SMTP_REPLY_TO: z.string().optional(),
  /** Emails per mailbox per UTC day. Keep it below the mailbox plan limit; start low while warming up. */
  SMTP_DAILY_LIMIT: z.coerce.number().int().positive().default(200),
  SMTP_TIMEOUT_MS: z.coerce.number().int().positive().default(20000),
  /** Sender name and postal address printed in every email footer. */
  EMAIL_FOOTER_TEXT: z.string().optional(),
  /** Public URL of the API, used for unsubscribe links (e.g. https://app.example.com). */
  PUBLIC_API_URL: z.string().optional(),
  UNSUBSCRIBE_TOKEN_SECRET: z.string().optional(),

  // IMAP bounce reading (same mailbox as SMTP). Off unless IMAP_HOST is set.
  IMAP_HOST: z.string().optional(),
  IMAP_PORT: z.coerce.number().int().positive().default(993),
  IMAP_USER: z.string().optional(),
  IMAP_PASS: z.string().optional(),
  IMAP_MAILBOX: z.string().default('INBOX'),
  IMAP_POLL_INTERVAL_MS: z.coerce.number().int().min(60_000).default(600_000),

  // M10 campaign sending. Off unless set to true; only approved, started campaigns are sent.
  CAMPAIGN_SENDING_ENABLED: z
    .preprocess((v) => (v === '' ? undefined : v), z.enum(['true', 'false']).default('false'))
    .transform((v) => v === 'true'),
  CAMPAIGN_SEND_RATE_PER_SECOND: z.coerce.number().int().min(1).max(50).default(1),
  CAMPAIGN_SCHEDULER_INTERVAL_MS: z.coerce.number().int().min(15_000).default(60_000),
  /** Amazon SES configuration set (adds X-SES-CONFIGURATION-SET and the lm_id message tag). */
  SES_CONFIGURATION_SET: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/, 'SES_CONFIGURATION_SET may only use letters, digits, - and _')
    .optional()
    .or(z.literal('').transform(() => undefined))
}).superRefine((data, ctx) => {
  const isProduction = data.NODE_ENV === 'production';
  if (isProduction && !data.OUTREACH_WHATSAPP_PROVIDER) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['OUTREACH_WHATSAPP_PROVIDER'],
      message: 'OUTREACH_WHATSAPP_PROVIDER must be explicitly configured in production (cannot default implicitly)'
    });
    return;
  }

  const effectiveProvider = data.OUTREACH_WHATSAPP_PROVIDER ?? 'mock';

  if (effectiveProvider === 'meta') {
    if (!data.META_WHATSAPP_ACCESS_TOKEN || data.META_WHATSAPP_ACCESS_TOKEN.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['META_WHATSAPP_ACCESS_TOKEN'],
        message: 'META_WHATSAPP_ACCESS_TOKEN is required when OUTREACH_WHATSAPP_PROVIDER is meta'
      });
    }
    if (!data.META_WHATSAPP_PHONE_NUMBER_ID || data.META_WHATSAPP_PHONE_NUMBER_ID.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['META_WHATSAPP_PHONE_NUMBER_ID'],
        message: 'META_WHATSAPP_PHONE_NUMBER_ID is required when OUTREACH_WHATSAPP_PROVIDER is meta'
      });
    }
  }

  if (isProduction && !data.OUTREACH_EMAIL_PROVIDER) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['OUTREACH_EMAIL_PROVIDER'],
      message: 'OUTREACH_EMAIL_PROVIDER must be explicitly configured in production (cannot default implicitly)'
    });
    return;
  }

  const effectiveEmailProvider = data.OUTREACH_EMAIL_PROVIDER ?? 'mock';

  if (effectiveEmailProvider === 'smtp') {
    const required: Array<[keyof typeof data, string]> = [
      ['SMTP_HOST', 'SMTP_HOST is required when OUTREACH_EMAIL_PROVIDER is smtp'],
      ['SMTP_USER', 'SMTP_USER is required when OUTREACH_EMAIL_PROVIDER is smtp'],
      ['SMTP_PASS', 'SMTP_PASS is required when OUTREACH_EMAIL_PROVIDER is smtp'],
      ['SMTP_FROM_EMAIL', 'SMTP_FROM_EMAIL is required when OUTREACH_EMAIL_PROVIDER is smtp'],
      ['EMAIL_FOOTER_TEXT', 'EMAIL_FOOTER_TEXT (sender name and postal address) is required when OUTREACH_EMAIL_PROVIDER is smtp'],
      ['PUBLIC_API_URL', 'PUBLIC_API_URL is required for unsubscribe links when OUTREACH_EMAIL_PROVIDER is smtp']
    ];
    for (const [key, message] of required) {
      const value = data[key];
      if (typeof value !== 'string' || value.trim().length === 0) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message });
      }
    }
    if (!data.UNSUBSCRIBE_TOKEN_SECRET || data.UNSUBSCRIBE_TOKEN_SECRET.length < 32) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['UNSUBSCRIBE_TOKEN_SECRET'],
        message: 'UNSUBSCRIBE_TOKEN_SECRET (32+ characters, same value as the API) is required when OUTREACH_EMAIL_PROVIDER is smtp'
      });
    }
  }

  if (effectiveEmailProvider === 'resend') {
    if (!data.RESEND_API_KEY || data.RESEND_API_KEY.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['RESEND_API_KEY'],
        message: 'RESEND_API_KEY is required when OUTREACH_EMAIL_PROVIDER is resend'
      });
    }
    if (!data.RESEND_FROM_EMAIL || data.RESEND_FROM_EMAIL.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['RESEND_FROM_EMAIL'],
        message: 'RESEND_FROM_EMAIL is required when OUTREACH_EMAIL_PROVIDER is resend'
      });
    }
  }
}).transform((data) => ({
  ...data,
  OUTREACH_WHATSAPP_PROVIDER: data.OUTREACH_WHATSAPP_PROVIDER ?? 'mock',
  OUTREACH_EMAIL_PROVIDER: data.OUTREACH_EMAIL_PROVIDER ?? 'mock'
}));

export { workerEnvSchema };

export type WorkerEnv = z.infer<typeof workerEnvSchema>;

function parseWorkerEnv(): WorkerEnv {
  const result = workerEnvSchema.safeParse(process.env);
  if (!result.success) {
    const errorDetails = result.error.format();
    console.error('Worker environment configuration error:', errorDetails);
    throw new Error('Invalid worker environment variables');
  }
  return result.data;
}

export const workerEnv = parseWorkerEnv();

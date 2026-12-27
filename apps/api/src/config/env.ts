import dotenv from 'dotenv';
import path from 'node:path';
import { z } from 'zod';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

const DEFAULT_CREDENTIAL_KEY_PLACEHOLDER = 'change-me-32-byte-secret-hex-or-string';

/** Mirrors lib/crypto.ts key rules so a bad key fails at boot, not on first use. */
export function isValidCredentialKey(value: string | undefined): boolean {
  if (!value) return false;
  const trimmed = value.trim();
  if (trimmed === DEFAULT_CREDENTIAL_KEY_PLACEHOLDER) return false;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) return false;
  return Buffer.from(trimmed, 'base64').length === 32;
}

/** Parses the Express `trust proxy` value: hop count, boolean, or address list. */
export function parseTrustProxy(value: string | undefined): boolean | number | string | undefined {
  if (value === undefined || value.trim() === '') return undefined;
  const trimmed = value.trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  return trimmed;
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(4000),
  /** Interface the API binds to. Use 127.0.0.1 on a VPS where nginx fronts the API. */
  API_HOST: z.string().min(1).default('0.0.0.0'),
  /** Express `trust proxy`. Unset = ignore X-Forwarded-For. Behind one nginx on the same host use "loopback" or "1". */
  TRUST_PROXY: z.string().optional().transform(parseTrustProxy),
  APP_BASE_URL: z.string().default('http://localhost:3000'),
  API_BASE_URL: z.string().default('http://localhost:4000'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DATABASE_URL_TEST: z.string().optional(),
  REDIS_URL: z.string().default('redis://localhost:6379/0'),
  REDIS_KEY_PREFIX: z.string().default('leadmate'),
  SESSION_SECRET: z.string().min(16, 'SESSION_SECRET must be at least 16 characters'),
  CREDENTIAL_ENCRYPTION_KEY: z.string().default(DEFAULT_CREDENTIAL_KEY_PLACEHOLDER),
  DATASOURCE_CREDENTIAL_ENCRYPTION_KEY: z.string().optional(),
  DEFAULT_TIMEZONE: z.string().default('Asia/Dhaka'),
  DEFAULT_CURRENCY: z.string().default('BDT'),

  // Outreach Delivery Provider Configuration
  OUTREACH_WHATSAPP_PROVIDER: z.enum(['mock', 'meta']).optional(),
  META_WHATSAPP_ACCESS_TOKEN: z.string().optional(),
  META_WHATSAPP_PHONE_NUMBER_ID: z.string().optional(),
  META_WHATSAPP_APP_SECRET: z.string().optional(),
  META_WHATSAPP_VERIFY_TOKEN: z.string().optional(),
  /** Meta Lead Ads webhook app secret / verify token. Fall back to the WhatsApp values when unset. */
  META_LEAD_ADS_APP_SECRET: z.string().optional(),
  META_LEAD_ADS_VERIFY_TOKEN: z.string().optional(),
  /** Meta and TikTok developer apps used to connect accounts with OAuth. Unset = connecting answers with a clear error. */
  META_APP_ID: z.string().optional(),
  META_APP_SECRET: z.string().optional(),
  TIKTOK_APP_ID: z.string().optional(),
  TIKTOK_APP_SECRET: z.string().optional(),
  META_WHATSAPP_API_VERSION: z.string().default('v22.0'),
  META_WHATSAPP_BASE_URL: z.string().default('https://graph.facebook.com'),
  META_WHATSAPP_TIMEOUT_MS: z.coerce.number().default(10000),

  OUTREACH_EMAIL_PROVIDER: z.enum(['mock', 'resend', 'smtp']).optional(),
  RESEND_API_KEY: z.string().optional(),
  RESEND_FROM_EMAIL: z.string().optional(),
  RESEND_FROM_NAME: z.string().optional(),
  RESEND_API_BASE_URL: z.string().default('https://api.resend.com'),
  RESEND_TIMEOUT_MS: z.coerce.number().default(10000),
  RESEND_WEBHOOK_SECRET: z.string().optional(),
  /** Signs unsubscribe links in outreach email (same value in API and worker; 32+ chars). */
  UNSUBSCRIBE_TOKEN_SECRET: z.string().optional(),
  /** Address customers reach the API at (same value as the worker). Unset = opens, clicks and PDF views cannot be counted. */
  PUBLIC_API_URL: z.string().optional(),
  /** ARN of the SNS topic that carries SES events; the SES webhook accepts only this topic. Off when unset. */
  SES_SNS_TOPIC_ARN: z
    .string()
    .regex(/^arn:aws[a-z-]*:sns:[a-z0-9-]+:\d{12}:[A-Za-z0-9_-]{1,256}$/, 'SES_SNS_TOPIC_ARN must be an SNS topic ARN')
    .optional()
    .or(z.literal('').transform(() => undefined))
}).superRefine((data, ctx) => {
  const isProduction = data.NODE_ENV === 'production';

  // lib/crypto.ts reads DATASOURCE_CREDENTIAL_ENCRYPTION_KEY first, then CREDENTIAL_ENCRYPTION_KEY.
  const effectiveCredentialKey = data.DATASOURCE_CREDENTIAL_ENCRYPTION_KEY ?? data.CREDENTIAL_ENCRYPTION_KEY;
  if (isProduction && !isValidCredentialKey(effectiveCredentialKey)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [data.DATASOURCE_CREDENTIAL_ENCRYPTION_KEY ? 'DATASOURCE_CREDENTIAL_ENCRYPTION_KEY' : 'CREDENTIAL_ENCRYPTION_KEY'],
      message:
        'The credential encryption key must be base64 that decodes to exactly 32 bytes in production ' +
        '(generate: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64\'))")'
    });
  }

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
    if (!data.META_WHATSAPP_APP_SECRET || data.META_WHATSAPP_APP_SECRET.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['META_WHATSAPP_APP_SECRET'],
        message: 'META_WHATSAPP_APP_SECRET is required when OUTREACH_WHATSAPP_PROVIDER is meta'
      });
    }
    if (!data.META_WHATSAPP_VERIFY_TOKEN || data.META_WHATSAPP_VERIFY_TOKEN.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['META_WHATSAPP_VERIFY_TOKEN'],
        message: 'META_WHATSAPP_VERIFY_TOKEN is required when OUTREACH_WHATSAPP_PROVIDER is meta'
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

  if (effectiveEmailProvider === 'smtp' && (!data.UNSUBSCRIBE_TOKEN_SECRET || data.UNSUBSCRIBE_TOKEN_SECRET.length < 32)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['UNSUBSCRIBE_TOKEN_SECRET'],
      message: 'UNSUBSCRIBE_TOKEN_SECRET (32+ characters, same value as the worker) is required when OUTREACH_EMAIL_PROVIDER is smtp'
    });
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
    if (isProduction && (!data.RESEND_WEBHOOK_SECRET || data.RESEND_WEBHOOK_SECRET.trim().length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['RESEND_WEBHOOK_SECRET'],
        message: 'RESEND_WEBHOOK_SECRET is required in production when OUTREACH_EMAIL_PROVIDER is resend'
      });
    }
  }
}).transform((data) => ({
  ...data,
  OUTREACH_WHATSAPP_PROVIDER: data.OUTREACH_WHATSAPP_PROVIDER ?? 'mock',
  OUTREACH_EMAIL_PROVIDER: data.OUTREACH_EMAIL_PROVIDER ?? 'mock'
}));

export { envSchema };

export type Env = z.infer<typeof envSchema>;

function parseEnv(): Env {
  const result = envSchema.safeParse(process.env);
  if (!result.success) {
    const errorDetails = result.error.format();
    console.error('Environment configuration error:', errorDetails);
    throw new Error('Invalid environment variables');
  }
  return result.data;
}

export const env = parseEnv();

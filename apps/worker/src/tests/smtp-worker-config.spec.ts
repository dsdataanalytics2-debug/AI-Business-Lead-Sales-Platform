import { describe, it, expect } from 'vitest';
import { workerEnvSchema } from '../config/env.js';
import { createRedisDailyQuota } from '../providers/smtp-transport.js';

const smtpEnv = {
  NODE_ENV: 'production',
  OUTREACH_WHATSAPP_PROVIDER: 'mock',
  OUTREACH_EMAIL_PROVIDER: 'smtp',
  SMTP_HOST: 'smtp.mailbox.example',
  SMTP_USER: 'sales@acme.example',
  SMTP_PASS: 'not-a-real-password',
  SMTP_FROM_EMAIL: 'sales@acme.example',
  EMAIL_FOOTER_TEXT: 'Acme Ltd, 1 Main Road, Dhaka',
  PUBLIC_API_URL: 'https://app.acme.example',
  UNSUBSCRIBE_TOKEN_SECRET: 's'.repeat(32)
};

describe('worker SMTP configuration', () => {
  it('accepts a complete SMTP setup with safe defaults', () => {
    const parsed = workerEnvSchema.parse(smtpEnv);
    expect(parsed.OUTREACH_EMAIL_PROVIDER).toBe('smtp');
    expect(parsed.SMTP_PORT).toBe(465);
    expect(parsed.SMTP_DAILY_LIMIT).toBe(200);
  });

  it.each(['SMTP_HOST', 'SMTP_PASS', 'EMAIL_FOOTER_TEXT', 'PUBLIC_API_URL', 'UNSUBSCRIBE_TOKEN_SECRET'])(
    'refuses to start without %s',
    (key) => {
      const result = workerEnvSchema.safeParse({ ...smtpEnv, [key]: undefined });
      expect(result.success).toBe(false);
    }
  );
});

describe('SMTP daily quota', () => {
  it('allows up to the limit per UTC day and resets the next day', async () => {
    const store = new Map<string, number>();
    const redis = {
      incr: async (k: string) => {
        store.set(k, (store.get(k) ?? 0) + 1);
        return store.get(k)!;
      },
      decr: async (k: string) => {
        store.set(k, (store.get(k) ?? 0) - 1);
        return store.get(k)!;
      },
      expire: async () => 1
    };
    let now = new Date('2026-12-24T10:00:00Z');
    const consume = createRedisDailyQuota(redis as any, 'Sales@Acme.example', 2, 'test', () => now);
    expect([await consume(), await consume(), await consume()]).toEqual([true, true, false]);
    expect(store.get('test:smtp-daily:sales@acme.example:2026-12-24')).toBe(2);
    now = new Date('2026-12-25T00:00:01Z');
    expect(await consume()).toBe(true);
  });
});

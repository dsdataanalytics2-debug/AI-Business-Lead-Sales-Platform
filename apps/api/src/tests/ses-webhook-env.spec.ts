import { describe, it, expect } from 'vitest';
import { envSchema } from '../config/env.js';

describe('SES webhook setting', () => {
  it('an empty SES_SNS_TOPIC_ARN means "not set"; a bad value is refused', () => {
    const base = { ...process.env };
    const empty = envSchema.safeParse({ ...base, SES_SNS_TOPIC_ARN: '' });
    expect(empty.success).toBe(true);
    expect(empty.success && empty.data.SES_SNS_TOPIC_ARN).toBeUndefined();
    const good = envSchema.safeParse({ ...base, SES_SNS_TOPIC_ARN: 'arn:aws:sns:eu-central-1:123456789012:leadatlas-ses-events' });
    expect(good.success && good.data.SES_SNS_TOPIC_ARN).toBe('arn:aws:sns:eu-central-1:123456789012:leadatlas-ses-events');
    const bad = envSchema.safeParse({ ...base, SES_SNS_TOPIC_ARN: 'https://evil.example' });
    expect(bad.success).toBe(false);
  });
});

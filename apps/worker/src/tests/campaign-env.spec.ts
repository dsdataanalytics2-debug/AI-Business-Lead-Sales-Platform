import { describe, it, expect } from 'vitest';
import { workerEnvSchema } from '../config/env.js';

describe('campaign sending settings', () => {
  it('is off unless explicitly true, and empty values mean "not set"', () => {
    expect(workerEnvSchema.parse({}).CAMPAIGN_SENDING_ENABLED).toBe(false);
    expect(workerEnvSchema.parse({ CAMPAIGN_SENDING_ENABLED: '' }).CAMPAIGN_SENDING_ENABLED).toBe(false);
    expect(workerEnvSchema.parse({ CAMPAIGN_SENDING_ENABLED: 'true' }).CAMPAIGN_SENDING_ENABLED).toBe(true);
    expect(() => workerEnvSchema.parse({ CAMPAIGN_SENDING_ENABLED: 'yes' })).toThrow();
    expect(workerEnvSchema.parse({ SES_CONFIGURATION_SET: '' }).SES_CONFIGURATION_SET).toBeUndefined();
    expect(workerEnvSchema.parse({ SES_CONFIGURATION_SET: 'leadatlas-campaigns' }).SES_CONFIGURATION_SET).toBe('leadatlas-campaigns');
    expect(() => workerEnvSchema.parse({ SES_CONFIGURATION_SET: 'bad name\r\nX: y' })).toThrow();
    expect(workerEnvSchema.parse({}).CAMPAIGN_SEND_RATE_PER_SECOND).toBe(1);
  });
});

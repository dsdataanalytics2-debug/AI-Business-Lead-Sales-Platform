import { describe, it, expect, afterEach, vi } from 'vitest';
import { ErrorCodes } from '@leadmate/shared';
import {
  businessSearchService,
  isFixtureProvider,
  isFixtureDataAllowed
} from '../services/business-search.service.js';

const context = {
  organizationId: '00000000-0000-4000-8000-000000000001',
  userId: '00000000-0000-4000-8000-000000000002',
  correlationId: 'fixture-guard-test'
};

const subQuery = { q: 'Dental Clinic', location: 'Dhaka', limit: 5 };

describe('Sample-data (fixture) provider production guard', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('classifies mock, public-directory and public-rfq as fixture providers in any spelling', () => {
    for (const name of ['MOCK', 'mock', 'PUBLIC_DIRECTORY', 'public-directory', 'PUBLIC_RFQ', 'public-rfq']) {
      expect(isFixtureProvider(name)).toBe(true);
    }
    for (const name of ['OPENSTREETMAP', 'google-places', 'AUTO', 'facebook-lead-ads']) {
      expect(isFixtureProvider(name)).toBe(false);
    }
  });

  it('allows fixture data outside production and refuses it in production', () => {
    vi.stubEnv('NODE_ENV', 'test');
    expect(isFixtureDataAllowed()).toBe(true);
    vi.stubEnv('NODE_ENV', 'production');
    expect(isFixtureDataAllowed()).toBe(false);
  });

  it.each(['MOCK', 'PUBLIC_DIRECTORY', 'PUBLIC_RFQ'])(
    'rejects an explicit %s search in production with SOURCE_NOT_APPROVED',
    async (provider) => {
      vi.stubEnv('NODE_ENV', 'production');
      await expect(
        (businessSearchService as any).executeSingleProviderSearch(subQuery, provider, context)
      ).rejects.toMatchObject({ code: ErrorCodes.SOURCE_NOT_APPROVED, statusCode: 400 });
    }
  );

  it('still serves the mock provider outside production', async () => {
    vi.stubEnv('NODE_ENV', 'test');
    const results = await (businessSearchService as any).executeSingleProviderSearch(subQuery, 'MOCK', context);
    expect(Array.isArray(results)).toBe(true);
    expect(results.length).toBeGreaterThan(0);
  });

  it.each(['mock', 'public-rfq'])('refuses to save a %s record into the CRM in production', async (provider) => {
    vi.stubEnv('NODE_ENV', 'production');
    await expect(
      businessSearchService.saveLead({ provider, externalId: 'egp_101' } as any, context)
    ).rejects.toMatchObject({ code: ErrorCodes.SOURCE_NOT_APPROVED });
  });
});

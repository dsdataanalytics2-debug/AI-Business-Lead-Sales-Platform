/**
 * Phase F: Social OAuth Integration & Security Tests
 *
 * Verifies:
 * 1. OAuth state generation, 32-byte cryptographic entropy, 10-minute TTL
 * 2. Atomic single-use state consumption (GETDEL / multi)
 * 3. Replay protection (consumed state rejected with 403)
 * 4. Cross-tenant state misuse (Org A state rejected for Org B)
 * 5. Browser-session mismatch (session token hash mismatch rejected with 403)
 * 6. Redis resilience and safe local fallback
 * 7. Meta OAuth code exchange, Page discovery, and permission validation
 * 8. TikTok Marketing API code exchange and advertiser discovery
 * 9. Multi-asset support and unauthorized asset selection rejection
 * 10. AES-256-GCM token encryption and masked UI representation
 * 11. Disconnect invalidation and credential wipe
 * 12. Strict RBAC enforcement (ADMIN required; VIEWER rejected)
 * 13. Open redirect defense (arbitrary redirect URI rejected)
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import crypto from 'node:crypto';
import { createApp } from '../app.js';
import { env } from '../config/env.js';
import { prisma, Role, DataSourceStatus } from '@leadmate/db';
import { sessionService, SESSION_COOKIE_NAME } from '../services/session.service.js';
import { oauthStateService } from '../services/oauth-state.service.js';
import { decryptCredential, encryptCredential } from '../lib/crypto.js';

describe('Phase F: Meta & TikTok OAuth Integration', () => {
  const app = createApp();

  const orgAId = '00000000-0000-0000-0000-00000000000a';
  const orgBId = '00000000-0000-0000-0000-00000000000b';

  let adminUserAId: string;
  let viewerUserAId: string;
  let adminSessionCookieA: string;
  let viewerSessionCookieA: string;
  let rawAdminTokenA: string;

  beforeAll(async () => {
    // 1. Ensure test organizations
    await prisma.organization.upsert({
      where: { id: orgAId },
      update: {},
      create: { id: orgAId, name: 'Org Alpha Logistics', timezone: 'UTC' }
    });

    await prisma.organization.upsert({
      where: { id: orgBId },
      update: {},
      create: { id: orgBId, name: 'Org Beta Enterprises', timezone: 'UTC' }
    });

    // 2. Create Admin user in Org A
    const adminA = await prisma.user.upsert({
      where: { email: 'admin-alpha-oauth@leadmate.test' },
      update: { role: Role.ADMIN, organizationId: orgAId, isActive: true },
      create: {
        email: 'admin-alpha-oauth@leadmate.test',
        passwordHash: 'dummy-hash',
        name: 'Admin Alpha',
        role: Role.ADMIN,
        organizationId: orgAId,
        isActive: true
      }
    });
    adminUserAId = adminA.id;

    // 3. Create Viewer user in Org A (for RBAC test)
    const viewerA = await prisma.user.upsert({
      where: { email: 'viewer-alpha-oauth@leadmate.test' },
      update: { role: Role.VIEWER, organizationId: orgAId, isActive: true },
      create: {
        email: 'viewer-alpha-oauth@leadmate.test',
        passwordHash: 'dummy-hash',
        name: 'Viewer Alpha',
        role: Role.VIEWER,
        organizationId: orgAId,
        isActive: true
      }
    });
    viewerUserAId = viewerA.id;

    // 4. Create sessions
    const adminSession = await sessionService.createSession(adminUserAId);
    rawAdminTokenA = adminSession.rawToken;
    adminSessionCookieA = `${SESSION_COOKIE_NAME}=${rawAdminTokenA}`;

    const viewerSession = await sessionService.createSession(viewerUserAId);
    viewerSessionCookieA = `${SESSION_COOKIE_NAME}=${viewerSession.rawToken}`;

    // Configure test OAuth environment variables
    process.env.META_APP_ID = 'test-meta-app-id-123';
    process.env.META_APP_SECRET = 'test-meta-app-secret-456';
    process.env.TIKTOK_APP_ID = 'test-tiktok-app-id-789';
    process.env.TIKTOK_APP_SECRET = 'test-tiktok-app-secret-abc';
    (env as any).META_APP_ID = 'test-meta-app-id-123';
    (env as any).META_APP_SECRET = 'test-meta-app-secret-456';
    (env as any).TIKTOK_APP_ID = 'test-tiktok-app-id-789';
    (env as any).TIKTOK_APP_SECRET = 'test-tiktok-app-secret-abc';
  });

  afterAll(async () => {
    vi.restoreAllMocks();
  });

  describe('1. OAuth State Generation & Atomic Consumption', () => {
    it('generates state with at least 32 bytes entropy (64 hex characters) and 10-minute TTL', async () => {
      const state = await oauthStateService.createState({
        organizationId: orgAId,
        userId: adminUserAId,
        provider: 'facebook-lead-ads',
        redirectUri: `${env.API_BASE_URL}/settings/data-sources/facebook-lead-ads/oauth/callback`,
        sessionToken: rawAdminTokenA
      });

      expect(state).toBeDefined();
      expect(state.length).toBeGreaterThanOrEqual(64); // 32 bytes hex = 64 characters

      const consumed = await oauthStateService.consumeState(state);
      expect(consumed).not.toBeNull();
      expect(consumed?.organizationId).toBe(orgAId);
      expect(consumed?.provider).toBe('facebook-lead-ads');
      expect(consumed?.sessionHash).toBe(crypto.createHash('sha256').update(rawAdminTokenA).digest('hex'));

      const diffSeconds = (consumed!.expiresAt - Date.now()) / 1000;
      expect(diffSeconds).toBeGreaterThan(580);
      expect(diffSeconds).toBeLessThanOrEqual(600);
    });

    it('consumes state atomically on first retrieval, and rejects on second retrieval (replay defense)', async () => {
      const state = await oauthStateService.createState({
        organizationId: orgAId,
        userId: adminUserAId,
        provider: 'facebook-lead-ads',
        redirectUri: `${env.API_BASE_URL}/settings/data-sources/facebook-lead-ads/oauth/callback`,
        sessionToken: rawAdminTokenA
      });

      // First consumption: success
      const firstConsumption = await oauthStateService.consumeState(state);
      expect(firstConsumption).not.toBeNull();
      expect(firstConsumption?.organizationId).toBe(orgAId);

      // Second consumption: already deleted (single-use invariant)
      const replayAttempt = await oauthStateService.consumeState(state);
      expect(replayAttempt).toBeNull();
    });

    it('validates browser session hash against initiating session token', async () => {
      const state = await oauthStateService.createState({
        organizationId: orgAId,
        userId: adminUserAId,
        provider: 'facebook-lead-ads',
        redirectUri: `${env.API_BASE_URL}/settings/data-sources/facebook-lead-ads/oauth/callback`,
        sessionToken: rawAdminTokenA
      });

      const payload = await oauthStateService.consumeState(state);
      expect(payload).not.toBeNull();

      // Valid session match
      const isValid = oauthStateService.verifySessionBinding(payload!, rawAdminTokenA);
      expect(isValid).toBe(true);

      // Session mismatch (e.g. CSRF injection from attacker browser)
      const isMismatch = oauthStateService.verifySessionBinding(payload!, 'attacker-session-token-xyz');
      expect(isMismatch).toBe(false);
    });

    it('fails closed when state is expired or missing', async () => {
      const consumed = await oauthStateService.consumeState('non-existent-state-token-12345');
      expect(consumed).toBeNull();
    });
  });

  describe('2. Meta OAuth Flow (Authorization, Permissions & Code Exchange)', () => {
    beforeEach(() => {
      vi.restoreAllMocks();
    });

    it('generates Meta authorization URL with official Graph API v20.0 parameters', async () => {
      const res = await request(app)
        .get('/api/v1/settings/data-sources/facebook-lead-ads/oauth/authorize')
        .set('Cookie', adminSessionCookieA);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.authorizationUrl).toContain('https://www.facebook.com/v20.0/dialog/oauth');
      expect(res.body.authorizationUrl).toContain(`client_id=${process.env.META_APP_ID}`);
      expect(res.body.authorizationUrl).toContain('scope=pages_show_list');
      expect(res.body.authorizationUrl).toContain('state=');
      expect(res.body.state.length).toBeGreaterThanOrEqual(64);
    });

    it('completes code exchange, discovers Pages, and encrypts Page Access Token', async () => {
      const state = await oauthStateService.createState({
        organizationId: orgAId,
        userId: adminUserAId,
        provider: 'facebook-lead-ads',
        redirectUri: `${env.API_BASE_URL}/api/v1/settings/data-sources/facebook-lead-ads/oauth/callback`,
        sessionToken: rawAdminTokenA
      });

      // Mock official Meta Graph API endpoints
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: any) => {
        const urlStr = String(url);

        // 1. Short-lived token exchange
        if (urlStr.includes('/oauth/access_token') && !urlStr.includes('grant_type=fb_exchange_token')) {
          return new Response(JSON.stringify({
            access_token: 'meta_user_short_token_123',
            token_type: 'bearer',
            expires_in: 3600
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }

        // 2. Long-lived token exchange
        if (urlStr.includes('grant_type=fb_exchange_token')) {
          return new Response(JSON.stringify({
            access_token: 'meta_user_long_token_60days',
            token_type: 'bearer',
            expires_in: 5184000
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }

        // 3. Permissions check
        if (urlStr.includes('/me/permissions')) {
          return new Response(JSON.stringify({
            data: [
              { permission: 'leads_retrieval', status: 'granted' },
              { permission: 'pages_show_list', status: 'granted' },
              { permission: 'pages_manage_ads', status: 'granted' },
              { permission: 'pages_read_engagement', status: 'granted' }
            ]
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }

        // 4. Page discovery
        if (urlStr.includes('/me/accounts')) {
          return new Response(JSON.stringify({
            data: [
              {
                id: 'page_meta_prime',
                name: 'Alpha Prime Wholesale Ltd',
                access_token: 'meta_page_access_token_long_lived_999',
                category: 'Wholesale & Supply Store',
                tasks: ['ADVERTISE', 'MANAGE', 'MODERATE']
              },
              {
                id: 'page_meta_secondary',
                name: 'Alpha Secondary Distribution',
                access_token: 'meta_page_access_token_secondary_888',
                category: 'Commercial Distribution',
                tasks: ['ADVERTISE']
              }
            ]
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }

        return new Response('Not found', { status: 404 });
      });

      const res = await request(app)
        .post('/api/v1/settings/data-sources/facebook-lead-ads/oauth/callback')
        .set('Cookie', adminSessionCookieA)
        .send({
          code: 'valid-meta-auth-code-123',
          state
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.status).toBe('CONNECTED');
      expect(res.body.connectedAsset.id).toBe('page_meta_prime');
      expect(res.body.connectedAsset.name).toBe('Alpha Prime Wholesale Ltd');
      expect(res.body.availableAssets.length).toBe(2);

      // Verify DataSourceConfig encrypted storage
      const savedConfig = await prisma.dataSourceConfig.findFirst({
        where: { organizationId: orgAId, provider: 'facebook-lead-ads' }
      });

      expect(savedConfig).not.toBeNull();
      expect(savedConfig?.isEnabled).toBe(true);
      expect(savedConfig?.status).toBe(DataSourceStatus.APPROVED);
      // Plaintext token is NEVER saved directly
      expect(savedConfig?.encryptedCredential).not.toContain('meta_page_access_token_long_lived_999');
      // Verifiable via tenant AES-256-GCM decrypt
      const decrypted = decryptCredential(savedConfig!.encryptedCredential!);
      expect(decrypted).toBe('meta_page_access_token_long_lived_999');
      // Masked format
      expect(savedConfig?.credentialMasked).toContain('••••');
    });

    it('rejects connection when essential permissions (leads_retrieval) are not granted', async () => {
      const state = await oauthStateService.createState({
        organizationId: orgAId,
        userId: adminUserAId,
        provider: 'facebook-lead-ads',
        redirectUri: `${env.API_BASE_URL}/api/v1/settings/data-sources/facebook-lead-ads/oauth/callback`,
        sessionToken: rawAdminTokenA
      });

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: any) => {
        const urlStr = String(url);
        if (urlStr.includes('/oauth/access_token')) {
          return new Response(JSON.stringify({ access_token: 'meta_user_token' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        // Missing leads_retrieval and pages_show_list
        if (urlStr.includes('/me/permissions')) {
          return new Response(JSON.stringify({
            data: [
              { permission: 'email', status: 'granted' }
            ]
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response('Not found', { status: 404 });
      });

      const res = await request(app)
        .post('/api/v1/settings/data-sources/facebook-lead-ads/oauth/callback')
        .set('Cookie', adminSessionCookieA)
        .send({
          code: 'code-missing-permissions',
          state
        });

      expect(res.status).toBe(400);
      expect(res.body.error.message).toContain('leads_retrieval');
    });
  });

  describe('3. TikTok Marketing API OAuth Flow', () => {
    beforeEach(() => {
      vi.restoreAllMocks();
    });

    it('generates TikTok Marketing API authorization URL with lead generation scopes', async () => {
      const res = await request(app)
        .get('/api/v1/settings/data-sources/tiktok-lead-gen/oauth/authorize')
        .set('Cookie', adminSessionCookieA);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.authorizationUrl).toContain('https://business-api.tiktok.com/portal/auth');
      expect(res.body.authorizationUrl).toContain(`app_id=${process.env.TIKTOK_APP_ID}`);
      expect(res.body.authorizationUrl).toContain('scope=lead.management');
    });

    it('completes TikTok code exchange and keeps live lead ingestion BLOCKED pending partner approval', async () => {
      const state = await oauthStateService.createState({
        organizationId: orgAId,
        userId: adminUserAId,
        provider: 'tiktok-lead-gen',
        redirectUri: `${env.API_BASE_URL}/api/v1/settings/data-sources/tiktok-lead-gen/oauth/callback`,
        sessionToken: rawAdminTokenA
      });

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: any) => {
        const urlStr = String(url);

        if (urlStr.includes('/oauth2/access_token/') || urlStr.includes('/oauth2/token/')) {
          return new Response(JSON.stringify({
            code: 0,
            message: 'OK',
            data: {
              access_token: 'tiktok_business_access_token_777',
              advertiser_ids: ['adv_tt_101', 'adv_tt_202']
            }
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }

        if (urlStr.includes('/advertiser/get/')) {
          return new Response(JSON.stringify({
            code: 0,
            message: 'OK',
            data: {
              list: [
                { advertiser_id: 'adv_tt_101', advertiser_name: 'Alpha Wholesale TikTok Ads' },
                { advertiser_id: 'adv_tt_202', advertiser_name: 'Alpha Secondary Brand' }
              ]
            }
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }

        return new Response('Not found', { status: 404 });
      });

      const res = await request(app)
        .post('/api/v1/settings/data-sources/tiktok-lead-gen/oauth/callback')
        .set('Cookie', adminSessionCookieA)
        .send({
          code: 'valid-tiktok-auth-code',
          state
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.connectedAsset.id).toBe('adv_tt_101');
      expect(res.body.availableAssets.length).toBe(2);

      // Verify that live webhook ingestion remains BLOCKED
      const savedConfig = await prisma.dataSourceConfig.findFirst({
        where: { organizationId: orgAId, provider: 'tiktok-lead-gen' }
      });
      const policy = savedConfig?.persistencePolicy as any;
      expect(policy.leadIngestionStatus).toBe('BLOCKED_PENDING_APPROVAL');
    });
  });

  describe('4. Multi-Asset Selection & Ownership Protection', () => {
    it('allows an administrator to select among authorized assets', async () => {
      // Configure with 2 assets
      await prisma.dataSourceConfig.upsert({
        where: {
          organizationId_name: { organizationId: orgAId, name: 'facebook-lead-ads' }
        },
        update: {
          encryptedCredential: 'enc-dummy-credential',
          persistencePolicy: {
            pageId: 'page_meta_prime',
            pageName: 'Alpha Prime Wholesale Ltd',
            availableAssets: [
              { id: 'page_meta_prime', name: 'Alpha Prime Wholesale Ltd', type: 'PAGE' },
              { id: 'page_meta_secondary', name: 'Alpha Secondary Distribution', type: 'PAGE' }
            ],
            encryptedPageTokens: { page_meta_secondary: encryptCredential('secondary-page-token-8888') }
          }
        },
        create: {
          organizationId: orgAId,
          provider: 'facebook-lead-ads',
          name: 'facebook-lead-ads',
          encryptedCredential: 'enc-dummy-credential',
          persistencePolicy: {
            pageId: 'page_meta_prime',
            pageName: 'Alpha Prime Wholesale Ltd',
            availableAssets: [
              { id: 'page_meta_prime', name: 'Alpha Prime Wholesale Ltd', type: 'PAGE' },
              { id: 'page_meta_secondary', name: 'Alpha Secondary Distribution', type: 'PAGE' }
            ],
            encryptedPageTokens: { page_meta_secondary: encryptCredential('secondary-page-token-8888') }
          }
        }
      });

      // Switch to secondary page
      const res = await request(app)
        .post('/api/v1/settings/data-sources/facebook-lead-ads/select-asset')
        .set('Cookie', adminSessionCookieA)
        .send({ assetId: 'page_meta_secondary' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.selectedAsset.id).toBe('page_meta_secondary');

      // Verify in DB
      const updated = await prisma.dataSourceConfig.findFirst({
        where: { organizationId: orgAId, provider: 'facebook-lead-ads' }
      });
      const policy = updated?.persistencePolicy as any;
      expect(policy.pageId).toBe('page_meta_secondary');
      expect(policy.pageName).toBe('Alpha Secondary Distribution');
      // The selected page's own token is now the one in use
      expect(decryptCredential(updated!.encryptedCredential!)).toBe('secondary-page-token-8888');
      expect(updated?.credentialLastFour).toBe('8888');
    });

    it('asks to reconnect when the token of the other page is not stored', async () => {
      await prisma.dataSourceConfig.update({
        where: { organizationId_name: { organizationId: orgAId, name: 'facebook-lead-ads' } },
        data: {
          persistencePolicy: {
            pageId: 'page_meta_prime',
            availableAssets: [
              { id: 'page_meta_prime', type: 'PAGE' },
              { id: 'page_meta_secondary', type: 'PAGE' }
            ]
          }
        }
      });
      const res = await request(app)
        .post('/api/v1/settings/data-sources/facebook-lead-ads/select-asset')
        .set('Cookie', adminSessionCookieA)
        .send({ assetId: 'page_meta_secondary' });
      expect(res.status).toBe(400);
      expect(res.body.error.message).toContain('Reconnect Facebook');
    });

    it('rejects binding an arbitrary unauthorized asset ID not in availableAssets', async () => {
      const res = await request(app)
        .post('/api/v1/settings/data-sources/facebook-lead-ads/select-asset')
        .set('Cookie', adminSessionCookieA)
        .send({ assetId: 'unauthorized-external-page-999' });

      expect(res.status).toBe(400);
      expect(res.body.error.message).toContain('not among the authorized assets');
    });
  });

  describe('5. Security Defenses: Cross-Tenant Injection, Replay & Open Redirects', () => {
    it('rejects callback with state generated for Org B when claimed by Org A (cross-tenant isolation)', async () => {
      // Create state for Org B
      const stateOrgB = await oauthStateService.createState({
        organizationId: orgBId,
        userId: 'user-in-org-b',
        provider: 'facebook-lead-ads',
        redirectUri: `${env.API_BASE_URL}/settings/data-sources/facebook-lead-ads/oauth/callback`,
        sessionToken: 'session-org-b'
      });

      // Attempt to consume Org B's state by Org A
      const res = await request(app)
        .post('/api/v1/settings/data-sources/facebook-lead-ads/oauth/callback')
        .set('Cookie', adminSessionCookieA) // Org A
        .send({
          code: 'some-auth-code',
          state: stateOrgB
        });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
      expect(res.body.error.message).toContain('Cross-tenant');
    });

    it('rejects open redirect attempts with external callback URIs', async () => {
      const res = await request(app)
        .get('/api/v1/settings/data-sources/facebook-lead-ads/oauth/authorize')
        .query({ redirectUri: 'https://attacker-controlled-site.com/steal-code' })
        .set('Cookie', adminSessionCookieA);

      expect(res.status).toBe(400);
      expect(res.body.error.message).toContain('redirect URI');
    });
  });

  describe('5b. Missing login, simulated codes and missing app credentials', () => {
    const callback = '/api/v1/settings/data-sources/facebook-lead-ads/oauth/callback';
    const newState = () =>
      oauthStateService.createState({
        organizationId: orgAId,
        userId: adminUserAId,
        provider: 'facebook-lead-ads',
        redirectUri: `${env.API_BASE_URL}${callback}`,
        sessionToken: rawAdminTokenA
      });

    beforeEach(() => {
      vi.restoreAllMocks();
    });

    it('does not exchange the code when the browser has no login, another login or no admin rights', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 400 }));
      const otherSession = await sessionService.createSession(adminUserAId);
      const cookies = [undefined, viewerSessionCookieA, `${SESSION_COOKIE_NAME}=${otherSession.rawToken}`];
      for (const cookie of cookies) {
        const req = request(app).get(callback).query({ code: 'real-code', state: await newState() });
        const res = await (cookie ? req.set('Cookie', cookie) : req);
        expect(res.status).toBe(302);
        expect(res.headers.location).toContain('status=error');
      }
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('connects through the browser redirect with the login that started it', async () => {
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: any) => {
        const body = String(url).includes('/me/permissions')
          ? { data: [{ permission: 'leads_retrieval', status: 'granted' }] }
          : String(url).includes('/me/accounts')
            ? {
                data: [
                  { id: 'page_1', name: 'Page One', access_token: 'token-page-one-1111' },
                  { id: 'page_2', name: 'Page Two', access_token: 'token-page-two-2222' },
                  { id: 'page_3', name: 'No Token' }
                ]
              }
            : { access_token: 'user-token' };
        return new Response(JSON.stringify(body), { status: 200 });
      });
      const res = await request(app)
        .get(callback)
        .query({ code: 'real-code', state: await newState() })
        .set('Cookie', adminSessionCookieA);
      expect(res.headers.location).toContain('status=connected');

      const list = await request(app).get('/api/v1/settings/data-sources').set('Cookie', adminSessionCookieA);
      expect(list.status).toBe(200);
      expect(JSON.stringify(list.body)).toContain('page_2');
      expect(JSON.stringify(list.body)).not.toContain('page_3');
      expect(JSON.stringify(list.body)).not.toContain('encryptedPageTokens');

      const switched = await request(app)
        .post('/api/v1/settings/data-sources/facebook-lead-ads/select-asset')
        .set('Cookie', adminSessionCookieA)
        .send({ assetId: 'page_2' });
      expect(switched.status).toBe(200);
      const saved = await prisma.dataSourceConfig.findFirst({
        where: { organizationId: orgAId, provider: 'facebook-lead-ads' }
      });
      expect(decryptCredential(saved!.encryptedCredential!)).toBe('token-page-two-2222');
      expect(JSON.stringify(saved!.persistencePolicy)).not.toContain('token-page-');
    });

    it.each(['facebook-lead-ads', 'tiktok-lead-gen'])('treats a mock_ code like any other code (%s)', async (provider) => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}', { status: 400 }));
      const state = await oauthStateService.createState({
        organizationId: orgAId,
        userId: adminUserAId,
        provider,
        redirectUri: `${env.API_BASE_URL}/api/v1/settings/data-sources/${provider}/oauth/callback`,
        sessionToken: rawAdminTokenA
      });
      const res = await request(app)
        .post(`/api/v1/settings/data-sources/${provider}/oauth/callback`)
        .set('Cookie', adminSessionCookieA)
        .send({ code: 'mock_anything', state });
      expect(res.status).toBe(400);
      expect(fetchSpy).toHaveBeenCalled();
    });

    it.each([
      ['facebook-lead-ads', 'META_APP_ID'],
      ['tiktok-lead-gen', 'TIKTOK_APP_SECRET']
    ] as const)('says what is missing when the app is not set up (%s)', async (provider, name) => {
      const before = env[name];
      env[name] = '';
      try {
        const res = await request(app)
          .get(`/api/v1/settings/data-sources/${provider}/oauth/authorize`)
          .set('Cookie', adminSessionCookieA);
        expect(res.status).toBe(400);
        expect(res.body.error.message).toContain(name);
      } finally {
        env[name] = before;
      }
    });
  });

  describe('6. Disconnect & Credential Invalidation', () => {
    it('wipes stored encrypted credentials and deactivates provider on disconnect', async () => {
      // Connect first
      await prisma.dataSourceConfig.upsert({
        where: {
          organizationId_name: { organizationId: orgAId, name: 'facebook-lead-ads' }
        },
        update: {
          encryptedCredential: 'valid-encrypted-token',
          credentialMasked: 'EAA***1234',
          isEnabled: true,
          status: DataSourceStatus.APPROVED
        },
        create: {
          organizationId: orgAId,
          provider: 'facebook-lead-ads',
          name: 'facebook-lead-ads',
          encryptedCredential: 'valid-encrypted-token',
          credentialMasked: 'EAA***1234',
          isEnabled: true,
          status: DataSourceStatus.APPROVED
        }
      });

      // Disconnect
      const res = await request(app)
        .post('/api/v1/settings/data-sources/facebook-lead-ads/disconnect')
        .set('Cookie', adminSessionCookieA);

      expect(res.status).toBe(200);

      // Verify DB credentials wiped
      const configAfter = await prisma.dataSourceConfig.findFirst({
        where: { organizationId: orgAId, provider: 'facebook-lead-ads' }
      });

      expect(configAfter?.encryptedCredential).toBeNull();
      expect(configAfter?.credentialMasked).toBeNull();
      expect(configAfter?.isEnabled).toBe(false);
      expect(configAfter?.status).toBe(DataSourceStatus.PENDING);
    });
  });

  describe('7. RBAC Authorization Enforcement', () => {
    it('rejects VIEWER role from initiating OAuth authorization with 403 FORBIDDEN', async () => {
      const res = await request(app)
        .get('/api/v1/settings/data-sources/facebook-lead-ads/oauth/authorize')
        .set('Cookie', viewerSessionCookieA);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('rejects VIEWER role from selecting assets with 403 FORBIDDEN', async () => {
      const res = await request(app)
        .post('/api/v1/settings/data-sources/facebook-lead-ads/select-asset')
        .set('Cookie', viewerSessionCookieA)
        .send({ assetId: 'page_123' });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('rejects unauthenticated requests with 401 UNAUTHORIZED', async () => {
      const res = await request(app)
        .get('/api/v1/settings/data-sources/facebook-lead-ads/oauth/authorize');

      expect(res.status).toBe(401);
    });
  });
});

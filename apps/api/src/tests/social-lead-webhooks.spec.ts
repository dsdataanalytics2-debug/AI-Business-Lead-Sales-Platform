import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import crypto from 'node:crypto';
import { createApp } from '../app.js';
import { env } from '../config/env.js';
import { verifyTikTokSignature } from '../routes/social-lead-webhook.routes.js';
import { verifyMetaSignatureHeader } from '../middleware/meta-webhook-auth.js';
import { prisma } from '@leadmate/db';

describe('Phase E: Social Lead Webhooks & Integration Tests', () => {
  const metaVerifyToken = 'test-meta-lead-verify-token-123';
  const metaAppSecret = 'test-meta-lead-app-secret-456';
  const tikTokAppSecret = 'test-tiktok-secret-789';

  const origMetaVerify = env.META_WHATSAPP_VERIFY_TOKEN;
  const origMetaSecret = env.META_WHATSAPP_APP_SECRET;

  beforeAll(() => {
    (env as any).META_WHATSAPP_VERIFY_TOKEN = metaVerifyToken;
    (env as any).META_WHATSAPP_APP_SECRET = metaAppSecret;
  });

  afterAll(() => {
    (env as any).META_WHATSAPP_VERIFY_TOKEN = origMetaVerify;
    (env as any).META_WHATSAPP_APP_SECRET = origMetaSecret;
  });

  const app = createApp();

  describe('1. Meta Lead Ads Webhook (GET & POST /api/v1/webhooks/meta/leads)', () => {
    it('handshake: returns challenge string with HTTP 200 when token and mode match', async () => {
      const challenge = 'challenge_meta_12345';
      const res = await request(app)
        .get('/api/v1/webhooks/meta/leads')
        .query({
          'hub.mode': 'subscribe',
          'hub.verify_token': metaVerifyToken,
          'hub.challenge': challenge
        });

      expect(res.status).toBe(200);
      expect(res.text).toBe(challenge);
    });

    it('handshake: rejects with 403 when verify_token does not match', async () => {
      const res = await request(app)
        .get('/api/v1/webhooks/meta/leads')
        .query({
          'hub.mode': 'subscribe',
          'hub.verify_token': 'wrong-token',
          'hub.challenge': '12345'
        });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('ingestion: rejects requests without X-Hub-Signature-256 header with HTTP 401', async () => {
      const res = await request(app)
        .post('/api/v1/webhooks/meta/leads')
        .set('Content-Type', 'application/json')
        .send(JSON.stringify({ object: 'page', entry: [] }));

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    it('ingestion: rejects tampered payloads with invalid HMAC signature with HTTP 401', async () => {
      const payload = JSON.stringify({ object: 'page', entry: [] });
      const res = await request(app)
        .post('/api/v1/webhooks/meta/leads')
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', 'sha256=0000000000000000000000000000000000000000000000000000000000000000')
        .send(payload);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    it('ingestion: accepts valid signature and acknowledges non-leadgen events gracefully', async () => {
      const payload = JSON.stringify({ object: 'page', entry: [{ id: 'page_123', changes: [] }] });
      const hmac = crypto.createHmac('sha256', metaAppSecret);
      hmac.update(Buffer.from(payload, 'utf8'));
      const validSig = `sha256=${hmac.digest('hex')}`;

      const res = await request(app)
        .post('/api/v1/webhooks/meta/leads')
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', validSig)
        .send(payload);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.processed).toBe(0);
    });
  });

  describe('2. TikTok Lead Generation Webhook (GET & POST /api/v1/webhooks/tiktok/leads)', () => {
    it('handshake: returns challenge when provided in query', async () => {
      const res = await request(app)
        .get('/api/v1/webhooks/tiktok/leads')
        .query({ challenge: 'tiktok_challenge_999' });

      expect(res.status).toBe(200);
      expect(res.text).toBe('tiktok_challenge_999');
    });

    it('ingestion: rejects request missing signature with HTTP 401', async () => {
      const res = await request(app)
        .post('/api/v1/webhooks/tiktok/leads')
        .set('Content-Type', 'application/json')
        .send(JSON.stringify({ lead_id: '123' }));

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    it('ingestion: rejects request with tampered TikTok signature with HTTP 401', async () => {
      const payload = JSON.stringify({ lead_id: '123' });
      const res = await request(app)
        .post('/api/v1/webhooks/tiktok/leads')
        .set('Content-Type', 'application/json')
        .set('x-tiktok-signature', 'deadbeefcafebabe')
        .send(payload);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });
  });

  describe('3. Signature Verification Helpers (Constant-Time & Tamper Safety)', () => {
    it('verifyTikTokSignature accurately verifies HMAC-SHA256 and detects tampering', () => {
      const secret = 'test-secret-key-xyz';
      const body = Buffer.from(JSON.stringify({ lead_id: 'tt_lead_1', timestamp: 1714000000 }));

      const hmac = crypto.createHmac('sha256', secret);
      hmac.update(body);
      const validHex = hmac.digest('hex');

      // Valid signature
      expect(verifyTikTokSignature(validHex, body, secret)).toBe(true);
      expect(verifyTikTokSignature(`sha256=${validHex}`, body, secret)).toBe(true);

      // Tampered payload
      const tamperedBody = Buffer.from(JSON.stringify({ lead_id: 'tt_lead_1', timestamp: 1714000001 }));
      expect(verifyTikTokSignature(validHex, tamperedBody, secret)).toBe(false);

      // Tampered signature
      expect(verifyTikTokSignature(validHex.replace('a', 'b'), body, secret)).toBe(false);

      // Edge cases
      expect(verifyTikTokSignature('', body, secret)).toBe(false);
      expect(verifyTikTokSignature(validHex, undefined, secret)).toBe(false);
      expect(verifyTikTokSignature(validHex, body, '')).toBe(false);
    });

    it('verifyMetaSignatureHeader detects invalid formats and wrong secrets', () => {
      const secret = 'meta-secret-1';
      const body = Buffer.from('hello-meta-leads');

      const hmac = crypto.createHmac('sha256', secret);
      hmac.update(body);
      const validHeader = `sha256=${hmac.digest('hex')}`;

      expect(verifyMetaSignatureHeader(validHeader, body, secret)).toBe(true);
      expect(verifyMetaSignatureHeader(validHeader, body, 'wrong-secret')).toBe(false);
      expect(verifyMetaSignatureHeader('invalid-header', body, secret)).toBe(false);
    });
  });

  describe('4. Tenant Isolation & Forged Asset Rejection', () => {
    it('isolates Org A Page A leads from Org B Page B leads and drops forged page IDs', async () => {
      const orgAId = `test-org-a-${Date.now()}`;
      const orgBId = `test-org-b-${Date.now()}`;
      const pageAId = 'meta_page_a_101';
      const pageBId = 'meta_page_b_202';

      // Create test organizations and users
      await prisma.organization.createMany({
        data: [
          { id: orgAId, name: 'Org A Wholesale' },
          { id: orgBId, name: 'Org B Retail' }
        ]
      });

      const userA = await prisma.user.create({
        data: {
          email: `user-a-${Date.now()}@test.com`,
          passwordHash: 'hash',
          name: 'User A',
          role: 'ADMIN',
          organization: { connect: { id: orgAId } }
        }
      });
      const userB = await prisma.user.create({
        data: {
          email: `user-b-${Date.now()}@test.com`,
          passwordHash: 'hash',
          name: 'User B',
          role: 'ADMIN',
          organization: { connect: { id: orgBId } }
        }
      });

      // Create active sales missions
      const missionA = await prisma.salesMission.create({
        data: {
          organization: { connect: { id: orgAId } },
          user: { connect: { id: userA.id } },
          name: 'Mission A',
          targetMarket: 'Dhaka',
          status: 'READY'
        }
      });
      const missionB = await prisma.salesMission.create({
        data: {
          organization: { connect: { id: orgBId } },
          user: { connect: { id: userB.id } },
          name: 'Mission B',
          targetMarket: 'Chittagong',
          status: 'READY'
        }
      });

      // Configure Meta DataSources for Org A and Org B
      await prisma.dataSourceConfig.createMany({
        data: [
          {
            organizationId: orgAId,
            provider: 'facebook-lead-ads',
            name: 'Org A FB',
            isEnabled: true,
            persistencePolicy: { pageId: pageAId }
          },
          {
            organizationId: orgBId,
            provider: 'facebook-lead-ads',
            name: 'Org B FB',
            isEnabled: true,
            persistencePolicy: { pageId: pageBId }
          }
        ]
      });

      // Send webhook for Org A's Page A
      const payloadA = JSON.stringify({
        object: 'page',
        entry: [
          {
            id: pageAId,
            time: 1714000000,
            changes: [
              {
                field: 'leadgen',
                value: {
                  leadgen_id: 'lead_for_org_a_001',
                  page_id: pageAId,
                  form_id: 'form_a'
                }
              }
            ]
          }
        ]
      });

      const hmacA = crypto.createHmac('sha256', metaAppSecret);
      hmacA.update(Buffer.from(payloadA, 'utf8'));

      const resA = await request(app)
        .post('/api/v1/webhooks/meta/leads')
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', `sha256=${hmacA.digest('hex')}`)
        .send(payloadA);

      expect(resA.status).toBe(200);
      expect(resA.body.processed).toBe(1);

      // Verify lead entered ONLY Org A's mission
      const buyersA = await prisma.salesMissionBuyer.findMany({
        where: { salesMissionId: missionA.id }
      });
      const buyersB = await prisma.salesMissionBuyer.findMany({
        where: { salesMissionId: missionB.id }
      });

      expect(buyersA.length).toBe(1);
      expect(buyersA[0].externalBusinessId).toBe('lead_for_org_a_001');
      expect(buyersB.length).toBe(0);

      // Send webhook for a forged page ID not bound to any tenant
      const forgedPayload = JSON.stringify({
        object: 'page',
        entry: [
          {
            id: 'forged_page_999',
            time: 1714000000,
            changes: [
              {
                field: 'leadgen',
                value: {
                  leadgen_id: 'forged_lead_999',
                  page_id: 'forged_page_999',
                  form_id: 'form_forged'
                }
              }
            ]
          }
        ]
      });

      const hmacForged = crypto.createHmac('sha256', metaAppSecret);
      hmacForged.update(Buffer.from(forgedPayload, 'utf8'));

      const resForged = await request(app)
        .post('/api/v1/webhooks/meta/leads')
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', `sha256=${hmacForged.digest('hex')}`)
        .send(forgedPayload);

      expect(resForged.status).toBe(200);
      expect(resForged.body.processed).toBe(0);

      // Verify no new buyers were created anywhere
      const buyersAAfter = await prisma.salesMissionBuyer.count({ where: { salesMissionId: missionA.id } });
      const buyersBAfter = await prisma.salesMissionBuyer.count({ where: { salesMissionId: missionB.id } });
      expect(buyersAAfter).toBe(1);
      expect(buyersBAfter).toBe(0);

      // Clean up
      await prisma.salesMissionBuyer.deleteMany({ where: { salesMissionId: { in: [missionA.id, missionB.id] } } });
      await prisma.salesMission.deleteMany({ where: { id: { in: [missionA.id, missionB.id] } } });
      await prisma.user.deleteMany({ where: { id: { in: [userA.id, userB.id] } } });
      await prisma.dataSourceConfig.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.organization.deleteMany({ where: { id: { in: [orgAId, orgBId] } } });
    });
  });

  describe('5. Lead Idempotency & Concurrent Ingestion Protection', () => {
    it('sequential duplicate: ingesting identical lead does not create duplicate buyer or evidence', async () => {
      const orgId = `test-org-idem-${Date.now()}`;
      await prisma.organization.create({
        data: { id: orgId, name: 'Idempotency Org' }
      });
      const user = await prisma.user.create({
        data: {
          email: `user-idem-${Date.now()}@test.com`,
          passwordHash: 'hash',
          name: 'User Idem',
          role: 'ADMIN',
          organization: { connect: { id: orgId } }
        }
      });

      const mission = await prisma.salesMission.create({
        data: {
          organization: { connect: { id: orgId } },
          user: { connect: { id: user.id } },
          name: 'Mission Idempotency',
          targetMarket: 'Dhaka',
          status: 'READY'
        }
      });

      const { salesMissionService } = await import('../services/sales-mission.service.js');

      const leadInput = {
        provider: 'facebook-lead-ads',
        externalLeadId: 'fb_lead_idem_100',
        businessName: 'Unique Electronics Ltd',
        phone: '+8801712345678',
        notes: 'Inquiry for wholesale bulk purchase 50 units'
      };

      const ctx = { organizationId: orgId, userId: user.id };

      // First ingestion
      const firstResult = await salesMissionService.ingestInboundLead(mission.id, leadInput, ctx);
      expect(firstResult.action).toBe('CREATED');

      const missionAfterFirst = await prisma.salesMission.findUnique({ where: { id: mission.id } });
      expect(missionAfterFirst?.resultCount).toBe(1);

      // Second ingestion (exact duplicate replay)
      const secondResult = await salesMissionService.ingestInboundLead(mission.id, leadInput, ctx);
      expect(secondResult.action).toBe('DUPLICATE');

      // Result count should NOT increment
      const missionAfterSecond = await prisma.salesMission.findUnique({ where: { id: mission.id } });
      expect(missionAfterSecond?.resultCount).toBe(1);

      // Total buyers in database should still be exactly 1
      const allBuyers = await prisma.salesMissionBuyer.findMany({ where: { salesMissionId: mission.id } });
      expect(allBuyers.length).toBe(1);

      // Evidences should NOT be duplicated
      const evidences = allBuyers[0].sourceEvidences as any[];
      expect(evidences.length).toBe(1);

      // Clean up
      await prisma.salesMissionBuyer.deleteMany({ where: { salesMissionId: mission.id } });
      await prisma.salesMission.deleteMany({ where: { id: mission.id } });
      await prisma.user.deleteMany({ where: { id: user.id } });
      await prisma.organization.deleteMany({ where: { id: orgId } });
    });

    it('concurrent duplicate: parallel ingestion of identical lead handles race condition safely', async () => {
      const orgId = `test-org-conc-${Date.now()}`;
      await prisma.organization.create({
        data: { id: orgId, name: 'Concurrent Org' }
      });
      const user = await prisma.user.create({
        data: {
          email: `user-conc-${Date.now()}@test.com`,
          passwordHash: 'hash',
          name: 'User Conc',
          role: 'ADMIN',
          organization: { connect: { id: orgId } }
        }
      });

      const mission = await prisma.salesMission.create({
        data: {
          organization: { connect: { id: orgId } },
          user: { connect: { id: user.id } },
          name: 'Mission Concurrent',
          targetMarket: 'Dhaka',
          status: 'READY'
        }
      });

      const { salesMissionService } = await import('../services/sales-mission.service.js');

      const leadInput = {
        provider: 'facebook-lead-ads',
        externalLeadId: 'fb_lead_conc_200',
        businessName: 'Concurrent Fabrics',
        phone: '+8801812345678',
        notes: 'Bulk order quote'
      };

      const ctx = { organizationId: orgId, userId: user.id };

      // Trigger parallel concurrent ingestions
      const [res1, res2] = await Promise.all([
        salesMissionService.ingestInboundLead(mission.id, leadInput, ctx),
        salesMissionService.ingestInboundLead(mission.id, leadInput, ctx)
      ]);

      const actions = [res1.action, res2.action];
      expect(actions).toContain('CREATED');
      expect(actions).toContain('DUPLICATE');

      // Total buyers in database must be exactly 1
      const totalBuyers = await prisma.salesMissionBuyer.count({ where: { salesMissionId: mission.id } });
      expect(totalBuyers).toBe(1);

      // Clean up
      await prisma.salesMissionBuyer.deleteMany({ where: { salesMissionId: mission.id } });
      await prisma.salesMission.deleteMany({ where: { id: mission.id } });
      await prisma.user.deleteMany({ where: { id: user.id } });
      await prisma.organization.deleteMany({ where: { id: orgId } });
    });

    it('rejects inbound leads with missing or empty externalLeadId with BadRequestError', async () => {
      const orgId = `test-org-invalid-${Date.now()}`;
      await prisma.organization.create({
        data: { id: orgId, name: 'Invalid Lead Org' }
      });
      const user = await prisma.user.create({
        data: {
          email: `user-inv-${Date.now()}@test.com`,
          passwordHash: 'hash',
          name: 'User Inv',
          role: 'ADMIN',
          organization: { connect: { id: orgId } }
        }
      });
      const mission = await prisma.salesMission.create({
        data: {
          organization: { connect: { id: orgId } },
          user: { connect: { id: user.id } },
          name: 'Mission Invalid',
          targetMarket: 'Dhaka',
          status: 'READY'
        }
      });

      const { salesMissionService } = await import('../services/sales-mission.service.js');
      const ctx = { organizationId: orgId, userId: user.id };

      await expect(
        salesMissionService.ingestInboundLead(
          mission.id,
          {
            provider: 'facebook-lead-ads',
            externalLeadId: '   ',
            businessName: 'No ID Store'
          },
          ctx
        )
      ).rejects.toThrow(/requires a valid externalLeadId/i);

      await prisma.salesMission.deleteMany({ where: { id: mission.id } });
      await prisma.user.deleteMany({ where: { id: user.id } });
      await prisma.organization.deleteMany({ where: { id: orgId } });
    });
  });

  describe('6. TikTok Replay Protection & Timestamp Verification', () => {
    it('rejects TikTok signature if timestamp is expired (>300s old)', () => {
      const secret = 'test-secret';
      const body = Buffer.from(JSON.stringify({ lead_id: 'tt_old' }));
      const expiredTimestamp = Math.floor(Date.now() / 1000) - 400; // 400s ago

      const hmac = crypto.createHmac('sha256', secret);
      hmac.update(Buffer.from(`${expiredTimestamp}.`, 'utf8'));
      hmac.update(body);
      const sig = hmac.digest('hex');

      const validSigHeader = `t=${expiredTimestamp},s=${sig}`;
      expect(verifyTikTokSignature(validSigHeader, body, secret)).toBe(false);
    });

    it('accepts TikTok signature when timestamp is fresh (<300s)', () => {
      const secret = 'test-secret';
      const body = Buffer.from(JSON.stringify({ lead_id: 'tt_fresh' }));
      const freshTimestamp = Math.floor(Date.now() / 1000) - 30; // 30s ago

      const hmac = crypto.createHmac('sha256', secret);
      hmac.update(Buffer.from(`${freshTimestamp}.`, 'utf8'));
      hmac.update(body);
      const sig = hmac.digest('hex');

      const validSigHeader = `t=${freshTimestamp},s=${sig}`;
      expect(verifyTikTokSignature(validSigHeader, body, secret)).toBe(true);
    });
  });

  describe('7. Manual Sync Leads Tenant Authorization', () => {
    it('rejects manual sync request if target mission belongs to another organization', async () => {
      const orgA = `test-sync-org-a-${Date.now()}`;
      const orgB = `test-sync-org-b-${Date.now()}`;

      await prisma.organization.createMany({
        data: [
          { id: orgA, name: 'Org A' },
          { id: orgB, name: 'Org B' }
        ]
      });

      const userB = await prisma.user.create({
        data: {
          email: `user-sync-b-${Date.now()}@test.com`,
          passwordHash: 'hash',
          name: 'User Sync B',
          role: 'ADMIN',
          organization: { connect: { id: orgB } }
        }
      });

      const missionB = await prisma.salesMission.create({
        data: {
          organization: { connect: { id: orgB } },
          user: { connect: { id: userB.id } },
          name: 'Mission B',
          targetMarket: 'Dhaka',
          status: 'READY'
        }
      });

      const { datasourceSettingsService } = await import('../services/datasource-settings.service.js');

      // Attempt sync for Org A passing Org B's mission ID
      await expect(
        datasourceSettingsService.syncInboundLeads(orgA, 'user-a', 'facebook-lead-ads', missionB.id)
      ).rejects.toThrow(/not found for this organization/i);

      // Clean up
      await prisma.salesMission.deleteMany({ where: { id: missionB.id } });
      await prisma.user.deleteMany({ where: { id: userB.id } });
      await prisma.organization.deleteMany({ where: { id: { in: [orgA, orgB] } } });
    });
  });
});

/**
 * Phase 1 hardening (pre-deploy) — behavioural tests.
 *
 * 1. Sales executives only reach leads assigned to them (list + /leads/:id/*).
 * 2. Login rate limiter counts failures only; success clears the account counter.
 * 3. TRUST_PROXY makes the limiter key on the real client IP behind nginx.
 * 4. Meta Lead Ads webhook fails closed when no secret / verify token is configured.
 * 5. Production refuses a missing or placeholder credential encryption key.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import prisma, { Role } from '@leadmate/db';
import { ensureTestDatabase } from '@leadmate/db/test-guard';
import { ErrorCodes } from '@leadmate/shared';
import { createApp } from '../app.js';
import { env, envSchema, isValidCredentialKey, parseTrustProxy } from '../config/env.js';
import { hashPassword, hashSessionToken } from '../lib/crypto.js';
import { resetLoginRateLimiter } from '../middleware/rate-limiter.js';
import { SESSION_COOKIE_NAME } from '../services/session.service.js';
import { deleteUserDependentRows } from './helpers/user-dependent-cleanup.js';

const ORG_ID = '7a1e0000-0000-4000-8000-0000000000a1';
const PASSWORD = 'Phase1Hardening!Pass';

describe('Phase 1 hardening', () => {
  const app = createApp();

  let managerCookie: string;
  let execACookie: string;
  let viewerCookie: string;
  let execAId: string;
  let execBId: string;
  let leadOwnId: string;
  let leadPeerId: string;
  let leadUnassignedId: string;
  const loginEmail = 'phase1-login@leadmate.test';

  async function sessionCookie(userId: string, rawToken: string): Promise<string> {
    await prisma.session.create({
      data: {
        userId,
        tokenHash: hashSessionToken(rawToken),
        expiresAt: new Date(Date.now() + 60 * 60 * 1000)
      }
    });
    return `${SESSION_COOKIE_NAME}=${rawToken}`;
  }

  async function makeUser(email: string, role: Role, name: string) {
    return prisma.user.create({
      data: {
        email,
        name,
        role,
        organizationId: ORG_ID,
        isActive: true,
        passwordHash: await hashPassword(PASSWORD)
      }
    });
  }

  async function makeLead(name: string, assignedUserId: string | null) {
    const lead = await prisma.lead.create({
      data: {
        organizationId: ORG_ID,
        name,
        normalizedName: name.toLowerCase(),
        category: 'Retail',
        primarySource: 'MANUAL',
        assignedUserId
      }
    });
    return lead.id;
  }

  beforeAll(async () => {
    await ensureTestDatabase(prisma);
    await cleanup();
    await prisma.organization.create({ data: { id: ORG_ID, name: 'Phase 1 Hardening Org', timezone: 'Asia/Dhaka' } });

    const manager = await makeUser('phase1-manager@leadmate.test', Role.SALES_MANAGER, 'P1 Manager');
    const execA = await makeUser('phase1-exec-a@leadmate.test', Role.SALES_EXECUTIVE, 'P1 Exec A');
    const execB = await makeUser('phase1-exec-b@leadmate.test', Role.SALES_EXECUTIVE, 'P1 Exec B');
    const viewer = await makeUser(loginEmail, Role.VIEWER, 'P1 Login User');
    execAId = execA.id;
    execBId = execB.id;

    managerCookie = await sessionCookie(manager.id, 'phase1-session-manager');
    execACookie = await sessionCookie(execA.id, 'phase1-session-exec-a');
    viewerCookie = await sessionCookie(viewer.id, 'phase1-session-viewer');

    leadOwnId = await makeLead('P1 Own Lead', execAId);
    leadPeerId = await makeLead('P1 Peer Lead', execBId);
    leadUnassignedId = await makeLead('P1 Unassigned Lead', null);
  });

  async function cleanup() {
    await deleteUserDependentRows(prisma, ORG_ID);
    await prisma.organization.deleteMany({ where: { id: ORG_ID } });
  }

  afterAll(async () => {
    await cleanup();
    await prisma.$disconnect();
  });

  describe('1. Sales executive lead scope', () => {
    it('lists only leads assigned to the sales executive', async () => {
      const res = await request(app).get('/api/v1/leads?limit=100').set('Cookie', execACookie);
      expect(res.status).toBe(200);
      const ids = (res.body.data as Array<{ id: string }>).map((l) => l.id);
      expect(ids).toContain(leadOwnId);
      expect(ids).not.toContain(leadPeerId);
      expect(ids).not.toContain(leadUnassignedId);
    });

    it('keeps tenant-wide listing for managers', async () => {
      const res = await request(app).get('/api/v1/leads?limit=100').set('Cookie', managerCookie);
      expect(res.status).toBe(200);
      const ids = (res.body.data as Array<{ id: string }>).map((l) => l.id);
      expect(ids).toEqual(expect.arrayContaining([leadOwnId, leadPeerId, leadUnassignedId]));
    });

    it('allows the assigned lead detail', async () => {
      const res = await request(app).get(`/api/v1/leads/${leadOwnId}`).set('Cookie', execACookie);
      expect(res.status).toBe(200);
      expect(res.body.data.id).toBe(leadOwnId);
    });

    it.each([
      ['a peer', () => leadPeerId],
      ['nobody', () => leadUnassignedId]
    ])('denies lead detail assigned to %s (403)', async (_label, leadId) => {
      const res = await request(app).get(`/api/v1/leads/${leadId()}`).set('Cookie', execACookie);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe(ErrorCodes.FORBIDDEN);
    });

    it('denies writes and sub-resources on a peer lead without changing it', async () => {
      const stage = await request(app)
        .patch(`/api/v1/leads/${leadPeerId}/crm-stage`)
        .set('Cookie', execACookie)
        .send({ stage: 'CONTACTED' });
      expect(stage.status).toBe(403);

      const notes = await request(app).get(`/api/v1/leads/${leadPeerId}/notes`).set('Cookie', execACookie);
      expect(notes.status).toBe(403);

      const contact = await request(app)
        .post(`/api/v1/leads/${leadPeerId}/contacts`)
        .set('Cookie', execACookie)
        .send({ type: 'EMAIL', value: 'peer@example.com' });
      expect(contact.status).toBe(403);

      const lead = await prisma.lead.findUniqueOrThrow({ where: { id: leadPeerId } });
      expect(lead.crmStage).toBe('NEW');
      expect(await prisma.leadContact.count({ where: { leadId: leadPeerId } })).toBe(0);
    });

    it('lets a manager open any tenant lead', async () => {
      const res = await request(app).get(`/api/v1/leads/${leadPeerId}`).set('Cookie', managerCookie);
      expect(res.status).toBe(200);
    });
  });

  describe('2. Login rate limiter', () => {
    beforeEach(() => resetLoginRateLimiter());

    const login = (target = app, password = PASSWORD, email = loginEmail, ip?: string) => {
      const req = request(target).post('/api/v1/auth/login');
      if (ip) req.set('X-Forwarded-For', ip);
      return req.send({ email, password });
    };

    it('does not count successful logins', async () => {
      for (let i = 0; i < 7; i++) {
        const res = await login();
        expect(res.status).toBe(200);
      }
    });

    it('clears the failure counter after a successful login', async () => {
      for (let i = 0; i < 4; i++) expect((await login(app, 'wrong-password')).status).toBe(401);
      expect((await login()).status).toBe(200);
      for (let i = 0; i < 4; i++) expect((await login(app, 'wrong-password')).status).toBe(401);
    });

    it('blocks the account after 5 failures but not a different account on the same IP', async () => {
      for (let i = 0; i < 5; i++) expect((await login(app, 'wrong-password')).status).toBe(401);
      const blocked = await login();
      expect(blocked.status).toBe(429);
      expect(blocked.headers['retry-after']).toBeDefined();

      const other = await login(app, 'wrong-password', 'someone-else@leadmate.test');
      expect(other.status).toBe(401);
    });

    it('keys on the forwarded client IP only when TRUST_PROXY is set', async () => {
      const original = env.TRUST_PROXY;
      (env as any).TRUST_PROXY = true;
      try {
        const proxied = createApp();
        for (let i = 0; i < 5; i++) {
          expect((await login(proxied, 'wrong-password', loginEmail, '203.0.113.10')).status).toBe(401);
        }
        expect((await login(proxied, 'wrong-password', loginEmail, '203.0.113.10')).status).toBe(429);
        // A different real client behind the same proxy is not locked out.
        expect((await login(proxied, PASSWORD, loginEmail, '203.0.113.11')).status).toBe(200);
      } finally {
        (env as any).TRUST_PROXY = original;
      }
    });
  });

  describe('3. Meta Lead Ads webhook without secrets', () => {
    const keys = ['META_LEAD_ADS_APP_SECRET', 'META_LEAD_ADS_VERIFY_TOKEN', 'META_WHATSAPP_APP_SECRET', 'META_WHATSAPP_VERIFY_TOKEN'] as const;
    const saved: Record<string, unknown> = {};

    beforeAll(() => {
      for (const key of keys) {
        saved[key] = (env as any)[key];
        (env as any)[key] = undefined;
      }
    });

    afterAll(() => {
      for (const key of keys) (env as any)[key] = saved[key];
    });

    it('rejects the verification handshake with 503 instead of accepting a default token', async () => {
      const res = await request(app)
        .get('/api/v1/webhooks/meta/leads')
        .query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'leadatlas_meta_verify_token', 'hub.challenge': 'abc' });
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('WEBHOOK_NOT_CONFIGURED');
    });

    it('rejects a payload signed with the old placeholder secret', async () => {
      const crypto = await import('node:crypto');
      const body = JSON.stringify({ object: 'page', entry: [] });
      const signature = 'sha256=' + crypto.createHmac('sha256', 'meta_app_secret_placeholder').update(body).digest('hex');
      const res = await request(app)
        .post('/api/v1/webhooks/meta/leads')
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', signature)
        .send(body);
      expect(res.status).toBe(503);
    });
  });

  describe('5. Paid AI routes', () => {
    it.each(['/api/v1/ai/buyer-targets', '/api/v1/ai/buyer-fit', '/api/v1/sales-missions/analyze-product'])(
      'forbids read-only viewers from %s (403)',
      async (path) => {
        const res = await request(app).post(path).set('Cookie', viewerCookie).send({});
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe(ErrorCodes.FORBIDDEN);
      }
    );
  });

  describe('4. Boot-time configuration checks', () => {
    const base = {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://u:p@localhost:5432/leadmate',
      SESSION_SECRET: 'a-production-session-secret',
      OUTREACH_WHATSAPP_PROVIDER: 'mock',
      OUTREACH_EMAIL_PROVIDER: 'mock'
    };
    const goodKey = Buffer.alloc(32, 7).toString('base64');

    it('rejects the placeholder encryption key in production', () => {
      const result = envSchema.safeParse(base);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues.map((i) => i.path.join('.'))).toContain('CREDENTIAL_ENCRYPTION_KEY');
      }
    });

    it('accepts a valid 32-byte base64 key, including via DATASOURCE_CREDENTIAL_ENCRYPTION_KEY', () => {
      expect(envSchema.safeParse({ ...base, CREDENTIAL_ENCRYPTION_KEY: goodKey }).success).toBe(true);
      expect(envSchema.safeParse({ ...base, DATASOURCE_CREDENTIAL_ENCRYPTION_KEY: goodKey }).success).toBe(true);
    });

    it('validates key shape', () => {
      expect(isValidCredentialKey(goodKey)).toBe(true);
      expect(isValidCredentialKey('change-me-32-byte-secret-hex-or-string')).toBe(false);
      expect(isValidCredentialKey(Buffer.alloc(16).toString('base64'))).toBe(false);
      expect(isValidCredentialKey(undefined)).toBe(false);
    });

    it('parses TRUST_PROXY values', () => {
      expect(parseTrustProxy(undefined)).toBeUndefined();
      expect(parseTrustProxy('')).toBeUndefined();
      expect(parseTrustProxy('1')).toBe(1);
      expect(parseTrustProxy('true')).toBe(true);
      expect(parseTrustProxy('false')).toBe(false);
      expect(parseTrustProxy('loopback')).toBe('loopback');
    });

    it('defaults API_HOST to all interfaces and accepts loopback', () => {
      const parsed = envSchema.parse({ ...base, CREDENTIAL_ENCRYPTION_KEY: goodKey });
      expect(parsed.API_HOST).toBe('0.0.0.0');
      expect(envSchema.parse({ ...base, CREDENTIAL_ENCRYPTION_KEY: goodKey, API_HOST: '127.0.0.1' }).API_HOST).toBe('127.0.0.1');
    });
  });
});

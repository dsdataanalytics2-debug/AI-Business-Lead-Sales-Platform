/**
 * Public email unsubscribe: GET shows a confirmation, POST (incl. RFC 8058
 * one-click) puts the address on the SuppressionList, which then blocks
 * further outreach to any lead with that email.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import prisma from '@leadmate/db';
import { ensureTestDatabase } from '@leadmate/db/test-guard';
import { createUnsubscribeToken } from '@leadmate/core';
import { createApp } from '../app.js';
import { env } from '../config/env.js';
import { suppressionService } from '../services/suppression.service.js';
import { resetAllRateLimiters } from '../middleware/rate-limiter.js';

const ORG_ID = '7a1e0000-0000-4000-8000-0000000000e5';
const SECRET = 'unsubscribe-test-secret-'.padEnd(40, 'x');

describe('Email unsubscribe endpoint', () => {
  const app = createApp();
  const original = env.UNSUBSCRIBE_TOKEN_SECRET;
  let leadId: string;

  beforeAll(async () => {
    await ensureTestDatabase(prisma);
    (env as { UNSUBSCRIBE_TOKEN_SECRET?: string }).UNSUBSCRIBE_TOKEN_SECRET = SECRET;
    resetAllRateLimiters();
    await cleanup();
    await prisma.organization.create({ data: { id: ORG_ID, name: 'Unsubscribe Org', timezone: 'Europe/Paris' } });
    const lead = await prisma.lead.create({
      data: {
        organizationId: ORG_ID,
        name: 'Boutique Claire',
        normalizedName: 'boutique claire',
        category: 'Retail',
        country: 'FR',
        primarySource: 'CSV_IMPORT',
        primaryEmail: 'claire@boutique.example'
      }
    });
    leadId = lead.id;
  });

  async function cleanup() {
    await prisma.auditLog.deleteMany({ where: { organizationId: ORG_ID } });
    await prisma.suppressionList.deleteMany({ where: { organizationId: ORG_ID } });
    await prisma.lead.deleteMany({ where: { organizationId: ORG_ID } });
    await prisma.organization.deleteMany({ where: { id: ORG_ID } });
  }

  afterAll(async () => {
    (env as { UNSUBSCRIBE_TOKEN_SECRET?: string }).UNSUBSCRIBE_TOKEN_SECRET = original;
    await cleanup();
    await prisma.$disconnect();
  });

  const token = () => createUnsubscribeToken({ o: ORG_ID, e: 'Claire@Boutique.example', d: 'delivery-1' }, SECRET);

  it('GET shows a confirmation with the masked address and changes nothing', async () => {
    const res = await request(app).get(`/api/v1/unsubscribe?t=${encodeURIComponent(token())}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.text).toContain('cl****@boutique.example');
    expect(res.text).not.toContain('claire@boutique.example');
    expect(await prisma.suppressionList.count({ where: { organizationId: ORG_ID } })).toBe(0);
  });

  it('rejects a forged or missing token', async () => {
    const forged = createUnsubscribeToken({ o: ORG_ID, e: 'claire@boutique.example' }, 'another-secret-'.padEnd(40, 'y'));
    const bad = await request(app).post(`/api/v1/unsubscribe?t=${encodeURIComponent(forged)}`);
    expect(bad.status).toBe(400);
    const missing = await request(app).post('/api/v1/unsubscribe');
    expect(missing.status).toBe(400);
    expect(await prisma.suppressionList.count({ where: { organizationId: ORG_ID } })).toBe(0);
  });

  it('one-click POST (no Origin header) suppresses the address and blocks outreach to the lead', async () => {
    const res = await request(app)
      .post(`/api/v1/unsubscribe?t=${encodeURIComponent(token())}`)
      .type('form')
      .send('List-Unsubscribe=One-Click');
    expect(res.status).toBe(200);

    const entries = await prisma.suppressionList.findMany({ where: { organizationId: ORG_ID } });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ type: 'EMAIL', normalizedValue: 'claire@boutique.example', reason: 'OPT_OUT', channelScope: 'EMAIL' });

    const audit = await prisma.auditLog.findFirst({ where: { organizationId: ORG_ID, action: 'suppression.unsubscribed' } });
    expect(JSON.stringify(audit?.after)).not.toContain('claire@boutique.example');

    expect(await suppressionService.findLeadSuppression(leadId, ORG_ID)).toMatchObject({ type: 'EMAIL', reason: 'OPT_OUT' });
  });

  it('is idempotent', async () => {
    const res = await request(app).post(`/api/v1/unsubscribe?t=${encodeURIComponent(token())}`);
    expect(res.status).toBe(200);
    expect(await prisma.suppressionList.count({ where: { organizationId: ORG_ID } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { organizationId: ORG_ID, action: 'suppression.unsubscribed' } })).toBe(1);
  });

  it('answers 503 when no signing secret is configured', async () => {
    (env as { UNSUBSCRIBE_TOKEN_SECRET?: string }).UNSUBSCRIBE_TOKEN_SECRET = undefined;
    try {
      const res = await request(app).get(`/api/v1/unsubscribe?t=${encodeURIComponent(token())}`);
      expect(res.status).toBe(503);
    } finally {
      (env as { UNSUBSCRIBE_TOKEN_SECRET?: string }).UNSUBSCRIBE_TOKEN_SECRET = SECRET;
    }
  });
});

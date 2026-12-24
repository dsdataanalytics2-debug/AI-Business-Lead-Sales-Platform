/**
 * Hard rule 2.1.2: SuppressionList is checked before draft generation, demo
 * generation and CRM moves into outreach stages (409 SUPPRESSED_CONTACT).
 * Sales-mission buyer checks also honour SuppressionList-only entries.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import prisma, { Role } from '@leadmate/db';
import { ensureTestDatabase } from '@leadmate/db/test-guard';
import { ErrorCodes } from '@leadmate/shared';
import { createApp } from '../app.js';
import { hashPassword, hashSessionToken } from '../lib/crypto.js';
import { SESSION_COOKIE_NAME } from '../services/session.service.js';
import { suppressionService } from '../services/suppression.service.js';
import { deleteUserDependentRows } from './helpers/user-dependent-cleanup.js';

const ORG_ID = '7a1e0000-0000-4000-8000-0000000000b2';

describe('Lead-level suppression gates', () => {
  const app = createApp();
  let cookie: string;
  let suppressedLeadId: string;
  let domainSuppressedLeadId: string;
  let expiredLeadId: string;
  let cleanLeadId: string;

  async function makeLead(name: string, extra: Record<string, unknown>) {
    const lead = await prisma.lead.create({
      data: {
        organizationId: ORG_ID,
        name,
        normalizedName: name.toLowerCase(),
        category: 'Retail',
        primarySource: 'MANUAL',
        ...extra
      }
    });
    return lead.id;
  }

  async function suppress(type: 'EMAIL' | 'PHONE' | 'DOMAIN', normalizedValue: string, expiresAt?: Date) {
    await prisma.suppressionList.create({
      data: { organizationId: ORG_ID, type, normalizedValue, reason: 'OPT_OUT', addedBy: 'test', expiresAt }
    });
  }

  beforeAll(async () => {
    await ensureTestDatabase(prisma);
    await deleteUserDependentRows(prisma, ORG_ID);
    await prisma.organization.deleteMany({ where: { id: ORG_ID } });
    await prisma.organization.create({ data: { id: ORG_ID, name: 'Suppression Gate Org', timezone: 'Asia/Dhaka' } });

    const admin = await prisma.user.create({
      data: {
        email: 'suppression-gates-admin@leadmate.test',
        name: 'Gate Admin',
        role: Role.ADMIN,
        organizationId: ORG_ID,
        isActive: true,
        passwordHash: await hashPassword('Gate-Admin-Password-1!')
      }
    });
    await prisma.session.create({
      data: { userId: admin.id, tokenHash: hashSessionToken('suppression-gates-session'), expiresAt: new Date(Date.now() + 3600_000) }
    });
    cookie = `${SESSION_COOKIE_NAME}=suppression-gates-session`;

    suppressedLeadId = await makeLead('Opted Out Shop', { primaryEmail: 'Owner@OptedOut.example' });
    await suppress('EMAIL', 'owner@optedout.example');

    domainSuppressedLeadId = await makeLead('Domain Blocked Shop', { website: 'https://www.blocked-domain.example/shop' });
    await suppress('DOMAIN', 'blocked-domain.example');

    expiredLeadId = await makeLead('Expired Suppression Shop', { primaryEmail: 'hello@expired.example' });
    await suppress('EMAIL', 'hello@expired.example', new Date(Date.now() - 60_000));

    cleanLeadId = await makeLead('Clean Shop', { primaryEmail: 'hello@clean.example' });
  });

  afterAll(async () => {
    await deleteUserDependentRows(prisma, ORG_ID);
    await prisma.organization.deleteMany({ where: { id: ORG_ID } });
    await prisma.$disconnect();
  });

  const draftBody = { type: 'EMAIL', language: 'ENGLISH', tone: 'PROFESSIONAL' };

  it('blocks draft generation for a suppressed email (409) and creates no draft', async () => {
    const res = await request(app)
      .post(`/api/v1/leads/${suppressedLeadId}/sales-assistant/drafts`)
      .set('Cookie', cookie)
      .send(draftBody);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe(ErrorCodes.SUPPRESSED_CONTACT);
    expect(JSON.stringify(res.body)).not.toContain('optedout.example');
    expect(await prisma.salesAssistantDraft.count({ where: { leadId: suppressedLeadId } })).toBe(0);
  });

  it('blocks draft generation for a suppressed website domain', async () => {
    const res = await request(app)
      .post(`/api/v1/leads/${domainSuppressedLeadId}/sales-assistant/drafts`)
      .set('Cookie', cookie)
      .send(draftBody);
    expect(res.status).toBe(409);
  });

  it('blocks demo generation (409) and creates no demo', async () => {
    const res = await request(app).post(`/api/v1/leads/${suppressedLeadId}/demo`).set('Cookie', cookie).send({});
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe(ErrorCodes.SUPPRESSED_CONTACT);
    expect(await prisma.demoWebsite.count({ where: { leadId: suppressedLeadId } })).toBe(0);
  });

  it('blocks moving into an outreach stage but still allows closing as LOST', async () => {
    const contacted = await request(app)
      .patch(`/api/v1/leads/${suppressedLeadId}/crm-stage`)
      .set('Cookie', cookie)
      .send({ stage: 'CONTACTED' });
    expect(contacted.status).toBe(409);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: suppressedLeadId } })).crmStage).toBe('NEW');

    const lost = await request(app)
      .patch(`/api/v1/leads/${suppressedLeadId}/crm-stage`)
      .set('Cookie', cookie)
      .send({ stage: 'LOST' });
    expect(lost.status).toBe(200);
  });

  it('ignores expired suppression entries', async () => {
    const res = await request(app)
      .patch(`/api/v1/leads/${expiredLeadId}/crm-stage`)
      .set('Cookie', cookie)
      .send({ stage: 'CONTACTED' });
    expect(res.status).toBe(200);
  });

  it('leaves clean leads alone', async () => {
    const res = await request(app)
      .post(`/api/v1/leads/${cleanLeadId}/sales-assistant/drafts`)
      .set('Cookie', cookie)
      .send(draftBody);
    expect(res.status).toBe(201);
  });

  it('sales-mission buyer checks also honour SuppressionList-only entries', async () => {
    const byEmail = await suppressionService.checkBuyerSuppression({ email: 'owner@optedout.example' }, ORG_ID);
    expect(byEmail.isSuppressed).toBe(true);
    expect(byEmail.matchedKey).toBe('EMAIL');

    const byDomain = await suppressionService.checkBuyerSuppression({ website: 'blocked-domain.example' }, ORG_ID);
    expect(byDomain.isSuppressed).toBe(true);

    const clean = await suppressionService.checkBuyerSuppression({ email: 'hello@clean.example' }, ORG_ID);
    expect(clean.isSuppressed).toBe(false);
  });
});

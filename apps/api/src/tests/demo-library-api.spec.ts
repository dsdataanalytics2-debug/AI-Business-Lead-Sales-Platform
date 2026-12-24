/**
 * Demo Library: /api/v1/demo-library list, create, edit/archive and per-lead matching.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import prisma, { Role } from '@leadmate/db';
import { ensureTestDatabase } from '@leadmate/db/test-guard';
import { createApp } from '../app.js';
import { hashPassword, hashSessionToken } from '../lib/crypto.js';
import { SESSION_COOKIE_NAME } from '../services/session.service.js';
import { deleteUserDependentRows } from './helpers/user-dependent-cleanup.js';

const ORG_ID = '7a1e0000-0000-4000-8000-0000000000f6';
const OTHER_ORG_ID = '7a1e0000-0000-4000-8000-0000000000f7';

describe('Demo Library API', () => {
  const app = createApp();
  let managerCookie: string;
  let execCookie: string;
  let viewerCookie: string;
  let otherCookie: string;
  let managerId: string;
  let execId: string;
  let productId: string;
  let otherProductId: string;
  let assignedLeadId: string;
  let unassignedLeadId: string;
  let suppressedLeadId: string;

  async function mkUser(orgId: string, email: string, role: Role, token: string) {
    const user = await prisma.user.create({
      data: { email, name: email, role, organizationId: orgId, isActive: true, passwordHash: await hashPassword('Demo-Library-Pass-1!') }
    });
    await prisma.session.create({
      data: { userId: user.id, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 3600_000) }
    });
    return { id: user.id, cookie: `${SESSION_COOKIE_NAME}=${token}` };
  }

  async function mkLead(name: string, category: string, country: string, assignedUserId: string | null, primaryEmail: string) {
    const lead = await prisma.lead.create({
      data: {
        organizationId: ORG_ID,
        name,
        normalizedName: name.toLowerCase(),
        category,
        city: '',
        country,
        primaryEmail,
        primarySource: 'MANUAL_ENTRY',
        assignedUserId
      }
    });
    return lead.id;
  }

  async function cleanup() {
    for (const org of [ORG_ID, OTHER_ORG_ID]) {
      await deleteUserDependentRows(prisma, org);
      await prisma.demoLibraryItem.deleteMany({ where: { organizationId: org } });
      await prisma.suppressionList.deleteMany({ where: { organizationId: org } });
      await prisma.lead.deleteMany({ where: { organizationId: org } });
      await prisma.product.deleteMany({ where: { organizationId: org } });
      await prisma.organization.deleteMany({ where: { id: org } });
    }
  }

  beforeAll(async () => {
    await ensureTestDatabase(prisma);
    await cleanup();
    await prisma.organization.create({ data: { id: ORG_ID, name: 'Demo Library Org', timezone: 'Europe/Berlin' } });
    await prisma.organization.create({ data: { id: OTHER_ORG_ID, name: 'Other Demo Org', timezone: 'Europe/Berlin' } });

    const manager = await mkUser(ORG_ID, 'demolib-manager@leadmate.test', Role.SALES_MANAGER, 'demolib-manager');
    const exec = await mkUser(ORG_ID, 'demolib-exec@leadmate.test', Role.SALES_EXECUTIVE, 'demolib-exec');
    const viewer = await mkUser(ORG_ID, 'demolib-viewer@leadmate.test', Role.VIEWER, 'demolib-viewer');
    const other = await mkUser(OTHER_ORG_ID, 'demolib-other@leadmate.test', Role.ADMIN, 'demolib-other');
    managerId = manager.id;
    execId = exec.id;
    managerCookie = manager.cookie;
    execCookie = exec.cookie;
    viewerCookie = viewer.cookie;
    otherCookie = other.cookie;

    productId = (
      await prisma.product.create({ data: { organizationId: ORG_ID, name: 'StoreMate CRM', description: 'CRM for shops' } })
    ).id;
    otherProductId = (
      await prisma.product.create({ data: { organizationId: OTHER_ORG_ID, name: 'Other product', description: 'x' } })
    ).id;

    assignedLeadId = await mkLead('Berlin Bistro', 'Restaurant', 'DE', execId, 'hello@bistro.example');
    unassignedLeadId = await mkLead('Paris Salon', 'Beauty Salon', 'FR', managerId, 'hello@salon.example');
    suppressedLeadId = await mkLead('Blocked Cafe', 'Restaurant', 'DE', execId, 'optout@blocked.example');
    await prisma.suppressionList.create({
      data: { organizationId: ORG_ID, type: 'EMAIL', normalizedValue: 'optout@blocked.example', reason: 'OPT_OUT', addedBy: managerId }
    });
  });

  afterAll(async () => {
    await cleanup();
  });

  it('lets a manager add demos and records an audit log', async () => {
    const res = await request(app)
      .post('/api/v1/demo-library')
      .set('Cookie', managerCookie)
      .send({
        title: 'StoreMate for restaurants (German)',
        description: 'Table orders and stock in one place.',
        demoUrl: 'https://demo.storemate.example/restaurant-de',
        mediaUrl: 'https://videos.example/restaurant.mp4',
        productId,
        industries: ['Restaurant', ' restaurant ', 'Cafe'],
        language: 'DE',
        sortOrder: 1
      });
    expect(res.status).toBe(201);
    expect(res.body.data.productName).toBe('StoreMate CRM');
    expect(res.body.data.industries).toEqual(['restaurant', 'cafe']);
    expect(res.body.data.language).toBe('de');
    expect(res.body.data.status).toBe('ACTIVE');

    const audit = await prisma.auditLog.findFirst({ where: { organizationId: ORG_ID, action: 'demo_library.created', entityId: res.body.data.id } });
    expect(audit).not.toBeNull();

    for (const body of [
      { title: 'StoreMate general (English)', demoUrl: 'https://demo.storemate.example/general', productId },
      { title: 'Salon booking (French)', demoUrl: 'https://demo.storemate.example/salon-fr', industries: ['beauty salon'], language: 'fr' }
    ]) {
      const r = await request(app).post('/api/v1/demo-library').set('Cookie', managerCookie).send(body);
      expect(r.status).toBe(201);
    }
  });

  it('rejects links that are not https and unknown fields', async () => {
    for (const demoUrl of ['http://demo.example', 'javascript:alert(1)', 'not a url']) {
      const res = await request(app).post('/api/v1/demo-library').set('Cookie', managerCookie).send({ title: 'Bad', demoUrl });
      expect(res.status).toBe(422);
    }
    const extra = await request(app)
      .post('/api/v1/demo-library')
      .set('Cookie', managerCookie)
      .send({ title: 'Extra', demoUrl: 'https://ok.example', organizationId: OTHER_ORG_ID });
    expect(extra.status).toBe(422);
  });

  it('refuses a product from another organization', async () => {
    const res = await request(app)
      .post('/api/v1/demo-library')
      .set('Cookie', managerCookie)
      .send({ title: 'Cross tenant', demoUrl: 'https://ok.example', productId: otherProductId });
    expect(res.status).toBe(422);
  });

  it('lets an executive read but not add; a viewer can do neither', async () => {
    const list = await request(app).get('/api/v1/demo-library').set('Cookie', execCookie);
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(3);

    const add = await request(app).post('/api/v1/demo-library').set('Cookie', execCookie).send({ title: 'x', demoUrl: 'https://ok.example' });
    expect(add.status).toBe(403);
    expect((await request(app).get('/api/v1/demo-library').set('Cookie', viewerCookie)).status).toBe(403);
  });

  it('filters by product, industry and language, and never shows another organization', async () => {
    const byProduct = await request(app).get(`/api/v1/demo-library?productId=${productId}`).set('Cookie', managerCookie);
    expect(byProduct.body.data).toHaveLength(2);
    const byIndustry = await request(app).get('/api/v1/demo-library?industry=Cafe').set('Cookie', managerCookie);
    expect(byIndustry.body.data.map((d: any) => d.title)).toEqual(['StoreMate for restaurants (German)']);
    const byLanguage = await request(app).get('/api/v1/demo-library?language=fr').set('Cookie', managerCookie);
    expect(byLanguage.body.data).toHaveLength(1);

    const other = await request(app).get('/api/v1/demo-library').set('Cookie', otherCookie);
    expect(other.status).toBe(200);
    expect(other.body.data).toHaveLength(0);
  });

  it('archives and restores a demo; archived demos leave the default list', async () => {
    const list = await request(app).get('/api/v1/demo-library').set('Cookie', managerCookie);
    const salon = list.body.data.find((d: any) => d.language === 'fr');

    const archived = await request(app).patch(`/api/v1/demo-library/${salon.id}`).set('Cookie', managerCookie).send({ status: 'ARCHIVED' });
    expect(archived.status).toBe(200);
    expect(archived.body.data.status).toBe('ARCHIVED');
    expect((await request(app).get('/api/v1/demo-library').set('Cookie', managerCookie)).body.data).toHaveLength(2);
    expect((await request(app).get('/api/v1/demo-library?status=ALL').set('Cookie', managerCookie)).body.data).toHaveLength(3);
    expect(
      await prisma.auditLog.count({ where: { organizationId: ORG_ID, action: 'demo_library.archived', entityId: salon.id } })
    ).toBe(1);

    const otherOrgEdit = await request(app).patch(`/api/v1/demo-library/${salon.id}`).set('Cookie', otherCookie).send({ title: 'Hijack' });
    expect(otherOrgEdit.status).toBe(404);

    const restored = await request(app).patch(`/api/v1/demo-library/${salon.id}`).set('Cookie', managerCookie).send({ status: 'ACTIVE' });
    expect(restored.body.data.status).toBe('ACTIVE');
  });

  it('matches demos to a lead by industry and language', async () => {
    const res = await request(app).get(`/api/v1/demo-library/match/${assignedLeadId}`).set('Cookie', execCookie);
    expect(res.status).toBe(200);
    expect(res.body.data.preferredLanguage).toBe('de');
    expect(res.body.data.matches.map((m: any) => m.title)).toEqual([
      'StoreMate for restaurants (German)',
      'StoreMate general (English)'
    ]);
    expect(res.body.data.matches[0].matchReasons).toEqual(['Industry: restaurant', 'Language: de']);
  });

  it('keeps a sales executive to assigned leads and blocks suppressed leads', async () => {
    const notAssigned = await request(app).get(`/api/v1/demo-library/match/${unassignedLeadId}`).set('Cookie', execCookie);
    expect(notAssigned.status).toBe(404);

    const manager = await request(app).get(`/api/v1/demo-library/match/${unassignedLeadId}`).set('Cookie', managerCookie);
    expect(manager.status).toBe(200);
    expect(manager.body.data.matches[0].title).toBe('Salon booking (French)');

    const suppressed = await request(app).get(`/api/v1/demo-library/match/${suppressedLeadId}`).set('Cookie', execCookie);
    expect(suppressed.status).toBe(409);
    expect(suppressed.body.error.code).toBe('SUPPRESSED_CONTACT');

    const crossTenant = await request(app).get(`/api/v1/demo-library/match/${assignedLeadId}`).set('Cookie', otherCookie);
    expect(crossTenant.status).toBe(404);
  });

  it('adds the chosen demo link to a generated draft, which stays a DRAFT', async () => {
    const list = await request(app).get('/api/v1/demo-library').set('Cookie', managerCookie);
    const restaurant = list.body.data.find((d: any) => d.language === 'de');

    const res = await request(app)
      .post(`/api/v1/leads/${assignedLeadId}/sales-assistant/drafts`)
      .set('Cookie', execCookie)
      .send({ type: 'EMAIL', language: 'ENGLISH', tone: 'PROFESSIONAL', demoLibraryItemId: restaurant.id });
    expect(res.status).toBe(201);
    const draft = res.body.data;
    expect(draft.status).toBe('DRAFT');
    expect(draft.emailBody).toContain('https://demo.storemate.example/restaurant-de');
    expect(draft.emailBody).toContain('(StoreMate for restaurants (German)):');

    const audit = await prisma.auditLog.findFirst({
      where: { organizationId: ORG_ID, action: 'lead.sales_assistant_draft_generated', entityId: draft.id }
    });
    expect((audit?.after as any)?.demoLibraryItemId).toBe(restaurant.id);
  });

  it('refuses an archived demo or one from another organization', async () => {
    const archived = await prisma.demoLibraryItem.create({
      data: { organizationId: ORG_ID, title: 'Old demo', demoUrl: 'https://old.example', status: 'ARCHIVED' }
    });
    const foreign = await prisma.demoLibraryItem.create({
      data: { organizationId: OTHER_ORG_ID, title: 'Foreign demo', demoUrl: 'https://foreign.example' }
    });
    for (const id of [archived.id, foreign.id]) {
      const res = await request(app)
        .post(`/api/v1/leads/${assignedLeadId}/sales-assistant/drafts`)
        .set('Cookie', execCookie)
        .send({ type: 'WHATSAPP', language: 'ENGLISH', tone: 'FRIENDLY', demoLibraryItemId: id });
      expect(res.status).toBe(422);
    }
    expect(
      await prisma.salesAssistantDraft.count({ where: { organizationId: ORG_ID, emailBody: null, content: { contains: 'example' } } })
    ).toBe(0);
  });
});

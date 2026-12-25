/**
 * Own contact lists: POST /api/v1/leads (manual add) and POST /api/v1/leads/import (CSV).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import prisma, { Role } from '@leadmate/db';
import { ensureTestDatabase } from '@leadmate/db/test-guard';
import { createApp } from '../app.js';
import { hashPassword, hashSessionToken } from '../lib/crypto.js';
import { SESSION_COOKIE_NAME } from '../services/session.service.js';
import { LeadImportService } from '../services/lead-import.service.js';
import { deleteUserDependentRows } from './helpers/user-dependent-cleanup.js';

const ORG_ID = '7a1e0000-0000-4000-8000-0000000000d4';

describe('Own contact lists: manual add and CSV import', () => {
  const app = createApp();
  let adminCookie: string;
  let execCookie: string;
  let viewerCookie: string;
  let adminId: string;
  let execId: string;

  beforeAll(async () => {
    await ensureTestDatabase(prisma);
    await cleanup();
    await prisma.organization.create({ data: { id: ORG_ID, name: 'Lead Import Org', timezone: 'Europe/Berlin' } });

    const mk = async (email: string, role: Role, token: string) => {
      const user = await prisma.user.create({
        data: { email, name: email, role, organizationId: ORG_ID, isActive: true, passwordHash: await hashPassword('Lead-Import-Pass-1!') }
      });
      await prisma.session.create({
        data: { userId: user.id, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 3600_000) }
      });
      return { id: user.id, cookie: `${SESSION_COOKIE_NAME}=${token}` };
    };
    const admin = await mk('import-admin@leadmate.test', Role.ADMIN, 'lead-import-admin');
    const exec = await mk('import-exec@leadmate.test', Role.SALES_EXECUTIVE, 'lead-import-exec');
    const viewer = await mk('import-viewer@leadmate.test', Role.VIEWER, 'lead-import-viewer');
    adminId = admin.id;
    execId = exec.id;
    adminCookie = admin.cookie;
    execCookie = exec.cookie;
    viewerCookie = viewer.cookie;

    await prisma.suppressionList.create({
      data: { organizationId: ORG_ID, type: 'EMAIL', normalizedValue: 'optout@blocked.example', reason: 'OPT_OUT', addedBy: adminId }
    });
  });

  async function cleanup() {
    await deleteUserDependentRows(prisma, ORG_ID);
    await prisma.suppressionList.deleteMany({ where: { organizationId: ORG_ID } });
    await prisma.lead.deleteMany({ where: { organizationId: ORG_ID } });
    await prisma.organization.deleteMany({ where: { id: ORG_ID } });
  }

  afterAll(async () => {
    await cleanup();
    await prisma.$disconnect();
  });

  it('adds one lead with provenance, lawful basis, contacts and an audit entry', async () => {
    const res = await request(app)
      .post('/api/v1/leads')
      .set('Cookie', adminCookie)
      .send({
        name: 'Müller Bäckerei',
        email: 'Kontakt@Mueller-Baeckerei.example',
        phone: '+49 30 1234 5678',
        website: 'https://www.mueller-baeckerei.example',
        city: 'Berlin',
        country: 'de',
        sourceNote: 'Trade fair Berlin 2026, business card',
        lawfulBasis: 'CONSENT',
        consentNote: 'Asked for a quote at the stand'
      });
    expect(res.status).toBe(201);
    const lead = await prisma.lead.findUniqueOrThrow({
      where: { id: res.body.data.leadId },
      include: { contacts: { include: { evidence: true } }, sources: true }
    });
    expect(lead).toMatchObject({
      organizationId: ORG_ID,
      country: 'DE',
      city: 'Berlin',
      primaryEmail: 'kontakt@mueller-baeckerei.example',
      primaryPhone: '+493012345678',
      normalizedWebsite: 'mueller-baeckerei.example',
      primarySource: 'MANUAL_ENTRY',
      sourceNote: 'Trade fair Berlin 2026, business card',
      lawfulBasis: 'CONSENT',
      assignedUserId: null
    });
    expect(lead.consentRecordedAt).toBeInstanceOf(Date);
    expect(lead.contacts.map((c) => c.type).sort()).toEqual(['EMAIL', 'PHONE']);
    expect(lead.contacts.every((c) => c.evidence[0]?.sourceName === 'MANUAL_ENTRY')).toBe(true);
    expect(lead.sources[0].sourceName).toBe('MANUAL_ENTRY');

    const audit = await prisma.auditLog.findFirst({ where: { organizationId: ORG_ID, action: 'lead.created', entityId: lead.id } });
    expect(audit).not.toBeNull();
  });

  it('rejects a duplicate email or website with 409 and the existing lead id', async () => {
    const res = await request(app)
      .post('/api/v1/leads')
      .set('Cookie', adminCookie)
      .send({ name: 'Other name', website: 'mueller-baeckerei.example', country: 'DE', sourceNote: 'Again' });
    expect(res.status).toBe(409);
    expect(res.body.error.details.existingLeadId).toBeDefined();
  });

  it('refuses a suppressed contact, a missing country and a missing source note', async () => {
    const suppressed = await request(app)
      .post('/api/v1/leads')
      .set('Cookie', adminCookie)
      .send({ name: 'Blocked', email: 'OptOut@blocked.example', country: 'FR', sourceNote: 'List' });
    expect(suppressed.status).toBe(409);
    expect(suppressed.body.error.code).toBe('SUPPRESSED_CONTACT');

    const noCountry = await request(app)
      .post('/api/v1/leads')
      .set('Cookie', adminCookie)
      .send({ name: 'X', email: 'x@x-shop.example', sourceNote: 'List' });
    expect(noCountry.status).toBe(422);

    const noSource = await request(app)
      .post('/api/v1/leads')
      .set('Cookie', adminCookie)
      .send({ name: 'X', email: 'x@x-shop.example', country: 'FR' });
    expect(noSource.status).toBe(422);
  });

  it('assigns leads a sales executive adds to that executive, and blocks viewers', async () => {
    const res = await request(app)
      .post('/api/v1/leads')
      .set('Cookie', execCookie)
      .send({ name: 'Exec Shop', email: 'hello@exec-shop.example', country: 'NL', sourceNote: 'Own network' });
    expect(res.status).toBe(201);
    const lead = await prisma.lead.findUniqueOrThrow({ where: { id: res.body.data.leadId } });
    expect(lead.assignedUserId).toBe(execId);

    const list = await request(app).get(`/api/v1/leads/${lead.id}`).set('Cookie', execCookie);
    expect(list.status).toBe(200);

    const viewer = await request(app)
      .post('/api/v1/leads')
      .set('Cookie', viewerCookie)
      .send({ name: 'V', email: 'v@v-shop.example', country: 'NL', sourceNote: 'x' });
    expect(viewer.status).toBe(403);
  });

  it('imports a CSV and reports created, duplicate and rejected rows', async () => {
    const csv = [
      'Company;E-Mail;Telefon;Webseite;Stadt;Land',
      'Café Lumière;bonjour@cafe-lumiere.example;+33 1 23 45 67 89;cafe-lumiere.example;Paris;FR',
      'Duplicate of Müller;kontakt@mueller-baeckerei.example;;;;DE',
      'Same file twice;bonjour@cafe-lumiere.example;;;;FR',
      'Blocked Shop;optout@blocked.example;;;;FR',
      'No country shop;hi@nocountry.example;;;;',
      ';missing-name@x.example;;;;DE',
      'Bad Email GmbH;not-an-email;;;;DE',
      '=Formula Ltd;sales@formula.example;;;London;GB'
    ].join('\r\n');

    const res = await request(app)
      .post('/api/v1/leads/import')
      .set('Cookie', adminCookie)
      .send({ csv, defaultCategory: 'Food', sourceNote: 'Own customer list 2025', lawfulBasis: 'EXISTING_CUSTOMER' });
    expect(res.status).toBe(201);
    const report = res.body.data;
    expect(report.totalRows).toBe(8);
    expect(report.created).toBe(2);
    expect(report.duplicates).toEqual([
      expect.objectContaining({ row: 2, reason: 'ALREADY_IN_CRM' }),
      expect.objectContaining({ row: 3, reason: 'DUPLICATE_IN_FILE' })
    ]);
    expect(report.rejected).toEqual([
      { row: 4, reason: 'SUPPRESSED' },
      { row: 5, reason: 'INVALID_COUNTRY' },
      { row: 6, reason: 'MISSING_NAME' },
      { row: 7, reason: 'INVALID_EMAIL' }
    ]);

    const created = await prisma.lead.findMany({ where: { id: { in: report.createdLeadIds } }, orderBy: { name: 'asc' } });
    expect(created.map((l) => [l.name, l.country, l.category, l.primarySource, l.lawfulBasis])).toEqual([
      ['Café Lumière', 'FR', 'Food', 'CSV_IMPORT', 'EXISTING_CUSTOMER'],
      ['Formula Ltd', 'GB', 'Food', 'CSV_IMPORT', 'EXISTING_CUSTOMER']
    ]);
    expect(created[0].primaryPhone).toBe('+33123456789');

    const audit = await prisma.auditLog.findFirst({ where: { organizationId: ORG_ID, action: 'lead.imported' } });
    expect(audit?.after).toMatchObject({ created: 2, duplicates: 2, rejected: 4 });
  });

  it('dry run validates without creating anything', async () => {
    const before = await prisma.lead.count({ where: { organizationId: ORG_ID } });
    const res = await request(app)
      .post('/api/v1/leads/import')
      .set('Cookie', adminCookie)
      .send({ csv: 'name,email,country\nDry Shop,dry@dry-shop.example,ES', sourceNote: 'Test', dryRun: true });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ dryRun: true, created: 1, createdLeadIds: [] });
    expect(await prisma.lead.count({ where: { organizationId: ORG_ID } })).toBe(before);
  });

  it('rejects files without a name column or without any contact column', async () => {
    const noName = await request(app)
      .post('/api/v1/leads/import')
      .set('Cookie', adminCookie)
      .send({ csv: 'email,country\na@a.example,DE', sourceNote: 'x' });
    expect(noName.status).toBe(400);
    const noContact = await request(app)
      .post('/api/v1/leads/import')
      .set('Cookie', adminCookie)
      .send({ csv: 'name,country\nA,DE', sourceNote: 'x' });
    expect(noContact.status).toBe(400);
  });

  it('MX check skips emails whose domain has no mail server', async () => {
    const resolver = async (domain: string) => {
      if (domain === 'has-mx.example') return [{ exchange: 'mx.has-mx.example', priority: 10 }];
      throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
    };
    const service = new LeadImportService(resolver);
    const report = await service.importLeads(
      {
        csv: 'name,email,country\nGood MX,info@has-mx.example,IT\nNo MX,info@no-mx.example,IT',
        sourceNote: 'MX test',
        lawfulBasis: 'UNKNOWN',
        checkMx: true,
        dryRun: false
      },
      { organizationId: ORG_ID, userId: adminId, role: Role.ADMIN, correlationId: 'mx-test' }
    );
    expect(report.created).toBe(1);
    expect(report.rejected).toEqual([{ row: 2, reason: 'NO_MAIL_SERVER' }]);
  });

  it('simple list: emails alone are enough, country names work, contacts already in the CRM are returned', async () => {
    const send = (csv: string, dryRun = false) =>
      request(app).post('/api/v1/leads/import').set('Cookie', adminCookie).send({ csv, defaultCountry: 'DE', sourceNote: 'Easy list', lawfulBasis: 'CONSENT', simpleList: true, dryRun });
    const first = await send('email\ninfo@easy-one.example\noptout@blocked.example');
    expect(first.status).toBe(201);
    expect(first.body.data).toMatchObject({ created: 1, existingLeadIds: [], withoutName: 1, countries: [{ country: 'DE', contacts: 1 }] });
    expect(first.body.data.rejected).toEqual([{ row: 2, reason: 'SUPPRESSED' }]);
    const leadId = first.body.data.createdLeadIds[0];

    const second = await send('email,country,name\ninfo@easy-one.example,,\nhi@easy-two.example,France,Two', true);
    expect(second.body.data).toMatchObject({ created: 1, existingLeadIds: [leadId], withoutName: 0 });
    expect(second.body.data.countries).toHaveLength(2);
    expect(await prisma.lead.count({ where: { organizationId: ORG_ID, primaryEmail: 'hi@easy-two.example' } })).toBe(0);
  });

  it('corrects the country of a contact, with an audit entry; the code must be valid', async () => {
    const lead = await prisma.lead.findFirstOrThrow({ where: { organizationId: ORG_ID, primaryEmail: 'info@easy-one.example' } });
    const patch = (country: string, cookie = adminCookie) => request(app).patch(`/api/v1/leads/${lead.id}`).set('Cookie', cookie).send({ country });
    expect((await patch('Bangladesh')).status).toBe(422);
    expect((await patch('BD', viewerCookie)).status).toBe(403);
    const res = await patch('bd');
    expect(res.status).toBe(200);
    expect(res.body.data.country).toBe('BD');
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { organizationId: ORG_ID, entityId: lead.id, action: 'lead.updated' } });
    expect(audit).toMatchObject({ before: { country: 'DE' }, after: { country: 'BD' } });
  });
});

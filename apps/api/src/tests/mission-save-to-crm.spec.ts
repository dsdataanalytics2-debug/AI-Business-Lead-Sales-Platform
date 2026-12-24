/**
 * "Save to CRM" from a sales mission keeps website-found emails.
 *
 * Before: the page called the generic save-lead endpoint, which re-fetched the
 * business from the provider (no emails) and never marked the buyer saved.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import prisma, { Role } from '@leadmate/db';
import { ensureTestDatabase } from '@leadmate/db/test-guard';
import { createApp } from '../app.js';
import { hashPassword, hashSessionToken } from '../lib/crypto.js';
import { SESSION_COOKIE_NAME } from '../services/session.service.js';
import { deleteUserDependentRows } from './helpers/user-dependent-cleanup.js';

const ORG_ID = '7a1e0000-0000-4000-8000-0000000000c3';

describe('Sales mission: save buyer to CRM', () => {
  const app = createApp();
  let cookie: string;
  let missionId: string;
  let buyerId: string;

  beforeAll(async () => {
    await ensureTestDatabase(prisma);
    await cleanup();
    await prisma.organization.create({ data: { id: ORG_ID, name: 'Save To CRM Org', timezone: 'Asia/Dhaka' } });

    const admin = await prisma.user.create({
      data: {
        email: 'save-to-crm-admin@leadmate.test',
        name: 'Save Admin',
        role: Role.ADMIN,
        organizationId: ORG_ID,
        isActive: true,
        passwordHash: await hashPassword('Save-To-Crm-Pass-1!')
      }
    });
    await prisma.session.create({
      data: { userId: admin.id, tokenHash: hashSessionToken('save-to-crm-session'), expiresAt: new Date(Date.now() + 3600_000) }
    });
    cookie = `${SESSION_COOKIE_NAME}=save-to-crm-session`;

    const mission = await prisma.salesMission.create({
      data: { organizationId: ORG_ID, createdByUserId: admin.id, name: 'Dental supplies', targetMarket: 'Dhaka' }
    });
    missionId = mission.id;

    const buyer = await prisma.salesMissionBuyer.create({
      data: {
        organizationId: ORG_ID,
        salesMissionId: missionId,
        externalBusinessId: 'mock-dhaka-dental-gulshan-001',
        provider: 'MOCK',
        businessName: 'Gulshan Dental',
        enrichedContacts: [
          { type: 'EMAIL', value: 'Info@GulshanDental.example', source: 'COMPANY_WEBSITE', sourceUrl: 'https://gulshandental.example/impressum', confidence: 'HIGH' },
          { type: 'EMAIL', value: 'not-an-email', source: 'COMPANY_WEBSITE', sourceUrl: 'https://gulshandental.example/', confidence: 'MEDIUM' },
          { type: 'PHONE', value: '+8801711000000', source: 'COMPANY_WEBSITE', sourceUrl: 'https://gulshandental.example/', confidence: 'HIGH' }
        ]
      }
    });
    buyerId = buyer.id;
  });

  async function cleanup() {
    await deleteUserDependentRows(prisma, ORG_ID);
    await prisma.salesMissionBuyer.deleteMany({ where: { organizationId: ORG_ID } });
    await prisma.salesMission.deleteMany({ where: { organizationId: ORG_ID } });
    await prisma.organization.deleteMany({ where: { id: ORG_ID } });
  }

  afterAll(async () => {
    await cleanup();
    await prisma.$disconnect();
  });

  it('creates the lead, copies valid emails with provenance, and marks the buyer saved', async () => {
    const res = await request(app)
      .post(`/api/v1/sales-missions/${missionId}/buyers/${buyerId}/save-to-crm`)
      .set('Cookie', cookie);
    expect([200, 201]).toContain(res.status);
    expect(res.body.data.emailsAdded).toBe(1);

    const leadId = res.body.data.leadId as string;
    const lead = await prisma.lead.findUniqueOrThrow({
      where: { id: leadId },
      include: { contacts: { include: { evidence: true } } }
    });
    expect(lead.organizationId).toBe(ORG_ID);
    expect(lead.primaryEmail).toBe('info@gulshandental.example');

    const email = lead.contacts.find((c) => c.type === 'EMAIL' && c.normalizedValue === 'info@gulshandental.example');
    expect(email).toBeDefined();
    expect(email!.evidence[0].sourceName).toBe('COMPANY_WEBSITE');
    expect(email!.evidence[0].sourceUrl).toBe('https://gulshandental.example/impressum');

    const buyer = await prisma.salesMissionBuyer.findUniqueOrThrow({ where: { id: buyerId } });
    expect(buyer.status).toBe('SAVED_TO_CRM');
    expect(buyer.leadId).toBe(leadId);
  });

  it('is idempotent: a second save returns the same lead and adds nothing', async () => {
    const res = await request(app)
      .post(`/api/v1/sales-missions/${missionId}/buyers/${buyerId}/save-to-crm`)
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.data.action).toBe('ALREADY_SAVED');
    expect(res.body.data.emailsAdded).toBe(0);

    const buyer = await prisma.salesMissionBuyer.findUniqueOrThrow({ where: { id: buyerId } });
    const emailCount = await prisma.leadContact.count({ where: { leadId: buyer.leadId!, type: 'EMAIL' } });
    expect(emailCount).toBe(1);
  });

  it('returns 404 for a buyer outside the mission', async () => {
    const res = await request(app)
      .post(`/api/v1/sales-missions/${missionId}/buyers/00000000-0000-4000-8000-000000000999/save-to-crm`)
      .set('Cookie', cookie);
    expect(res.status).toBe(404);
  });
});

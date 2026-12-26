/** AI draft of a campaign email. AI is faked: nothing leaves the machine. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import prisma, { Role } from '@leadmate/db';
import { ensureTestDatabase } from '@leadmate/db/test-guard';
import { AIAuthError, AIQuotaError } from '@leadmate/ai';
import { campaignEmailDraftSchema } from '@leadmate/shared';
import { getCampaignSenderStatus, closeCampaignSenderStatus } from '../services/campaign-sender-status.service.js';
import { createApp } from '../app.js';
import { CampaignEmailDraftService } from '../services/campaign-email-draft.service.js';
import { hashSessionToken } from '../lib/crypto.js';
import { SESSION_COOKIE_NAME } from '../services/session.service.js';
import { deleteUserDependentRows } from './helpers/user-dependent-cleanup.js';

const ORG_ID = '7a1e0000-0000-4000-8000-0000000000f7';
const OTHER_ORG_ID = '7a1e0000-0000-4000-8000-0000000000f8';
const URL = '/api/v1/email-campaigns/ai-draft';

describe('AI campaign email draft', () => {
  const app = createApp();
  const originalKey = process.env.GEMINI_API_KEY;
  let userId: string;
  let productId: string;
  let foreignProductId: string;

  const cookie = (role: string) => `${SESSION_COOKIE_NAME}=draft-${role}`;
  const post = (body: object, as = 'manager') => request(app).post(URL).set('Cookie', cookie(as)).send(body);
  const input = (over: object = {}) => campaignEmailDraftSchema.parse({ productId, countries: ['DE'], language: 'de', ...over });
  const aiContext = async () => ({ apiKey: 'test-key', model: 'gemini-test', isEnabled: true });
  const failing = (error: Error) => new CampaignEmailDraftService({ aiContext, provider: { generateStructured: () => Promise.reject(error) } });

  async function cleanup() {
    for (const id of [ORG_ID, OTHER_ORG_ID]) {
      await deleteUserDependentRows(prisma, id);
      await prisma.product.deleteMany({ where: { organizationId: id } });
      await prisma.organization.deleteMany({ where: { id } });
    }
  }

  beforeAll(async () => {
    process.env.GEMINI_API_KEY = '';
    await ensureTestDatabase(prisma);
    await cleanup();
    await prisma.organization.createMany({ data: [{ id: ORG_ID, name: 'Draft Test' }, { id: OTHER_ORG_ID, name: 'Other' }] });
    for (const [key, role] of [['manager', Role.SALES_MANAGER], ['viewer', Role.VIEWER]] as const) {
      const user = await prisma.user.create({
        data: { email: `draft-${key}@leadmate.test`, name: key, role, organizationId: ORG_ID, isActive: true, passwordHash: 'x' }
      });
      if (key === 'manager') userId = user.id;
      await prisma.session.create({ data: { userId: user.id, tokenHash: hashSessionToken(`draft-${key}`), expiresAt: new Date(Date.now() + 3600_000) } });
    }
    const product = { name: 'Mushroom Lamp', description: 'Handmade lamp', sellingPrice: 1299, costPrice: 777, currency: 'EUR', notes: 'internal margin note' };
    productId = (await prisma.product.create({ data: { ...product, organizationId: ORG_ID } })).id;
    foreignProductId = (await prisma.product.create({ data: { ...product, organizationId: OTHER_ORG_ID } })).id;
  });

  afterAll(async () => {
    await closeCampaignSenderStatus();
    if (originalKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalKey;
    await cleanup();
  });

  it('needs login, the campaign permission, valid input and a set-up AI', async () => {
    const body = { productId, countries: ['DE'], language: 'de' };
    expect((await request(app).post(URL).send(body)).status).toBe(401);
    expect((await post(body, 'viewer')).status).toBe(403);
    expect((await post({ ...body, countries: [] })).status).toBe(422);
    const off = await post(body);
    expect(off.status).toBe(409);
    expect(off.body.error.message).toContain('AI is not set up');
  });

  it('writes from public product facts, saves no campaign, records usage and audit', async () => {
    const prompts: string[] = [];
    const service = new CampaignEmailDraftService({
      aiContext,
      provider: {
        generateStructured: async (prompt, schema) => {
          prompts.push(prompt);
          return {
            data: schema.parse({ subject: 'Lampe', body: 'Nur 1299 EUR statt 1999 EUR\n{{sender_name}}', reminder: 'Kurz {{sender_name}}', meaningBn: 'বাতি' }),
            model: 'gemini-test',
            usage: { inputTokens: 10, outputTokens: 5 }
          };
        }
      }
    });
    const draft = await service.draft(input({ details: 'Free delivery' }), { organizationId: ORG_ID, userId });
    expect(draft).toMatchObject({ subject: 'Lampe', meaningBn: 'বাতি', warnings: [{ code: 'UNKNOWN_AMOUNT', value: '1999 EUR' }] });
    expect(prompts[0]).toContain('Free delivery');
    expect(prompts[0]).toContain('Price: 1299 EUR');
    expect(prompts[0]).not.toContain('777');
    expect(prompts[0]).not.toContain('internal margin note');
    expect(await prisma.emailCampaign.count({ where: { organizationId: ORG_ID } })).toBe(0);
    expect(await prisma.usageLedger.count({ where: { organizationId: ORG_ID, operation: 'ai.campaign_email_draft' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { organizationId: ORG_ID, userId, action: 'email_campaign.ai_draft_generated' } })).toBe(1);
  });

  it('writes from an active demo of the organization', async () => {
    const demo = (organizationId: string, status = 'ACTIVE') =>
      prisma.demoLibraryItem.create({ data: { organizationId, status, title: 'StoreMate shop', description: 'CRM with assistant', demoUrl: 'https://demo.example/shop', industries: ['retail'] } });
    const prompts: string[] = [];
    const service = new CampaignEmailDraftService({
      aiContext,
      provider: { generateStructured: async (prompt, schema) => (prompts.push(prompt), { data: schema.parse({ subject: 'S', body: 'See https://demo.example/shop', reminder: 'R' }), model: 'gemini-test' }) }
    });
    const ctx = { organizationId: ORG_ID, userId };
    const own = await demo(ORG_ID);
    const draft = await service.draft(input({ productId: null, demoLibraryItemId: own.id, link: own.demoUrl }), ctx);
    expect(draft.warnings).toEqual([]);
    expect(prompts[0]).toContain('Product: StoreMate shop');
    expect(prompts[0]).toContain('CRM with assistant');
    for (const bad of [await demo(OTHER_ORG_ID), await demo(ORG_ID, 'ARCHIVED')]) {
      await expect(service.draft(input({ productId: null, demoLibraryItemId: bad.id }), ctx)).rejects.toThrow('Demo not found');
    }
  });

  it('does not use a product of another organization', async () => {
    await expect(failing(new Error('not reached')).draft(input({ productId: foreignProductId }), { organizationId: ORG_ID, userId })).rejects.toThrow('Product not found');
  });

  it('tells whether campaign emails are going out', async () => {
    expect(await getCampaignSenderStatus(async () => 'ON')).toBe('RUNNING');
    expect(await getCampaignSenderStatus(async () => 'OFF')).toBe('SWITCHED_OFF');
    expect(await getCampaignSenderStatus(async () => null)).toBe('SENDER_DOWN');
    expect(await getCampaignSenderStatus(async () => Promise.reject(new Error('down')))).toBe('REDIS_DOWN');
    const url = '/api/v1/email-campaigns/sender-status';
    expect((await request(app).get(url)).status).toBe(401);
    expect((await request(app).get(url).set('Cookie', cookie('viewer'))).status).toBe(403);
    const res = await request(app).get(url).set('Cookie', cookie('manager'));
    expect(res.status).toBe(200);
    expect(['RUNNING', 'SWITCHED_OFF', 'SENDER_DOWN', 'REDIS_DOWN']).toContain(res.body.data.status);
  });

  it('says what went wrong with the AI', async () => {
    const ctx = { organizationId: ORG_ID, userId };
    await expect(failing(new AIAuthError('gemini')).draft(input(), ctx)).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('key was refused') });
    await expect(failing(new AIQuotaError('gemini')).draft(input(), ctx)).rejects.toMatchObject({ statusCode: 429 });
    await expect(failing(new Error('secret detail')).draft(input(), ctx)).rejects.toMatchObject({ statusCode: 502, message: expect.not.stringContaining('secret') });
  });
});

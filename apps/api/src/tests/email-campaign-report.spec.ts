/**
 * M10 step F: campaign report, contact history and CSV download.
 * A fake email provider records sends: nothing leaves the machine.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import prisma, { Role } from '@leadmate/db';
import { ensureTestDatabase } from '@leadmate/db/test-guard';
import { OutreachChannel } from '@leadmate/shared';
import {
  CampaignAnswerSender,
  recordCampaignClick,
  CampaignMessageSender,
  CampaignScheduler,
  deriveCampaignClickSecret,
  parseMailMessage,
  recordCampaignReply,
  type OutreachDeliveryProvider,
  type OutreachProviderSendInput
} from '@leadmate/core';
import { createApp } from '../app.js';
import { env } from '../config/env.js';
import { hashPassword, hashSessionToken } from '../lib/crypto.js';
import { SESSION_COOKIE_NAME } from '../services/session.service.js';
import { deleteUserDependentRows } from './helpers/user-dependent-cleanup.js';

const ORG_ID = '7a1e0000-0000-4000-8000-0000000000f1';
const SECRET = 'click-test-secret-'.padEnd(48, 'x');
const BASE = 'https://app.leadatlas.test';
const DOMAIN = 'report.example';

const DAY = 24 * 3600 * 1000;
const at = (base: Date, ms: number) => new Date(base.getTime() + ms);
function futureWednesday(): Date {
  const d = new Date(Date.now() + 7 * DAY);
  d.setUTCHours(8, 30, 0, 0);
  while (d.getUTCDay() !== 3) d.setTime(d.getTime() + DAY);
  return d;
}
const WED_0930 = futureWednesday();

class FakeEmailProvider implements OutreachDeliveryProvider {
  readonly name = 'FAKE_EMAIL';
  readonly channel = OutreachChannel.EMAIL;
  sent: (OutreachProviderSendInput & { body: string })[] = [];
  async send(input: OutreachProviderSendInput) {
    this.sent.push(input as OutreachProviderSendInput & { body: string });
    return { providerName: this.name, providerMessageId: `<${input.deliveryId}@${DOMAIN}>`, acceptedAt: new Date() };
  }
}

describe('Campaign report (M10 step F)', () => {
  const app = createApp();
  let managerCookie: string;
  let execCookie: string;
  let leadCounter = 0;
  const originalSecret = env.UNSUBSCRIBE_TOKEN_SECRET;

  async function mkLead() {
    leadCounter++;
    const lead = await prisma.lead.create({
      data: {
        organizationId: ORG_ID,
        name: `Cafe ${leadCounter} GmbH`,
        normalizedName: `cafe ${leadCounter} gmbh`,
        category: 'Restaurant',
        city: 'Berlin',
        country: 'DE',
        primaryEmail: `owner${leadCounter}@cafe${leadCounter}.example`,
        primarySource: 'MANUAL_ENTRY',
        lawfulBasis: 'LEGITIMATE_INTEREST'
      }
    });
    return lead.id;
  }

  const steps = [
    { subjectTemplate: 'Hello {{business_name}}', bodyTemplate: 'Our demo: https://demo.storemate.example/tour?ref=mail.\n\n{{sender_name}}' },
    { delayDays: 3, subjectTemplate: 'Re: Hello {{business_name}}', bodyTemplate: 'Just checking in.' }
  ];

  // No AI key in these tests: the route uses the plain frame, the service test injects a fake AI.
  const originalKey = process.env.GEMINI_API_KEY;

  async function runningCampaign(name: string, leadIds: string[], extra: Record<string, unknown> = {}): Promise<string> {
    const created = await request(app)
      .post('/api/v1/email-campaigns')
      .set('Cookie', managerCookie)
      .send({ name, allowedCountries: ['DE'], dailyLimit: 60, steps, ...extra });
    expect(created.status).toBe(201);
    const id = created.body.data.id;
    await request(app).post(`/api/v1/email-campaigns/${id}/recipients`).set('Cookie', managerCookie).send({ leadIds });
    const review = await request(app).post(`/api/v1/email-campaigns/${id}/review`).set('Cookie', managerCookie);
    await request(app)
      .post(`/api/v1/email-campaigns/${id}/approve`)
      .set('Cookie', managerCookie)
      .send({ confirm: true, reviewHash: review.body.data.reviewHash });
    const started = await request(app).post(`/api/v1/email-campaigns/${id}/start`).set('Cookie', managerCookie).send({ confirm: true });
    expect(started.body.data.status).toBe('RUNNING');
    return id;
  }

  function engine(clock: () => Date) {
    const provider = new FakeEmailProvider();
    const queued: string[] = [];
    const scheduler = new CampaignScheduler({
      fromEmail: `sales@${DOMAIN}`,
      mailboxDailyLimit: 500,
      clock,
      enqueue: async (id) => void queued.push(id)
    });
    const sender = new CampaignMessageSender({
      provider,
      clock,
      linkTracking: { baseUrl: BASE, secret: deriveCampaignClickSecret(SECRET) }
    });
    const drain = async () => {
      while (queued.length) await sender.send(queued.shift()!);
    };
    return { scheduler, provider, drain };
  }


  async function cleanup() {
    await deleteUserDependentRows(prisma, ORG_ID);
    await prisma.emailCampaign.deleteMany({ where: { organizationId: ORG_ID } });
    await prisma.lead.deleteMany({ where: { organizationId: ORG_ID } });
    await prisma.suppressionList.deleteMany({ where: { organizationId: ORG_ID } });
    await prisma.organization.deleteMany({ where: { id: ORG_ID } });
  }

  beforeAll(async () => {
    process.env.GEMINI_API_KEY = '';
    await ensureTestDatabase(prisma);
    (env as { UNSUBSCRIBE_TOKEN_SECRET?: string }).UNSUBSCRIBE_TOKEN_SECRET = SECRET;
    await cleanup();
    await prisma.organization.create({ data: { id: ORG_ID, name: 'Answer Test GmbH', timezone: 'Europe/Berlin' } });
    const user = await prisma.user.create({
      data: {
        email: 'report-manager@leadmate.test',
        name: 'Report Manager',
        role: Role.SALES_MANAGER,
        organizationId: ORG_ID,
        isActive: true,
        passwordHash: await hashPassword('Campaign-Pass-1!')
      }
    });
    await prisma.session.create({
      data: { userId: user.id, tokenHash: hashSessionToken('report-manager'), expiresAt: new Date(Date.now() + 3600_000) }
    });
    const exec = await prisma.user.create({
      data: { email: 'report-exec@leadmate.test', name: 'Exec', role: Role.SALES_EXECUTIVE, organizationId: ORG_ID, isActive: true, passwordHash: 'x' }
    });
    await prisma.session.create({
      data: { userId: exec.id, tokenHash: hashSessionToken('report-exec'), expiresAt: new Date(Date.now() + 3600_000) }
    });
    execCookie = `${SESSION_COOKIE_NAME}=report-exec`;
    managerCookie = `${SESSION_COOKIE_NAME}=report-manager`;
  });

  afterAll(async () => {
    process.env.GEMINI_API_KEY = originalKey;
    (env as { UNSUBSCRIBE_TOKEN_SECRET?: string }).UNSUBSCRIBE_TOKEN_SECRET = originalSecret;
    await cleanup();
  });

  /** One contact who got the first email and wrote `text` back. */
  async function repliedContact(name: string, text: string, headers: string[] = []) {
    const leadId = await mkLead();
    const campaignId = await runningCampaign(name, [leadId]);
    const e = engine(() => WED_0930);
    await e.scheduler.tick();
    await e.drain();
    const msg = await prisma.emailCampaignMessage.findFirstOrThrow({ where: { campaignId } });
    const mail = parseMailMessage(
      [
        `From: Owner <${msg.toEmail}>`,
        'Subject: Re: Hello',
        `Message-ID: <${name.replace(/\W/g, '')}@customer.example>`,
        `In-Reply-To: <${msg.id}@${DOMAIN}>`,
        `References: <${msg.id}@${DOMAIN}>`,
        ...headers,
        '',
        text
      ].join('\r\n')
    );
    const result = await recordCampaignReply(mail, { ownDomain: DOMAIN, now: at(WED_0930, 3600_000) });
    const reply = await prisma.emailCampaignReply.findFirstOrThrow({ where: { campaignId } });
    return { leadId, campaignId, msg, reply, result, url: `/api/v1/campaign-replies/${reply.id}` };
  }
  const get = (url: string) => request(app).get(url).set('Cookie', managerCookie);
  const post = (url: string, body: object = {}) => request(app).post(url).set('Cookie', managerCookie).send(body);
  const answerEngine = (provider: OutreachDeliveryProvider, clock: () => Date = () => new Date()) => new CampaignAnswerSender({ provider, clock });

  it('reports contacts once, per email, country, link, topic and local day; history and CSV match', async () => {
    const c = await repliedContact('Report', 'What is the price?');
    // More clicks on the same link still count as one contact.
    for (let i = 0; i < 3; i++) await recordCampaignClick({ messageId: c.msg.id, position: 0, at: at(WED_0930, 1800_000) });
    await post(`${c.url}/answer/approve`, { confirm: true, subject: 'Re: Hello', body: 'It depends.' });
    await answerEngine(new FakeEmailProvider(), () => at(WED_0930, 2 * 3600_000)).tick();

    const base = `/api/v1/email-campaigns/${c.campaignId}`;
    const { data } = (await get(`${base}/report`)).body;
    const date = WED_0930.toISOString().slice(0, 10);
    expect(data.totals).toMatchObject({ contacts: 1, contacted: 1, emailsSent: 1, clicked: 1, replied: 1, unsubscribed: 0, bounced: 0, openReplies: 0, autoReplies: 0 });
    expect(data.steps).toEqual([
      expect.objectContaining({ stepNumber: 1, sent: 1, clicked: 1, replied: 1 }),
      expect.objectContaining({ stepNumber: 2, sent: 0 })
    ]);
    expect(data.days).toEqual([{ date, sent: 1, opened: 0, clicked: 1, pdfViewed: 0, replied: 1 }]);
    expect(data.links).toEqual([{ url: 'https://demo.storemate.example/tour?ref=mail', clicks: 3, contacts: 1 }]);
    expect(data.topics).toEqual([{ topic: 'PRICE_REQUEST', replies: 1 }]);
    expect(data.countries).toEqual([{ country: 'DE', contacted: 1, opened: 0, clicked: 1, pdfViewed: 0, replied: 1, unsubscribed: 0, bounced: 0 }]);

    const history = (await get(`${base}/recipients/${c.reply.recipientId}/timeline`)).body.data;
    expect(history.events.map((e: { type: string }) => e.type)).toEqual(['ADDED', 'SENT', 'CLICKED', 'REPLIED', 'ANSWERED']);

    await prisma.lead.update({ where: { id: c.leadId }, data: { name: '=HYPERLINK("http://x")' } });
    const csv = await get(`${base}/report.csv`);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['content-disposition']).toContain('attachment');
    const lines = csv.text.replace('\uFEFF', '').trim().split('\r\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/^"'=HYPERLINK\(""http:\/\/x""\)",Berlin,DE,/);
    expect(lines[1]).toContain(`${c.msg.toEmail},no,REPLIED`);
    expect(await prisma.auditLog.count({ where: { organizationId: ORG_ID, action: 'email_campaign.report_exported' } })).toBe(1);
  });

  it('leaves the address of a suppressed contact out of the CSV', async () => {
    const c = await repliedContact('Stopped', 'Please unsubscribe me');
    const csv = await get(`/api/v1/email-campaigns/${c.campaignId}/report.csv`);
    expect(csv.text).not.toContain(c.msg.toEmail);
    expect(csv.text).toMatch(/,,yes,UNSUBSCRIBED,/);
    expect((await get(`/api/v1/email-campaigns/${c.campaignId}/report`)).body.data.totals.unsubscribed).toBe(1);
  });

  it('is for campaign managers of the same organization only', async () => {
    const other = '/api/v1/email-campaigns/3f2b8c1e-4a5d-4e6f-8a7b-9c0d1e2f3a4b';
    for (const path of ['report', 'report.csv']) {
      expect((await get(`${other}/${path}`)).status).toBe(404);
      expect((await request(app).get(`${other}/${path}`).set('Cookie', execCookie)).status).toBe(403);
    }
    expect((await get(`${other}/recipients/3f2b8c1e-4a5d-4e6f-8a7b-9c0d1e2f3a4b/timeline`)).status).toBe(404);
  });
});

/**
 * Opens, PDF views and the results of all campaigns.
 * A fake email provider records sends: nothing leaves the machine.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import prisma, { Role } from '@leadmate/db';
import { ensureTestDatabase } from '@leadmate/db/test-guard';
import { OutreachChannel } from '@leadmate/shared';
import {
  CampaignMessageSender,
  CampaignScheduler,
  deriveCampaignClickSecret,
  type OutreachDeliveryProvider,
  type OutreachProviderSendInput
} from '@leadmate/core';
import { createApp } from '../app.js';
import { emailCampaignReportService } from '../services/email-campaign-report.service.js';
import { env } from '../config/env.js';
import { hashPassword, hashSessionToken } from '../lib/crypto.js';
import { SESSION_COOKIE_NAME } from '../services/session.service.js';
import { deleteUserDependentRows } from './helpers/user-dependent-cleanup.js';

const ORG_ID = '7a1e0000-0000-4000-8000-0000000000f7';
const SECRET = 'click-test-secret-'.padEnd(48, 'x');
const BASE = 'https://app.leadatlas.test';
const DOMAIN = 'report.example';

const DAY = 24 * 3600 * 1000;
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
  readonly supportsOpenPixel = true;
  sent: (OutreachProviderSendInput & { body: string })[] = [];
  async send(input: OutreachProviderSendInput) {
    this.sent.push(input as OutreachProviderSendInput & { body: string });
    return { providerName: this.name, providerMessageId: `<${input.deliveryId}@${DOMAIN}>`, acceptedAt: new Date() };
  }
}

describe('Campaign opens and PDF views', () => {
  const app = createApp();
  let managerCookie: string;
  let execCookie: string;
  let leadCounter = 0;
  const originalSecret = env.UNSUBSCRIBE_TOKEN_SECRET;
  const originalUrl = env.PUBLIC_API_URL;
  const setUrl = (url: string | undefined) => void ((env as { PUBLIC_API_URL?: string }).PUBLIC_API_URL = url);

  async function mkLead(country = 'BD') {
    leadCounter++;
    const lead = await prisma.lead.create({
      data: {
        organizationId: ORG_ID,
        name: `Cafe ${leadCounter} GmbH`,
        normalizedName: `cafe ${leadCounter} gmbh`,
        category: 'Restaurant',
        city: 'Berlin',
        country,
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
      .send({ name, allowedCountries: ['BD', 'DE'], dailyLimit: 60, steps, ...extra });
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

  function engine(clock: () => Date, online = true) {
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
      ...(online ? { linkTracking: { baseUrl: BASE, secret: deriveCampaignClickSecret(SECRET) } } : {})
    });
    const drain = async () => {
      while (queued.length) await sender.send(queued.shift()!);
    };
    return { scheduler, provider, drain };
  }


  async function cleanup() {
    await deleteUserDependentRows(prisma, ORG_ID);
    await prisma.emailCampaign.deleteMany({ where: { organizationId: ORG_ID } });
    await prisma.emailCampaignFile.deleteMany({ where: { organizationId: ORG_ID } });
    await prisma.lead.deleteMany({ where: { organizationId: ORG_ID } });
    await prisma.suppressionList.deleteMany({ where: { organizationId: ORG_ID } });
    await prisma.organization.deleteMany({ where: { id: ORG_ID } });
  }

  beforeAll(async () => {
    process.env.GEMINI_API_KEY = '';
    await ensureTestDatabase(prisma);
    (env as { UNSUBSCRIBE_TOKEN_SECRET?: string }).UNSUBSCRIBE_TOKEN_SECRET = SECRET;
    setUrl(BASE);
    await cleanup();
    await prisma.organization.create({ data: { id: ORG_ID, name: 'Answer Test GmbH', timezone: 'Europe/Berlin' } });
    const user = await prisma.user.create({
      data: {
        email: 'track-manager@leadmate.test',
        name: 'Report Manager',
        role: Role.SALES_MANAGER,
        organizationId: ORG_ID,
        isActive: true,
        passwordHash: await hashPassword('Campaign-Pass-1!')
      }
    });
    await prisma.session.create({
      data: { userId: user.id, tokenHash: hashSessionToken('track-manager'), expiresAt: new Date(Date.now() + 3600_000) }
    });
    const exec = await prisma.user.create({
      data: { email: 'track-exec@leadmate.test', name: 'Exec', role: Role.SALES_EXECUTIVE, organizationId: ORG_ID, isActive: true, passwordHash: 'x' }
    });
    await prisma.session.create({
      data: { userId: exec.id, tokenHash: hashSessionToken('track-exec'), expiresAt: new Date(Date.now() + 3600_000) }
    });
    execCookie = `${SESSION_COOKIE_NAME}=track-exec`;
    managerCookie = `${SESSION_COOKIE_NAME}=track-manager`;
  });

  afterAll(async () => {
    process.env.GEMINI_API_KEY = originalKey;
    setUrl(originalUrl);
    (env as { UNSUBSCRIBE_TOKEN_SECRET?: string }).UNSUBSCRIBE_TOKEN_SECRET = originalSecret;
    await cleanup();
  });

  const PDF = Buffer.from(`%PDF-1.4\n${'x'.repeat(300)}\n%%EOF\n`);
  const pdfSteps = [{ subjectTemplate: 'Prices', bodyTemplate: 'Hello,\n\nPDF: {{pdf_link}}\nhttps://shop.example/a\n\n{{sender_name}}' }];
  const get = (url: string, cookie = managerCookie) => request(app).get(url).set('Cookie', cookie);
  const upload = (body: Buffer, name = 'Price list.pdf', type = 'application/pdf') =>
    request(app).post('/api/v1/email-campaigns/files').query({ name }).set('Cookie', managerCookie).set('Content-Type', type).send(body);
  type Sent = { body: string; openPixelUrl?: string; deliveryId: string };
  const path = (url: string) => url.replace(BASE, '');

  it('counts opens and PDF views once per contact, not for Europe, and reports them', async () => {
    const file = (await upload(PDF)).body.data;
    const id = await runningCampaign('Tracked', [await mkLead('BD'), await mkLead('DE')], { steps: pdfSteps, fileId: file.id });
    const sentAt = new Date(WED_0930);
    const e = engine(() => sentAt);
    for (let i = 0; i < 90 && e.provider.sent.length < 2; i++) {
      sentAt.setTime(sentAt.getTime() + 60_000);
      await e.scheduler.tick();
      await e.drain();
    }
    const sent = e.provider.sent as unknown as Sent[];
    expect(sent).toHaveLength(2);
    // Only the contact outside Europe gets the invisible image.
    const pixels = sent.filter((m) => m.openPixelUrl);
    expect(pixels).toHaveLength(1);
    const recipient = await prisma.emailCampaignRecipient.findFirstOrThrow({ where: { campaignId: id, lead: { country: 'BD' } } });
    const message = await prisma.emailCampaignMessage.findFirstOrThrow({ where: { recipientId: recipient.id } });
    expect(pixels[0].deliveryId).toBe(message.id);
    // The stored text is what was approved; the PDF link is not counted as a normal link.
    expect(message.body).toContain('PDF: [PDF: Price list.pdf]');
    expect(await prisma.emailCampaignLink.findMany({ where: { messageId: message.id }, select: { url: true } })).toEqual([{ url: 'https://shop.example/a' }]);

    const pixel = path(pixels[0].openPixelUrl!);
    for (let i = 0; i < 2; i++) {
      const res = await request(app).get(pixel);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('image/gif');
      expect(res.headers['cache-control']).toContain('no-store');
    }
    await request(app).head(pixel);
    expect((await request(app).get(`${pixel.slice(0, -3)}abc`)).headers['content-type']).toBe('image/gif');

    const pdfUrl = path(/https:\S+\/api\/v1\/f\/\S+/.exec(pixels[0].body)![0]);
    const pdf = await request(app).get(pdfUrl);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['content-disposition']).toContain('inline; filename="Price list.pdf"');
    expect(Buffer.compare(pdf.body, PDF)).toBe(0);
    await request(app).head(pdfUrl);
    expect((await request(app).get(`${pdfUrl.slice(0, -3)}abc`)).status).toBe(404);
    // A token for the image does not open the PDF.
    expect((await request(app).get(pixel.replace('/o/', '/f/'))).status).toBe(404);

    expect(await prisma.emailCampaignMessage.findUniqueOrThrow({ where: { id: message.id } })).toMatchObject({ openCount: 2, fileViewCount: 1 });

    const { data } = (await get(`/api/v1/email-campaigns/${id}/report`)).body;
    expect(data).toMatchObject({ trackingReady: true, fileName: 'Price list.pdf', trackOpens: true });
    expect(data.totals).toMatchObject({ contacted: 2, openTracked: 1, opened: 1, clickTracked: 2, clicked: 0, pdfSent: 2, pdfViewed: 1 });
    expect(data.countries.find((c: { country: string }) => c.country === 'BD')).toMatchObject({ opened: 1, pdfViewed: 1 });
    expect(data.steps[0]).toMatchObject({ sent: 2, opened: 1, pdfViewed: 1 });
    const history = (await get(`/api/v1/email-campaigns/${id}/recipients/${recipient.id}/timeline`)).body.data;
    expect(history.events.map((x: { type: string }) => x.type)).toEqual(expect.arrayContaining(['OPENED', 'PDF_VIEWED']));
    const csv = (await get(`/api/v1/email-campaigns/${id}/report.csv`)).text;
    expect(csv.split('\r\n')[0]).toContain('Opens (approximate),First open (UTC),PDF views,First PDF view (UTC)');

    // All campaigns: the period decides by the time of sending.
    const now = new Date(sentAt.getTime() + 60_000);
    const results = await emailCampaignReportService.results(7, { organizationId: ORG_ID, userId: 'x' }, now);
    expect(results.current).toMatchObject({ sent: 2, openTracked: 1, opened: 1, clickTracked: 2, pdfSent: 2, pdfViewed: 1, replied: 0 });
    expect(results.previous.sent).toBe(0);
    const later = await emailCampaignReportService.results(7, { organizationId: ORG_ID, userId: 'x' }, new Date(now.getTime() + 7 * DAY));
    expect([later.current.sent, later.previous.sent]).toEqual([0, 2]);
    const other = await emailCampaignReportService.results(7, { organizationId: '7a1e0000-0000-4000-8000-00000000dead', userId: 'x' }, now);
    expect(other.current.sent).toBe(0);
  });

  it('checks uploads: real PDFs only, size, permission, own organization', async () => {
    expect((await upload(Buffer.from('<html>'.padEnd(400)))).status).toBe(422);
    expect((await upload(PDF, 'a.pdf', 'text/plain')).status).toBe(422);
    expect((await upload(Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024), PDF]))).status).toBe(413);
    const first = (await upload(PDF, 'Same.pdf')).body.data;
    expect((await upload(PDF, 'Same.pdf')).body.data.id).toBe(first.id);
    expect(await prisma.auditLog.count({ where: { organizationId: ORG_ID, action: 'email_campaign.file_uploaded', entityId: first.id } })).toBe(1);
    expect((await get(`/api/v1/email-campaigns/files/${first.id}`)).status).toBe(200);
    expect((await get(`/api/v1/email-campaigns/files/${first.id}`, execCookie)).status).toBe(403);
    expect((await get('/api/v1/email-campaigns/results?days=30', execCookie)).status).toBe(403);
    expect((await get('/api/v1/email-campaigns/results?days=31')).status).toBe(422);
    const unknown = await request(app)
      .post('/api/v1/email-campaigns')
      .set('Cookie', managerCookie)
      .send({ name: 'x', allowedCountries: ['BD'], steps: pdfSteps, fileId: '7a1e0000-0000-4000-8000-00000000beef' });
    expect(unknown.status).toBe(422);
  });

  it('does not send a PDF link that customers cannot open', async () => {
    const file = (await upload(PDF)).body.data;
    const leadId = await mkLead();
    // The API refuses the approval while the app has no public address.
    setUrl('http://localhost:4000');
    const created = await request(app).post('/api/v1/email-campaigns').set('Cookie', managerCookie).send({ name: 'Offline', allowedCountries: ['BD'], steps: pdfSteps, fileId: file.id });
    await request(app).post(`/api/v1/email-campaigns/${created.body.data.id}/recipients`).set('Cookie', managerCookie).send({ leadIds: [leadId] });
    const review = (await request(app).post(`/api/v1/email-campaigns/${created.body.data.id}/review`).set('Cookie', managerCookie)).body.data;
    expect(review.canApprove).toBe(false);
    expect(review.problems.join()).toContain('PUBLIC_API_URL');
    setUrl(BASE);

    // And the sender pauses when only its own address is missing; the contact stays due.
    const id = await runningCampaign('Offline sender', [await mkLead()], { steps: pdfSteps, fileId: file.id });
    const e = engine(() => WED_0930, false);
    await e.scheduler.tick();
    await e.drain();
    expect(e.provider.sent).toHaveLength(0);
    expect(await prisma.emailCampaign.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'PAUSED', pauseReason: expect.stringContaining('PDF link') });
    expect(await prisma.emailCampaignRecipient.findFirstOrThrow({ where: { campaignId: id } })).toMatchObject({ status: 'ACTIVE', currentStep: 0 });
  });

  it('sends no image when opens are switched off', async () => {
    await runningCampaign('No opens', [await mkLead()], { trackOpens: false });
    const e = engine(() => WED_0930);
    await e.scheduler.tick();
    await e.drain();
    expect((e.provider.sent as unknown as Sent[]).map((m) => m.openPixelUrl)).toEqual([undefined]);
  });
});

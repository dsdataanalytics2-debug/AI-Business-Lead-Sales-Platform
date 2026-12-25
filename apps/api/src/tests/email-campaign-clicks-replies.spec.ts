/**
 * M10 step D: tracked links (rewritten at send time, counted on click) and
 * replies (stored once, stop the follow-ups; automatic answers do not).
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

const ORG_ID = '7a1e0000-0000-4000-8000-0000000000d1';
const SECRET = 'click-test-secret-'.padEnd(48, 'x');
const BASE = 'https://app.leadatlas.test';
const DOMAIN = 'clicks.example';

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

describe('Email campaign clicks and replies (M10 step D)', () => {
  const app = createApp();
  let managerCookie: string;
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

  const tokenIn = (body: string) => body.split(`${BASE}/api/v1/c/`)[1].split(/[\s]/)[0].replace(/\.$/, '');

  async function cleanup() {
    await deleteUserDependentRows(prisma, ORG_ID);
    await prisma.emailCampaign.deleteMany({ where: { organizationId: ORG_ID } });
    await prisma.lead.deleteMany({ where: { organizationId: ORG_ID } });
    await prisma.organization.deleteMany({ where: { id: ORG_ID } });
  }

  beforeAll(async () => {
    await ensureTestDatabase(prisma);
    (env as { UNSUBSCRIBE_TOKEN_SECRET?: string }).UNSUBSCRIBE_TOKEN_SECRET = SECRET;
    await cleanup();
    await prisma.organization.create({ data: { id: ORG_ID, name: 'Click Test GmbH', timezone: 'Europe/Berlin' } });
    const user = await prisma.user.create({
      data: {
        email: 'clicks-manager@leadmate.test',
        name: 'Clicks Manager',
        role: Role.SALES_MANAGER,
        organizationId: ORG_ID,
        isActive: true,
        passwordHash: await hashPassword('Campaign-Pass-1!')
      }
    });
    await prisma.session.create({
      data: { userId: user.id, tokenHash: hashSessionToken('clicks-manager'), expiresAt: new Date(Date.now() + 3600_000) }
    });
    managerCookie = `${SESSION_COOKIE_NAME}=clicks-manager`;
  });

  afterAll(async () => {
    (env as { UNSUBSCRIBE_TOKEN_SECRET?: string }).UNSUBSCRIBE_TOKEN_SECRET = originalSecret;
    await cleanup();
  });

  it('sends tracked links, keeps the approved text, and counts clicks on the redirect', async () => {
    const id = await runningCampaign('Clicks', [await mkLead()]);
    const e = engine(() => WED_0930);
    expect((await e.scheduler.tick()).queued).toBe(1);
    await e.drain();

    const sentBody = e.provider.sent[0].body;
    expect(sentBody).not.toContain('demo.storemate.example');
    expect(sentBody).toContain(`${BASE}/api/v1/c/`);
    const message = await prisma.emailCampaignMessage.findFirstOrThrow({ where: { campaignId: id } });
    expect(message.body).toContain('https://demo.storemate.example/tour?ref=mail');

    const token = tokenIn(sentBody);
    const head = await request(app).head(`/api/v1/c/${token}`);
    expect(head.status).toBe(302);
    const click = await request(app).get(`/api/v1/c/${token}`);
    expect(click.status).toBe(302);
    expect(click.headers.location).toBe('https://demo.storemate.example/tour?ref=mail');
    expect(click.headers['cache-control']).toBe('no-store');
    expect(click.headers['referrer-policy']).toBe('no-referrer');
    await request(app).get(`/api/v1/c/${token}`);

    const recipient = await prisma.emailCampaignRecipient.findFirstOrThrow({ where: { campaignId: id } });
    expect(recipient.clickCount).toBe(2); // the HEAD request is not counted
    expect(recipient.firstClickedAt).not.toBeNull();
    const link = await prisma.emailCampaignLink.findFirstOrThrow({ where: { messageId: message.id } });
    expect(link).toMatchObject({ clickCount: 2, position: 0 });

    const dto = (await request(app).get(`/api/v1/email-campaigns/${id}`).set('Cookie', managerCookie)).body.data;
    expect(dto.sendStats).toMatchObject({ clickedContacts: 1, repliedContacts: 0 });
    expect(dto.trackClicks).toBe(true);
  });

  it('answers a forged or unknown token with 404 and never redirects', async () => {
    const [id, pos, sig] = ['3f2b8c1e-4a5d-4e6f-8a7b-9c0d1e2f3a4b', '0', 'A'.repeat(22)];
    const forged = await request(app).get(`/api/v1/c/${id}.${pos}.${sig}`);
    expect(forged.status).toBe(404);
    expect(forged.headers.location).toBeUndefined();
    expect((await request(app).get('/api/v1/c/https%3A%2F%2Fevil.example')).status).toBe(404);
  });

  it('does not rewrite links when the campaign has click tracking off', async () => {
    await runningCampaign('No clicks', [await mkLead()], { trackClicks: false });
    const e = engine(() => WED_0930);
    await e.scheduler.tick();
    await e.drain();
    const plain = e.provider.sent.find((s) => s.body.includes('demo.storemate.example'));
    expect(plain).toBeDefined();
    expect(plain!.body).not.toContain('/api/v1/c/');
  });

  it('a reply stops the follow-ups; an automatic answer is stored but does not', async () => {
    const [a, b] = [await mkLead(), await mkLead()];
    const id = await runningCampaign('Replies', [a, b]);
    let now = WED_0930;
    const e = engine(() => now);
    await e.scheduler.tick();
    await e.drain();
    const msgA = await prisma.emailCampaignMessage.findFirstOrThrow({ where: { campaignId: id, recipient: { leadId: a } } });
    const msgB = await prisma.emailCampaignMessage.findFirstOrThrow({ where: { campaignId: id, recipient: { leadId: b } } });

    const reply = (from: string, inReplyTo: string | null, extra: string[] = [], body = 'Yes, interested. Call me.') =>
      parseMailMessage(
        [
          `From: Owner <${from}>`,
          `Subject: Re: Hello`,
          `Message-ID: <r-${Math.random().toString(36).slice(2)}@customer.example>`,
          ...(inReplyTo ? [`In-Reply-To: ${inReplyTo}`] : []),
          `Date: ${at(now, 3600_000).toUTCString()}`,
          ...extra,
          '',
          body,
          '',
          '> Our demo: ...'
        ].join('\r\n')
      );

    // b is out of office: stored, flagged, follow-ups continue.
    const auto = await recordCampaignReply(
      reply(msgB.toEmail, `<${msgB.id}@${DOMAIN}>`, ['Auto-Submitted: auto-replied'], 'I am away until Monday.'),
      { ownDomain: DOMAIN, now: at(now, 2 * 3600_000) }
    );
    expect(auto).toEqual({ matched: true, created: true, stopped: false, optedOut: false });

    // a replies by header; the same email read again is not stored twice.
    const real = reply(msgA.toEmail, `<${msgA.id}@${DOMAIN}>`);
    expect(await recordCampaignReply(real, { ownDomain: DOMAIN, now: at(now, 2 * 3600_000) })).toEqual({ matched: true, created: true, stopped: true, optedOut: false });
    expect(await recordCampaignReply(real, { ownDomain: DOMAIN, now: at(now, 2 * 3600_000) })).toEqual({ matched: true, created: false, stopped: false, optedOut: false });

    const replies = await prisma.emailCampaignReply.findMany({ where: { campaignId: id }, orderBy: { isAutoReply: 'asc' } });
    expect(replies).toHaveLength(2);
    expect(replies[0]).toMatchObject({ fromEmail: msgA.toEmail, matchedBy: 'HEADER', isAutoReply: false, bodyText: 'Yes, interested. Call me.' });
    expect(replies[1]).toMatchObject({ isAutoReply: true });

    const ra = await prisma.emailCampaignRecipient.findFirstOrThrow({ where: { campaignId: id, leadId: a } });
    expect(ra).toMatchObject({ status: 'REPLIED', nextSendAt: null });
    expect(ra.repliedAt).not.toBeNull();

    now = at(WED_0930, 5 * DAY); // Monday: the follow-up is due
    await e.scheduler.tick(); // earlier test campaigns in this org are due too
    await e.drain();
    const followUps = await prisma.emailCampaignMessage.findMany({ where: { campaignId: id, stepNumber: 2 } });
    expect(followUps.map((m) => m.recipientId)).toEqual([msgB.recipientId]);

    const dto = (await request(app).get(`/api/v1/email-campaigns/${id}`).set('Cookie', managerCookie)).body.data;
    expect(dto.sendStats.repliedContacts).toBe(1);
    expect(dto.counts.byStatus.REPLIED).toBe(1);
  });

  it('matches a reply by the id Amazon SES put on the email, from another address', async () => {
    const id = await runningCampaign('SES id', [await mkLead()]);
    const e = engine(() => WED_0930);
    const sesId = '0102019a1b2c3d4e-0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0-000000';
    const send = e.provider.send.bind(e.provider);
    e.provider.send = async (input) => ({ ...(await send(input)), replacedMessageId: sesId });
    await e.scheduler.tick();
    await e.drain();
    const msg = await prisma.emailCampaignMessage.findFirstOrThrow({ where: { campaignId: id } });
    expect(msg.providerMessageId).toBe(sesId);

    const res = await recordCampaignReply(
      parseMailMessage(
        ['From: assistant@other.example', 'Subject: Re: Hello', 'Message-ID: <ses-reply@other.example>', `In-Reply-To: <${sesId}@eu-central-1.amazonses.com>`, '', 'Please call us.'].join('\r\n')
      ),
      { ownDomain: DOMAIN, now: at(WED_0930, DAY) }
    );
    expect(res).toEqual({ matched: true, created: true, stopped: true, optedOut: false });
    expect((await prisma.emailCampaignReply.findFirstOrThrow({ where: { campaignId: id } })).matchedBy).toBe('HEADER');
  });

  it('matches a reply without reply headers by the sender, and ignores strangers and our own mail', async () => {
    const lead = await mkLead();
    const id = await runningCampaign('Sender match', [lead]);
    const e = engine(() => WED_0930);
    await e.scheduler.tick();
    await e.drain();
    const msg = await prisma.emailCampaignMessage.findFirstOrThrow({ where: { campaignId: id } });
    const mail = (from: string) =>
      parseMailMessage([`From: ${from}`, 'Subject: question', `Message-ID: <q-${from}@x.example>`, '', 'How much is it?'].join('\r\n'));

    const res = await recordCampaignReply(mail(msg.toEmail.toUpperCase()), { ownDomain: DOMAIN, now: at(WED_0930, DAY) });
    expect(res).toMatchObject({ matched: true, stopped: true });
    expect((await prisma.emailCampaignReply.findFirstOrThrow({ where: { campaignId: id } })).matchedBy).toBe('SENDER');

    expect((await recordCampaignReply(mail('stranger@unknown.example'), { ownDomain: DOMAIN })).matched).toBe(false);
    expect((await recordCampaignReply(mail(`sales@${DOMAIN}`), { ownDomain: DOMAIN })).matched).toBe(false);
  });
});

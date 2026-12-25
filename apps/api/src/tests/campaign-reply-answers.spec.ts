/**
 * M10 step E: reply inbox, AI / manual drafts, approval of the exact text and
 * sending by the worker. A fake email provider records sends and AI is faked:
 * nothing leaves the machine.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import prisma, { Role } from '@leadmate/db';
import { ensureTestDatabase } from '@leadmate/db/test-guard';
import { OutreachChannel } from '@leadmate/shared';
import {
  applyCampaignEmailEvent,
  CampaignAnswerSender,
  CampaignMessageSender,
  CampaignScheduler,
  deriveCampaignClickSecret,
  OutreachDeliveryProviderError,
  OutreachProviderErrorCode,
  parseMailMessage,
  recordCampaignReply,
  type OutreachDeliveryProvider,
  type OutreachProviderSendInput
} from '@leadmate/core';
import { createApp } from '../app.js';
import { CampaignReplyService } from '../services/campaign-reply.service.js';
import { env } from '../config/env.js';
import { hashPassword, hashSessionToken } from '../lib/crypto.js';
import { SESSION_COOKIE_NAME } from '../services/session.service.js';
import { deleteUserDependentRows } from './helpers/user-dependent-cleanup.js';

const ORG_ID = '7a1e0000-0000-4000-8000-0000000000e1';
const SECRET = 'click-test-secret-'.padEnd(48, 'x');
const BASE = 'https://app.leadatlas.test';
const DOMAIN = 'answers.example';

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

describe('Campaign reply inbox and answers (M10 step E)', () => {
  const app = createApp();
  let managerCookie: string;
  let managerId: string;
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
        email: 'answers-manager@leadmate.test',
        name: 'Answers Manager',
        role: Role.SALES_MANAGER,
        organizationId: ORG_ID,
        isActive: true,
        passwordHash: await hashPassword('Campaign-Pass-1!')
      }
    });
    await prisma.session.create({
      data: { userId: user.id, tokenHash: hashSessionToken('answers-manager'), expiresAt: new Date(Date.now() + 3600_000) }
    });
    managerId = user.id;
    const exec = await prisma.user.create({
      data: { email: 'answers-exec@leadmate.test', name: 'Exec', role: Role.SALES_EXECUTIVE, organizationId: ORG_ID, isActive: true, passwordHash: 'x' }
    });
    await prisma.session.create({
      data: { userId: exec.id, tokenHash: hashSessionToken('answers-exec'), expiresAt: new Date(Date.now() + 3600_000) }
    });
    execCookie = `${SESSION_COOKIE_NAME}=answers-exec`;
    managerCookie = `${SESSION_COOKIE_NAME}=answers-manager`;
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

  it('lists the reply with its topic, drafts without AI, and refuses to approve the unfinished frame', async () => {
    const c = await repliedContact('Inbox', 'What is the price?');
    expect(c.reply).toMatchObject({ status: 'OPEN', classification: 'PRICE_REQUEST', referenceIds: [`<${c.msg.id}@${DOMAIN}>`] });
    expect((await request(app).get(c.url).set('Cookie', execCookie)).status).toBe(403);
    expect((await request(app).get(c.url)).status).toBe(401);

    const list = await get(`/api/v1/campaign-replies?campaignId=${c.campaignId}`);
    expect(list.body.data).toMatchObject({ total: 1, counts: { OPEN: 1 }, replies: [{ id: c.reply.id, snippet: 'What is the price?', answerStatus: null }] });

    const drafted = await post(`${c.url}/draft`);
    expect(drafted.body.data.answer).toMatchObject({ status: 'DRAFT', source: 'TEMPLATE', subject: 'Re: Hello', toEmail: c.msg.toEmail });
    expect(drafted.body.data.conversation.map((x: { kind: string }) => x.kind)).toEqual(['OUR_EMAIL', 'REPLY']);
    const { subject, body } = drafted.body.data.answer;
    const refused = await post(`${c.url}/answer/approve`, { confirm: true, subject, body });
    expect(refused.status).toBe(422);
    expect((await post(`${c.url}/answer/approve`, { subject, body: 'Hi' })).status).toBe(422); // no confirmation
  });

  it('sends only the approved text, once, in the same thread; then the reply is answered', async () => {
    const c = await repliedContact('Approve', 'Yes, interested. Call me.');
    const provider = new FakeEmailProvider();
    const sender = answerEngine(provider, () => at(WED_0930, 2 * 3600_000)); // after the reply

    // A draft alone is never sent.
    await request(app).put(`${c.url}/answer`).set('Cookie', managerCookie).send({ subject: 'Re: Hello', body: 'First idea' });
    expect(await sender.tick()).toEqual({ sent: 0, failed: 0, retry: 0 });

    const approved = await post(`${c.url}/answer/approve`, { confirm: true, subject: 'Re: Hello', body: 'We will call you on Friday.' });
    expect(approved.body.data.answer).toMatchObject({ status: 'APPROVED', source: 'PERSON', approvedByName: 'Answers Manager' });
    expect((await post(`${c.url}/answer/approve`, { confirm: true, subject: 'x', body: 'Other text' })).status).toBe(409);
    expect((await post(`${c.url}/close`, { confirm: true })).status).toBe(409);

    // Taken back before the worker picks it up: nothing goes out.
    expect((await post(`${c.url}/answer/withdraw`)).body.data.answer.status).toBe('DRAFT');
    expect((await sender.tick()).sent).toBe(0);
    await post(`${c.url}/answer/approve`, { confirm: true, subject: 'Re: Hello', body: 'We will call you on Friday.' });

    expect(await sender.tick()).toEqual({ sent: 1, failed: 0, retry: 0 });
    expect(await sender.tick()).toEqual({ sent: 0, failed: 0, retry: 0 });
    expect(provider.sent).toHaveLength(1);
    expect(provider.sent[0]).toMatchObject({
      recipientNormalized: c.msg.toEmail,
      body: 'We will call you on Friday.',
      inReplyTo: '<Approve@customer.example>',
      references: [`<${c.msg.id}@${DOMAIN}>`, '<Approve@customer.example>']
    });
    const detail = (await get(c.url)).body.data;
    expect(detail).toMatchObject({ status: 'ANSWERED', answer: { status: 'SENT' } });
    expect(detail.conversation.at(-1)).toMatchObject({ kind: 'OUR_ANSWER', body: 'We will call you on Friday.' });

    // They write back to our answer only: still the same contact and campaign.
    const again = await recordCampaignReply(
      parseMailMessage(`From: colleague@customer.example\r\nMessage-ID: <second@customer.example>\r\nIn-Reply-To: <${detail.answer.id}@${DOMAIN}>\r\n\r\nThanks!`),
      { ownDomain: DOMAIN }
    );
    expect(again).toMatchObject({ matched: true, created: true });
    expect(await prisma.emailCampaignReply.count({ where: { recipientId: c.reply.recipientId, matchedBy: 'HEADER' } })).toBe(2);

    // The answer bounces: it comes back to the list and the address is suppressed.
    const bounce = { messageId: detail.answer.id, type: 'BOUNCE' as const, suppressAddress: true, source: 'ses' };
    expect(await applyCampaignEmailEvent(bounce)).toMatchObject({ matched: true, changed: true });
    expect(await applyCampaignEmailEvent(bounce)).toMatchObject({ matched: true, changed: false });
    expect((await get(c.url)).body.data).toMatchObject({ status: 'OPEN', suppressed: true, answer: { status: 'FAILED' } });
  });

  it('a person who asks us to stop is suppressed at once; no draft, approval or send is possible', async () => {
    const c = await repliedContact('Opt out', 'Bitte keine weiteren E-Mails.');
    expect(c.result).toMatchObject({ created: true, stopped: true, optedOut: true });
    expect(c.reply).toMatchObject({ status: 'CLOSED', classification: 'UNSUBSCRIBE' });
    expect(await prisma.emailCampaignRecipient.findFirstOrThrow({ where: { campaignId: c.campaignId } })).toMatchObject({ status: 'UNSUBSCRIBED', nextSendAt: null });
    expect(await prisma.suppressionList.findFirst({ where: { organizationId: ORG_ID, normalizedValue: c.msg.toEmail } })).toMatchObject({ reason: 'OPT_OUT', channelScope: 'EMAIL' });
    for (const res of [
      await post(`${c.url}/draft`),
      await post(`${c.url}/answer/approve`, { confirm: true, subject: 'Re: Hello', body: 'Sorry to hear that' })
    ]) {
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('SUPPRESSED_CONTACT');
    }
  });

  it('re-checks suppression at send time; retries a temporary error; never retries an unclear one', async () => {
    const [late, flaky, unclear] = [
      await repliedContact('Late', 'Yes please'),
      await repliedContact('Flaky', 'Yes please'),
      await repliedContact('Unclear', 'Yes please')
    ];
    for (const c of [late, flaky, unclear]) {
      expect((await post(`${c.url}/answer/approve`, { confirm: true, subject: 'Re: Hello', body: 'Great!' })).status).toBe(200);
    }
    await prisma.suppressionList.create({
      data: { organizationId: ORG_ID, type: 'EMAIL', normalizedValue: late.msg.toEmail, reason: 'OPT_OUT', addedBy: 'test' }
    });
    const provider = new FakeEmailProvider();
    let calls = 0;
    provider.send = async (input) => {
      calls++;
      if (input.recipientNormalized === unclear.msg.toEmail) throw new Error('socket closed');
      if (calls <= 2) {
        throw new OutreachDeliveryProviderError({ code: OutreachProviderErrorCode.PROVIDER_UNAVAILABLE, safeMessage: 'down', retryable: true, providerName: 'FAKE_EMAIL' });
      }
      return FakeEmailProvider.prototype.send.call(provider, input);
    };
    let now = new Date();
    const sender = answerEngine(provider, () => now);
    expect(await sender.tick()).toEqual({ sent: 0, failed: 2, retry: 1 });
    expect((await get(late.url)).body.data.answer).toMatchObject({ status: 'FAILED', safeError: 'Not sent: this contact is on the suppression list' });
    expect((await get(unclear.url)).body.data.answer.status).toBe('FAILED');

    expect(await sender.tick()).toEqual({ sent: 0, failed: 0, retry: 0 }); // not due yet
    now = at(now, 16 * 60_000);
    expect(await sender.tick()).toEqual({ sent: 1, failed: 0, retry: 0 });
    expect(provider.sent.map((s) => s.recipientNormalized)).toEqual([flaky.msg.toEmail]);
  });

  it('uses AI with our facts only, flags what it did not know, and falls back when AI fails', async () => {
    const c = await repliedContact('AI', 'Was kostet das? Mail an chef@cafe.example');
    const ctx = { organizationId: ORG_ID, userId: managerId };
    const aiContext = async () => ({ apiKey: 'test-key', model: 'gemini-test', isEnabled: true });
    const prompts: string[] = [];
    const ai = new CampaignReplyService({
      aiContext,
      provider: {
        generateStructured: async (prompt, schema) => {
          prompts.push(prompt);
          return { data: schema.parse({ body: 'Gerne! Es kostet 99 EUR.', missingFacts: ['Preis'] }), model: 'gemini-test', usage: { inputTokens: 10, outputTokens: 5 } };
        }
      }
    });
    const drafted = await ai.generateDraft(c.reply.id, ctx);
    expect(prompts[0]).toContain('Was kostet das?');
    expect(prompts[0]).not.toContain('chef@cafe.example');
    expect(drafted.answer).toMatchObject({ source: 'AI', model: 'gemini-test', status: 'DRAFT' });
    expect(drafted.answer!.warnings).toEqual(['The AI had no information for: Preis', expect.stringContaining('99 EUR')]);
    expect(await prisma.usageLedger.count({ where: { organizationId: ORG_ID, operation: 'ai.campaign_reply_draft' } })).toBe(1);

    const broken = new CampaignReplyService({ aiContext, provider: { generateStructured: async () => Promise.reject(new Error('quota')) } });
    expect((await broken.generateDraft(c.reply.id, ctx)).answer).toMatchObject({ source: 'TEMPLATE', status: 'DRAFT' });
  });

  it('keeps automatic answers off the to-do list and other organizations out', async () => {
    const c = await repliedContact('Auto', 'I am on holiday. Do not email this address.', ['Auto-Submitted: auto-replied']);
    expect(c.reply).toMatchObject({ status: 'CLOSED', classification: null, isAutoReply: true });
    expect(await prisma.suppressionList.count({ where: { organizationId: ORG_ID, normalizedValue: c.msg.toEmail } })).toBe(0);
    expect((await post(`${c.url}/draft`)).status).toBe(409);

    const foreign = { organizationId: '00000000-0000-4000-8000-000000000000', userId: managerId };
    await expect(new CampaignReplyService().get(c.reply.id, foreign)).rejects.toThrow('Reply not found');
    await expect(new CampaignReplyService().withdraw(c.reply.id, foreign)).rejects.toThrow('Reply not found');
  });

  it('closes and reopens a reply that needs no answer', async () => {
    const c = await repliedContact('Close', 'Not interested, thanks.');
    expect(c.reply.classification).toBe('NOT_INTERESTED');
    expect((await post(`${c.url}/close`, { confirm: true })).body.data.status).toBe('CLOSED');
    expect((await post(`${c.url}/reopen`)).body.data.status).toBe('OPEN');
  });
});

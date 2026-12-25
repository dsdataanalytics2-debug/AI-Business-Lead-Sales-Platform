/**
 * M10 step C: start / pause / resume / cancel, the scheduler (window, pacing,
 * caps), the sender (send-time checks, errors), SES events over SNS and the
 * unsubscribe link. A fake email provider records sends: nothing leaves the machine.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import request from 'supertest';
import prisma, { Role } from '@leadmate/db';
import { ensureTestDatabase } from '@leadmate/db/test-guard';
import { OutreachChannel } from '@leadmate/shared';
import {
  CampaignMessageSender,
  CampaignScheduler,
  OutreachDeliveryProviderError,
  OutreachProviderErrorCode,
  markCampaignRecipientUnsubscribed,
  type OutreachDeliveryProvider,
  type OutreachProviderSendInput
} from '@leadmate/core';
import { createApp } from '../app.js';
import { createSesWebhookRouter, SES_WEBHOOK_PROVIDER } from '../routes/ses-webhook.routes.js';
import { hashPassword, hashSessionToken } from '../lib/crypto.js';
import { SESSION_COOKIE_NAME } from '../services/session.service.js';
import { deleteUserDependentRows } from './helpers/user-dependent-cleanup.js';

const ORG_ID = '7a1e0000-0000-4000-8000-0000000000b0';
const TOPIC = 'arn:aws:sns:eu-central-1:123456789012:leadatlas-ses-test';
const SNS_PREFIX = 'test-sns-m10c-';

const DAY = 24 * 3600 * 1000;
const at = (base: Date, ms: number) => new Date(base.getTime() + ms);
/**
 * A Wednesday at 08:30 UTC (09:30 in Berlin in winter, 10:30 in summer) at least a week
 * from now: contacts become due at the real time of start, so the test clock must be later.
 */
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
  sent: OutreachProviderSendInput[] = [];
  failWith: OutreachDeliveryProviderError | null = null;
  async send(input: OutreachProviderSendInput) {
    if (this.failWith) throw this.failWith;
    this.sent.push(input);
    return { providerName: this.name, providerMessageId: `<${input.deliveryId}@send.example>`, acceptedAt: new Date() };
  }
}

const providerError = (code: OutreachProviderErrorCode, safeMessage: string, retryable = false) =>
  new OutreachDeliveryProviderError({ code, safeMessage, retryable, providerName: 'FAKE_EMAIL' });

describe('Email campaign sending (M10 step C)', () => {
  const app = createApp();
  let managerCookie: string;
  let execCookie: string;
  let leadCounter = 0;

  async function mkUser(email: string, role: Role, token: string) {
    const user = await prisma.user.create({
      data: { email, name: email, role, organizationId: ORG_ID, isActive: true, passwordHash: await hashPassword('Campaign-Pass-1!') }
    });
    await prisma.session.create({ data: { userId: user.id, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 3600_000) } });
    return `${SESSION_COOKIE_NAME}=${token}`;
  }

  async function mkLead(data: { country?: string; email?: string | null } = {}) {
    leadCounter++;
    const lead = await prisma.lead.create({
      data: {
        organizationId: ORG_ID,
        name: `Shop ${leadCounter} GmbH`,
        normalizedName: `shop ${leadCounter} gmbh`,
        category: 'Restaurant',
        city: 'Berlin',
        country: data.country ?? 'DE',
        primaryEmail: data.email === undefined ? `owner${leadCounter}@shop${leadCounter}.example` : data.email,
        primarySource: 'MANUAL_ENTRY',
        lawfulBasis: 'LEGITIMATE_INTEREST'
      }
    });
    return lead.id;
  }

  const steps = [
    { subjectTemplate: 'Hello {{business_name}}', bodyTemplate: 'Hello {{business_name}} in {{city}}.\n\n{{sender_name}}' },
    { delayDays: 3, subjectTemplate: 'Re: Hello {{business_name}}', bodyTemplate: 'Just checking in.' }
  ];

  async function approvedCampaign(name: string, leadIds: string[], extra: Record<string, unknown> = {}): Promise<string> {
    const created = await request(app)
      .post('/api/v1/email-campaigns')
      .set('Cookie', managerCookie)
      .send({ name, allowedCountries: ['DE'], dailyLimit: 60, steps, ...extra });
    expect(created.status).toBe(201);
    const id = created.body.data.id;
    expect((await request(app).post(`/api/v1/email-campaigns/${id}/recipients`).set('Cookie', managerCookie).send({ leadIds })).status).toBe(200);
    const review = await request(app).post(`/api/v1/email-campaigns/${id}/review`).set('Cookie', managerCookie);
    expect(review.body.data.canApprove).toBe(true);
    const approved = await request(app)
      .post(`/api/v1/email-campaigns/${id}/approve`)
      .set('Cookie', managerCookie)
      .send({ confirm: true, reviewHash: review.body.data.reviewHash });
    expect(approved.body.data.status).toBe('APPROVED');
    return id;
  }

  async function start(id: string) {
    const res = await request(app).post(`/api/v1/email-campaigns/${id}/start`).set('Cookie', managerCookie).send({ confirm: true });
    expect(res.status).toBe(200);
    return res.body.data;
  }

  function engine(fromEmail: string, clock: () => Date, provider = new FakeEmailProvider()) {
    const queued: { id: string; attempt: number }[] = [];
    const scheduler = new CampaignScheduler({
      fromEmail,
      mailboxDailyLimit: 500,
      clock,
      enqueue: async (id, attempt) => void queued.push({ id, attempt })
    });
    const sender = new CampaignMessageSender({ provider, clock });
    const drain = async () => {
      const outcomes: string[] = [];
      while (queued.length) outcomes.push((await sender.send(queued.shift()!.id)).outcome);
      return outcomes;
    };
    return { scheduler, sender, provider, queued, drain };
  }

  async function cleanup() {
    await deleteUserDependentRows(prisma, ORG_ID);
    await prisma.emailCampaign.deleteMany({ where: { organizationId: ORG_ID } });
    await prisma.suppressionList.deleteMany({ where: { organizationId: ORG_ID } });
    await prisma.lead.deleteMany({ where: { organizationId: ORG_ID } });
    await prisma.outreachWebhookEvent.deleteMany({ where: { providerName: SES_WEBHOOK_PROVIDER, eventId: { startsWith: SNS_PREFIX } } });
    await prisma.organization.deleteMany({ where: { id: ORG_ID } });
  }

  beforeAll(async () => {
    await ensureTestDatabase(prisma);
    await cleanup();
    await prisma.organization.create({ data: { id: ORG_ID, name: 'Sender Test GmbH', timezone: 'Europe/Berlin' } });
    managerCookie = await mkUser('sending-manager@leadmate.test', Role.SALES_MANAGER, 'sending-manager');
    execCookie = await mkUser('sending-exec@leadmate.test', Role.SALES_EXECUTIVE, 'sending-exec');
  });

  afterAll(async () => {
    await cleanup();
  });

  it('starts only an approved campaign, by a manager who confirms; pause and resume are audited', async () => {
    const id = await approvedCampaign('Controls', [await mkLead(), await mkLead(), await mkLead({ country: 'US' })]);
    const url = `/api/v1/email-campaigns/${id}`;
    expect((await request(app).post(`${url}/start`).set('Cookie', execCookie).send({ confirm: true })).status).toBe(403);
    expect((await request(app).post(`${url}/pause`).set('Cookie', execCookie).send({})).status).toBe(403);
    expect((await request(app).post(`${url}/start`).set('Cookie', managerCookie).send({})).status).toBe(422);

    const running = await start(id);
    expect(running.status).toBe('RUNNING');
    expect(running.counts.byStatus).toMatchObject({ ACTIVE: 2, BLOCKED: 1 });
    expect((await request(app).post(`${url}/start`).set('Cookie', managerCookie).send({ confirm: true })).status).toBe(409);
    expect((await request(app).patch(url).set('Cookie', managerCookie).send({ dailyLimit: 10 })).status).toBe(409);

    const paused = await request(app).post(`${url}/pause`).set('Cookie', managerCookie).send({ reason: 'Checking the text' });
    expect(paused.body.data).toMatchObject({ status: 'PAUSED', pauseReason: 'Paused by a team member: Checking the text' });
    const resumed = await request(app).post(`${url}/resume`).set('Cookie', managerCookie).send({ confirm: true });
    expect(resumed.body.data).toMatchObject({ status: 'RUNNING', pauseReason: null });

    const actions = (await prisma.auditLog.findMany({ where: { organizationId: ORG_ID, entityId: id }, select: { action: true } })).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['email_campaign.started', 'email_campaign.paused', 'email_campaign.resumed']));

    const cancelled = await request(app).post(`${url}/cancel`).set('Cookie', managerCookie).send({ confirm: true });
    expect(cancelled.body.data.status).toBe('CANCELLED');
    expect(cancelled.body.data.counts.byStatus).toMatchObject({ CANCELLED: 2, BLOCKED: 1 });
  });

  it('sends the first email in the window, re-checks suppression, sends the follow-up after the delay, then completes', async () => {
    const [a, b, c] = [await mkLead(), await mkLead(), await mkLead({ email: 'later-optout@shop.example' })];
    const id = await approvedCampaign('Full run', [a, b, c]);
    await start(id);
    // c unsubscribes elsewhere after the campaign was approved and started.
    await prisma.suppressionList.create({
      data: { organizationId: ORG_ID, type: 'EMAIL', normalizedValue: 'later-optout@shop.example', reason: 'OPT_OUT', addedBy: 'test' }
    });

    let now = WED_0930;
    const e = engine('full-run@send.example', () => now);
    const tick1 = await e.scheduler.tick();
    expect(tick1.queued).toBe(3);
    expect((await e.scheduler.tick()).queued).toBe(0); // nothing is queued twice
    expect((await e.drain()).sort()).toEqual(['SENT', 'SENT', 'SKIPPED']);

    expect(e.provider.sent).toHaveLength(2);
    expect(e.provider.sent.map((s) => (s as { subject: string }).subject).sort()).toEqual([
      expect.stringMatching(/^Hello Shop \d+ GmbH$/),
      expect.stringMatching(/^Hello Shop \d+ GmbH$/)
    ]);
    expect((e.provider.sent[0] as { body: string }).body).toContain('in Berlin.\n\nSender Test GmbH');

    const ra = await prisma.emailCampaignRecipient.findFirstOrThrow({ where: { campaignId: id, leadId: a } });
    expect(ra).toMatchObject({ status: 'ACTIVE', currentStep: 1 });
    expect(ra.nextSendAt?.toISOString()).toBe(at(WED_0930, 3 * DAY).toISOString());
    const rc = await prisma.emailCampaignRecipient.findFirstOrThrow({ where: { campaignId: id, leadId: c } });
    expect(rc).toMatchObject({ status: 'SKIPPED', blockReason: 'SUPPRESSED' });

    now = at(WED_0930, DAY); // Thursday: follow-up not due yet
    expect((await e.scheduler.tick()).queued).toBe(0);
    now = at(WED_0930, 3 * DAY); // Saturday: due, but outside the sending days
    expect((await e.scheduler.tick()).queued).toBe(0);
    now = at(WED_0930, 5 * DAY); // Monday 09:30
    expect((await e.scheduler.tick()).queued).toBe(2);
    expect(await e.drain()).toEqual(['SENT', 'SENT']);
    expect(e.provider.sent.map((s) => (s as { subject: string }).subject).filter((s) => s.startsWith('Re:'))).toHaveLength(2);
    // Each follow-up joins the thread of the first email to the same contact.
    for (const followUp of e.provider.sent.slice(2)) {
      const first = e.provider.sent.slice(0, 2).find((s) => s.recipientNormalized === followUp.recipientNormalized)!;
      expect(first).not.toHaveProperty('inReplyTo');
      expect(followUp).toMatchObject({ inReplyTo: `<${first.deliveryId}@send.example>`, references: [`<${first.deliveryId}@send.example>`] });
    }

    const done = await prisma.emailCampaignRecipient.count({ where: { campaignId: id, status: 'COMPLETED', currentStep: 2 } });
    expect(done).toBe(2);
    expect((await e.scheduler.tick()).completedCampaigns).toBe(1);
    const campaign = await prisma.emailCampaign.findUniqueOrThrow({ where: { id } });
    expect(campaign.status).toBe('COMPLETED');

    const dto = (await request(app).get(`/api/v1/email-campaigns/${id}`).set('Cookie', managerCookie)).body.data;
    expect(dto.sendStats).toMatchObject({ sent: 4, skipped: 1, queued: 0 });
    // "Today" still counts after the campaign is complete (the test clock is ahead of the real one).
    expect(dto.sendStats.today).toBe(4);
  });

  it('stays inside the window and the daily limit, spread over the day', async () => {
    const id = await approvedCampaign('Paced', [await mkLead(), await mkLead(), await mkLead()], { dailyLimit: 2 });
    await start(id);
    let now = at(WED_0930, -150 * 60_000); // 06:00 UTC: before the window
    const e = engine('paced@send.example', () => now);
    expect((await e.scheduler.tick()).queued).toBe(0);
    now = WED_0930; // early in an 8-hour window: 1 of 2
    expect((await e.scheduler.tick()).queued).toBe(1);
    expect((await e.scheduler.tick()).queued).toBe(0);
    now = at(WED_0930, 6 * 3600_000); // 14:30 UTC, late in the window: the second one
    expect((await e.scheduler.tick()).queued).toBe(1);
    expect((await e.scheduler.tick()).queued).toBe(0); // daily limit reached
    await request(app).post(`/api/v1/email-campaigns/${id}/cancel`).set('Cookie', managerCookie).send({ confirm: true });
  });

  it('a rejected address bounces, is suppressed, and three bounces pause the campaign', async () => {
    const id = await approvedCampaign('Bounces', [await mkLead(), await mkLead(), await mkLead()]);
    await start(id);
    const e = engine('bounces@send.example', () => WED_0930);
    e.provider.failWith = providerError(OutreachProviderErrorCode.RECIPIENT_REJECTED, 'Recipient email address was rejected');
    await e.scheduler.tick();
    expect(await e.drain()).toEqual(['BOUNCED', 'BOUNCED', 'BOUNCED']);

    const recipients = await prisma.emailCampaignRecipient.findMany({ where: { campaignId: id }, select: { status: true, email: true } });
    expect(recipients.every((r) => r.status === 'BOUNCED')).toBe(true);
    const suppressed = await prisma.suppressionList.count({
      where: { organizationId: ORG_ID, reason: 'INVALID', normalizedValue: { in: recipients.map((r) => r.email!) } }
    });
    expect(suppressed).toBe(3);
    const campaign = await prisma.emailCampaign.findUniqueOrThrow({ where: { id } });
    expect(campaign.status).toBe('PAUSED');
    expect(campaign.pauseReason).toContain('3 of 3 emails bounced');
    expect(await prisma.auditLog.count({ where: { entityId: id, action: 'email_campaign.auto_paused', userId: null } })).toBe(1);
  });

  it('a failed mailbox login pauses the campaign and keeps the contact due; temporary errors retry later', async () => {
    const id = await approvedCampaign('Mailbox', [await mkLead()]);
    await start(id);
    let now = WED_0930;
    const e = engine('mailbox@send.example', () => now);

    e.provider.failWith = providerError(OutreachProviderErrorCode.PROVIDER_UNAVAILABLE, 'SMTP server could not be reached', true);
    await e.scheduler.tick();
    expect(await e.drain()).toEqual(['RETRY']);
    const msg = await prisma.emailCampaignMessage.findFirstOrThrow({ where: { campaignId: id } });
    expect(msg.status).toBe('RETRY');
    expect(msg.retryAt?.toISOString()).toBe(at(WED_0930, 15 * 60_000).toISOString());

    now = at(WED_0930, 16 * 60_000);
    const tick = await e.scheduler.tick();
    expect(tick.requeued).toBe(1);
    expect(e.queued[0]).toEqual({ id: msg.id, attempt: 1 });

    e.provider.failWith = providerError(OutreachProviderErrorCode.DELIVERY_FAILED, 'SMTP login failed: check the mailbox user and password');
    expect(await e.drain()).toEqual(['PAUSED']);
    expect(await prisma.emailCampaignMessage.count({ where: { campaignId: id } })).toBe(0);
    const recipient = await prisma.emailCampaignRecipient.findFirstOrThrow({ where: { campaignId: id } });
    expect(recipient.status).toBe('ACTIVE');
    expect(recipient.nextSendAt).not.toBeNull();
    const campaign = await prisma.emailCampaign.findUniqueOrThrow({ where: { id } });
    expect(campaign.status).toBe('PAUSED');
    expect(campaign.pauseReason).toContain('SMTP login failed');
    expect(e.provider.sent).toHaveLength(0);
  });

  it('a queued email of a paused campaign is given back, not sent', async () => {
    const id = await approvedCampaign('Paused queue', [await mkLead()]);
    await start(id);
    const e = engine('paused-queue@send.example', () => WED_0930);
    expect((await e.scheduler.tick()).queued).toBe(1);
    await request(app).post(`/api/v1/email-campaigns/${id}/pause`).set('Cookie', managerCookie).send({});
    expect(await e.drain()).toEqual(['NOT_RUNNING']);
    expect(e.provider.sent).toHaveLength(0);
    expect(await prisma.emailCampaignMessage.count({ where: { campaignId: id } })).toBe(0);
    const recipient = await prisma.emailCampaignRecipient.findFirstOrThrow({ where: { campaignId: id } });
    expect(recipient).toMatchObject({ status: 'ACTIVE', currentStep: 0 });
  });

  it('after approval, a check may block a contact but never unblock one', async () => {
    const noEmail = await mkLead({ email: null });
    const ok = await mkLead();
    const id = await approvedCampaign('Approved set', [noEmail, ok]);
    await prisma.lead.update({ where: { id: noEmail }, data: { primaryEmail: 'found-later@shop.example' } });
    await request(app).post(`/api/v1/email-campaigns/${id}/review`).set('Cookie', managerCookie);
    const r = await prisma.emailCampaignRecipient.findFirstOrThrow({ where: { campaignId: id, leadId: noEmail } });
    expect(r).toMatchObject({ status: 'BLOCKED', blockReason: 'NO_EMAIL' });
    const started = await start(id);
    expect(started.counts.byStatus).toMatchObject({ ACTIVE: 1, BLOCKED: 1 });
    await request(app).post(`/api/v1/email-campaigns/${id}/cancel`).set('Cookie', managerCookie).send({ confirm: true });
  });

  describe('SES events over SNS', () => {
    let messageId: string;
    let recipientEmail: string;
    const confirmed: string[] = [];
    const hook = express();
    hook.use(
      '/ses',
      createSesWebhookRouter({
        topicArn: TOPIC,
        verifier: { verify: async (env) => env.Signature === 'valid-signature' },
        confirmSubscription: async (url) => void confirmed.push(url)
      })
    );

    const sns = (MessageId: string, message: unknown, overrides: Record<string, string> = {}) =>
      JSON.stringify({
        Type: 'Notification',
        MessageId,
        TopicArn: TOPIC,
        Message: JSON.stringify(message),
        Timestamp: WED_0930.toISOString(),
        SignatureVersion: '2',
        Signature: 'valid-signature',
        SigningCertURL: 'https://sns.eu-central-1.amazonaws.com/SimpleNotificationService-x.pem',
        ...overrides
      });
    const post = (body: string) => request(hook).post('/ses').set('Content-Type', 'text/plain; charset=UTF-8').send(body);

    beforeAll(async () => {
      const id = await approvedCampaign('SES events', [await mkLead(), await mkLead()]);
      await start(id);
      const e = engine('ses@send.example', () => WED_0930);
      await e.scheduler.tick();
      await e.drain();
      const messages = await prisma.emailCampaignMessage.findMany({ where: { campaignId: id }, orderBy: { toEmail: 'asc' } });
      messageId = messages[0].id;
      recipientEmail = messages[0].toEmail;
      // The second email gets a delivery and then a complaint.
      expect(
        (await post(sns(`${SNS_PREFIX}delivery`, { eventType: 'Delivery', mail: { tags: { lm_id: [messages[1].id] } }, delivery: { timestamp: '2026-12-23T09:00:05Z' } }))).body.data
      ).toEqual({ matched: true });
      expect((await prisma.emailCampaignMessage.findUniqueOrThrow({ where: { id: messages[1].id } })).status).toBe('DELIVERED');
      await post(sns(`${SNS_PREFIX}complaint`, { eventType: 'Complaint', mail: { tags: { lm_id: [messages[1].id] } } }));
      expect((await prisma.emailCampaignRecipient.findUniqueOrThrow({ where: { id: messages[1].recipientId } })).status).toBe('COMPLAINED');
      expect(await prisma.suppressionList.count({ where: { organizationId: ORG_ID, normalizedValue: messages[1].toEmail, reason: 'COMPLAINT' } })).toBe(1);
    });

    it('rejects a bad signature or another topic and changes nothing', async () => {
      const bounce = { eventType: 'Bounce', bounce: { bounceType: 'Permanent' }, mail: { tags: { lm_id: [messageId] } } };
      expect((await post(sns(`${SNS_PREFIX}bad-sig`, bounce, { Signature: 'forged' }))).status).toBe(403);
      expect((await post(sns(`${SNS_PREFIX}bad-topic`, bounce, { TopicArn: 'arn:aws:sns:eu-central-1:999999999999:other' }))).status).toBe(403);
      expect((await post('{"hello":"world"}')).status).toBe(400);
      expect((await prisma.emailCampaignMessage.findUniqueOrThrow({ where: { id: messageId } })).status).toBe('SENT');
    });

    it('a permanent bounce marks the email and contact and suppresses the address, once', async () => {
      const bounce = {
        eventType: 'Bounce',
        bounce: { bounceType: 'Permanent', bouncedRecipients: [{ emailAddress: recipientEmail, status: '5.1.1' }] },
        mail: { tags: { lm_id: [messageId] } }
      };
      const first = await post(sns(`${SNS_PREFIX}bounce`, bounce));
      expect(first.body.data).toEqual({ matched: true });
      const message = await prisma.emailCampaignMessage.findUniqueOrThrow({ where: { id: messageId } });
      expect(message).toMatchObject({ status: 'BOUNCED', safeError: 'status 5.1.1' });
      expect((await prisma.emailCampaignRecipient.findUniqueOrThrow({ where: { id: message.recipientId } })).status).toBe('BOUNCED');
      expect(await prisma.suppressionList.count({ where: { organizationId: ORG_ID, normalizedValue: recipientEmail, reason: 'INVALID' } })).toBe(1);

      const again = await post(sns(`${SNS_PREFIX}bounce`, bounce));
      expect(again.body.data).toEqual({ duplicate: true });
    });

    it('confirms the subscription for the configured topic only', async () => {
      const body = (topic: string) =>
        JSON.stringify({
          Type: 'SubscriptionConfirmation',
          MessageId: `${SNS_PREFIX}sub`,
          TopicArn: topic,
          Message: 'You have chosen to subscribe',
          Timestamp: '2026-12-23T10:00:00.000Z',
          SignatureVersion: '2',
          Signature: 'valid-signature',
          SigningCertURL: 'https://sns.eu-central-1.amazonaws.com/SimpleNotificationService-x.pem',
          SubscribeURL: 'https://sns.eu-central-1.amazonaws.com/?Action=ConfirmSubscription&Token=t',
          Token: 't'
        });
      expect((await post(body('arn:aws:sns:eu-central-1:999999999999:other'))).status).toBe(403);
      expect(confirmed).toHaveLength(0);
      expect((await post(body(TOPIC))).body.data).toEqual({ confirmed: true });
      expect(confirmed).toEqual(['https://sns.eu-central-1.amazonaws.com/?Action=ConfirmSubscription&Token=t']);
    });

    it('is switched off when no topic is configured', async () => {
      const off = express();
      off.use('/ses', createSesWebhookRouter({ topicArn: '', verifier: { verify: async () => true } }));
      expect((await request(off).post('/ses').set('Content-Type', 'text/plain').send('{}')).status).toBe(503);
    });
  });

  it('the unsubscribe link of a campaign email marks the contact unsubscribed', async () => {
    const id = await approvedCampaign('Unsubscribe', [await mkLead()]);
    await start(id);
    const e = engine('unsub@send.example', () => WED_0930);
    await e.scheduler.tick();
    await e.drain();
    const message = await prisma.emailCampaignMessage.findFirstOrThrow({ where: { campaignId: id } });
    expect(await markCampaignRecipientUnsubscribed(message.id, 'ffffffff-0000-4000-8000-000000000000')).toBe(false); // other org
    expect(await markCampaignRecipientUnsubscribed(message.id, ORG_ID)).toBe(true);
    const recipient = await prisma.emailCampaignRecipient.findUniqueOrThrow({ where: { id: message.recipientId } });
    expect(recipient).toMatchObject({ status: 'UNSUBSCRIBED', nextSendAt: null });
    // No follow-up is ever scheduled for them.
    const later = engine('unsub@send.example', () => at(WED_0930, 7 * DAY));
    expect((await later.scheduler.tick()).queued).toBe(0);
  });
});

/**
 * Saved Excel lists (rows, bounces, sending again, export) and sending addresses
 * (admin only, tested before use, limits per address, pause when switched off).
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
  EmailSenderTester,
  OutreachDeliveryProviderError,
  OutreachProviderErrorCode,
  suppressEmailAddress,
  type EmailOutreachProviderSendInput,
  type OutreachDeliveryProvider,
  type OutreachProviderSendInput
} from '@leadmate/core';
import { createApp } from '../app.js';
import { hashPassword, hashSessionToken } from '../lib/crypto.js';
import { SESSION_COOKIE_NAME } from '../services/session.service.js';
import { deleteUserDependentRows } from './helpers/user-dependent-cleanup.js';

const ORG = '7a1e0000-0000-4000-8000-0000000000c1';
const OTHER_ORG = '7a1e0000-0000-4000-8000-0000000000c2';
const DAY = 24 * 3600_000;
/** Far enough ahead that the limits of the day are not shared with other test files. */
const NOW = (() => {
  const d = new Date(Date.now() + 60 * DAY);
  d.setUTCHours(12, 0, 0, 0);
  return d;
})();

class FakeProvider implements OutreachDeliveryProvider {
  readonly name = 'FAKE_EMAIL';
  readonly channel = OutreachChannel.EMAIL;
  sent: EmailOutreachProviderSendInput[] = [];
  failWith: Error | null = null;
  async send(input: OutreachProviderSendInput) {
    if (this.failWith) throw this.failWith;
    this.sent.push(input as EmailOutreachProviderSendInput);
    return { providerName: this.name, providerMessageId: `<${input.deliveryId}@fake.example>`, acceptedAt: NOW };
  }
}

describe('Saved lists and sending addresses', () => {
  const app = createApp();
  const cookies: Record<string, string> = {};

  async function mkUser(key: string, role: Role, organizationId = ORG) {
    const user = await prisma.user.create({
      data: { email: `lists-${key}@leadmate.test`, name: key, role, organizationId, isActive: true, passwordHash: await hashPassword('Lists-Pass-1!') }
    });
    await prisma.session.create({ data: { userId: user.id, tokenHash: hashSessionToken(`lists-${key}`), expiresAt: new Date(Date.now() + 3600_000) } });
    cookies[key] = `${SESSION_COOKIE_NAME}=lists-${key}`;
  }
  const call = (method: 'get' | 'post' | 'patch' | 'delete', url: string, as = 'manager', body?: object) => {
    const r = request(app)[method](`/api/v1${url}`).set('Cookie', cookies[as]);
    return body ? r.send(body) : r;
  };

  async function cleanup() {
    for (const id of [ORG, OTHER_ORG]) {
      await deleteUserDependentRows(prisma, id);
      await prisma.emailCampaign.deleteMany({ where: { organizationId: id } });
      await prisma.emailSender.deleteMany({ where: { organizationId: id } });
      await prisma.contactList.deleteMany({ where: { organizationId: id } });
      await prisma.suppressionList.deleteMany({ where: { organizationId: id } });
      await prisma.lead.deleteMany({ where: { organizationId: id } });
      await prisma.organization.deleteMany({ where: { id } });
    }
  }

  beforeAll(async () => {
    await ensureTestDatabase(prisma);
    await cleanup();
    await prisma.organization.createMany({ data: [{ id: ORG, name: 'Lists GmbH' }, { id: OTHER_ORG, name: 'Other' }] });
    await mkUser('admin', Role.ADMIN);
    await mkUser('manager', Role.SALES_MANAGER);
    await mkUser('exec', Role.SALES_EXECUTIVE);
    await mkUser('other', Role.ADMIN, OTHER_ORG);
  });
  afterAll(cleanup);

  const importRows = (savedList: object | undefined, csv: string, as = 'manager') =>
    call('post', '/leads/import', as, { csv, sourceNote: 'test', lawfulBasis: 'EXISTING_CUSTOMER', simpleList: true, dryRun: false, ...(savedList ? { savedList } : {}) });

  const csv = [
    'Company,Email,Country,Remark',
    'One,one@list-one.example,DE,=SUM(A1)',
    'Two,two@list-two.example,DE,second',
    'Bad,not-an-email,DE,',
    'Again,one@list-one.example,DE,twice',
    'Three,three@list-three.example,FR,third'
  ].join('\n');
  let listId: string;

  it('keeps every row of the file, also when a part is sent twice', async () => {
    const created = await call('post', '/contact-lists', 'manager', { name: 'Customers', fileName: 'c.xlsx', columns: ['Company', 'Email', 'Country', 'Remark'], lawfulBasis: 'EXISTING_CUSTOMER' });
    expect(created.status).toBe(201);
    listId = created.body.data.id;
    expect((await importRows({ id: listId, firstRow: 1 }, csv)).status).toBe(201);
    expect((await importRows({ id: listId, firstRow: 1 }, csv)).status).toBe(201);

    const { data } = (await call('get', `/contact-lists/${listId}`)).body;
    expect(data.counts).toEqual({ ACTIVE: 3, BOUNCED: 0, STOPPED: 0, SKIPPED: 2 });
    expect(data.entries.map((e: any) => [e.rowNumber, e.state, e.reason])).toEqual([
      [1, 'ACTIVE', null],
      [2, 'ACTIVE', null],
      [3, 'SKIPPED', 'INVALID_EMAIL'],
      [4, 'SKIPPED', 'DUPLICATE_IN_FILE'],
      [5, 'ACTIVE', null]
    ]);
    expect(data.entries[1].cells).toEqual(['Two', 'two@list-two.example', 'DE', 'second']);
  });

  it('is private to the organization and to people who run campaigns', async () => {
    expect((await call('get', '/contact-lists', 'exec')).status).toBe(403);
    expect((await importRows({ id: listId, firstRow: 1 }, csv, 'exec')).status).toBe(403);
    for (const url of [`/contact-lists/${listId}`, `/contact-lists/${listId}/sendable`, `/contact-lists/${listId}/export.csv`]) {
      expect((await call('get', url, 'other')).status).toBe(404);
    }
    expect((await importRows({ id: listId, firstRow: 50 }, csv, 'other')).status).toBe(404);
    expect((await call('delete', `/contact-lists/${listId}`, 'other')).status).toBe(404);
  });

  it('an address that bounces leaves every list, sending again and the download', async () => {
    const second = (await call('post', '/contact-lists', 'manager', { name: 'Copy', columns: ['Email'], lawfulBasis: 'CONSENT' })).body.data.id;
    await importRows({ id: second, firstRow: 1 }, 'Email,Country\ntwo@list-two.example,DE');
    await suppressEmailAddress(prisma, { organizationId: ORG, email: 'two@list-two.example', reason: 'INVALID', sourceNote: 'Campaign email bounced (status 5.1.1)', addedBy: 'test' });
    await suppressEmailAddress(prisma, { organizationId: ORG, email: 'three@list-three.example', reason: 'OPT_OUT', sourceNote: 'link', addedBy: 'test' });

    const lists = (await call('get', '/contact-lists')).body.data;
    expect(Object.fromEntries(lists.map((l: any) => [l.name, [l.rows, l.bounced]]))).toEqual({ Customers: [5, 1], Copy: [1, 1] });
    const bounced = (await call('get', `/contact-lists/${listId}?state=BOUNCED`)).body.data;
    expect(bounced.entries).toHaveLength(1);
    expect(bounced.entries[0]).toMatchObject({ email: 'two@list-two.example', detail: 'Campaign email bounced (status 5.1.1)' });
    expect(bounced.counts).toEqual({ ACTIVE: 1, BOUNCED: 1, STOPPED: 1, SKIPPED: 2 });

    const sendable = (await call('get', `/contact-lists/${listId}/sendable`)).body.data;
    expect(sendable).toMatchObject({ lawfulBasis: 'EXISTING_CUSTOMER', countries: [{ country: 'DE', contacts: 1 }], withoutName: 0 });
    expect(sendable.leadIds).toHaveLength(1);

    const file = await call('get', `/contact-lists/${listId}/export.csv`);
    expect(file.text).toBe("\uFEFFCompany,Email,Country,Remark\r\nOne,one@list-one.example,DE,'=SUM(A1)\r\n");
  });

  let senderId: string;
  it('only an admin adds an address, and only of an own domain', async () => {
    expect((await call('post', '/email-senders', 'manager', { email: 'sales@lists-own.example' })).status).toBe(403);
    expect((await call('post', '/email-senders', 'admin', { email: 'someone@gmail.com' })).status).toBe(422);
    const created = await call('post', '/email-senders', 'admin', { email: 'Sales@Lists-Own.example', displayName: 'Sales', dailyLimit: 1 });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ email: 'sales@lists-own.example', usable: false });
    senderId = created.body.data.id;
    expect((await call('post', '/email-senders', 'admin', { email: 'sales@lists-own.example' })).status).toBe(409);
    expect((await call('patch', `/email-senders/${senderId}`, 'other', { isActive: false })).status).toBe(404);
    expect((await call('get', '/email-senders', 'other')).body.data.senders).toEqual([]);
  });

  const campaign = (extra: object = {}) => ({
    name: 'From sales', allowedCountries: ['DE'], dailyLimit: 50, timezone: 'UTC', sendWindowStart: '00:00', sendWindowEnd: '23:59', sendDays: [0, 1, 2, 3, 4, 5, 6],
    steps: [{ subjectTemplate: 'Hello', bodyTemplate: 'Hello' }], senderId, ...extra
  });

  it('an address works only after its test email was accepted; the test goes to the admin', async () => {
    expect((await call('post', '/email-campaigns', 'manager', campaign())).status).toBe(422);
    const provider = new FakeProvider();
    const tester = new EmailSenderTester({ provider });
    await call('post', `/email-senders/${senderId}/test`, 'admin');
    provider.failWith = new OutreachDeliveryProviderError({ code: OutreachProviderErrorCode.CONTENT_REJECTED, safeMessage: 'refused', retryable: false, providerName: 'FAKE' });
    await tester.tick();
    expect((await call('get', '/email-senders')).body.data.senders[0]).toMatchObject({ testStatus: 'FAILED', testError: 'refused', usable: false });

    provider.failWith = null;
    await call('post', `/email-senders/${senderId}/test`, 'admin');
    await tester.tick();
    await tester.tick();
    expect(provider.sent).toHaveLength(1);
    expect(provider.sent[0]).toMatchObject({ recipientNormalized: 'lists-admin@leadmate.test', from: { email: 'sales@lists-own.example', name: 'Sales' } });
    expect((await call('get', '/email-senders')).body.data.senders[0]).toMatchObject({ testStatus: 'SENT', usable: true });
  });

  it('sends from the chosen address within its own limit, and stops when it is switched off', async () => {
    await importRows(undefined, 'Company,Email,Country\nFour,four@list-four.example,DE');
    const leads = await prisma.lead.findMany({ where: { organizationId: ORG, primaryEmail: { in: ['one@list-one.example', 'four@list-four.example'] } }, select: { id: true } });
    const created = await call('post', '/email-campaigns', 'manager', campaign());
    expect(created.body.data.sender).toMatchObject({ id: senderId, email: 'sales@lists-own.example' });
    const url = `/email-campaigns/${created.body.data.id}`;
    await call('post', `${url}/recipients`, 'manager', { leadIds: leads.map((l) => l.id) });
    const review = (await call('post', `${url}/review`)).body.data;
    expect(review).toMatchObject({ canApprove: true, counts: { ready: 2 } });
    // Another address after the review needs a new review.
    await call('patch', url, 'manager', { senderId: null });
    expect((await call('post', `${url}/approve`, 'manager', { confirm: true, reviewHash: review.reviewHash })).status).toBe(409);
    await call('patch', url, 'manager', { senderId });
    expect((await call('post', `${url}/approve`, 'manager', { confirm: true, reviewHash: review.reviewHash })).status).toBe(200);
    expect((await call('post', `${url}/start`, 'manager', { confirm: true })).status).toBe(200);

    const provider = new FakeProvider();
    const queued: string[] = [];
    let now = NOW;
    const scheduler = new CampaignScheduler({ fromEmail: 'main@lists-main.example', mailboxDailyLimit: 500, clock: () => now, enqueue: async (id) => void queued.push(id) });
    const sender = new CampaignMessageSender({ provider, clock: () => now });
    expect((await scheduler.tick()).queued).toBe(1); // the address allows 1 a day, 2 are due
    expect((await scheduler.tick()).queued).toBe(0);
    expect((await sender.send(queued[0])).outcome).toBe('SENT');
    expect(provider.sent[0].from).toEqual({ email: 'sales@lists-own.example', name: 'Sales' });
    expect(await prisma.emailCampaignMessage.count({ where: { organizationId: ORG, fromEmail: 'sales@lists-own.example' } })).toBe(1);

    now = new Date(NOW.getTime() + DAY);
    expect((await scheduler.tick()).queued).toBe(1);
    expect((await call('patch', `/email-senders/${senderId}`, 'admin', { isActive: false })).status).toBe(200);
    expect((await call('get', url)).body.data).toMatchObject({ status: 'PAUSED', pauseReason: expect.stringContaining('switched off') });
    expect((await sender.send(queued[1])).outcome).toBe('NOT_RUNNING');
    expect((await call('post', `${url}/resume`, 'manager', { confirm: true })).status).toBe(422);
    expect(provider.sent).toHaveLength(1);

    // The saved list shows who already got an email.
    const list = (await call('get', `/contact-lists/${listId}?state=ACTIVE`)).body.data;
    expect(list.entries).toHaveLength(1);
  });

  it('more addresses of one domain share its warm-up of 50 a day', async () => {
    await prisma.emailSender.create({ data: { organizationId: ORG, email: 'a@lists-warm.example', verifiedAt: new Date(), dailyLimit: 200 } });
    const second = await prisma.emailSender.create({ data: { organizationId: ORG, email: 'b@lists-warm.example', verifiedAt: new Date(), dailyLimit: 200 } });
    const lead = await prisma.lead.findFirstOrThrow({ where: { organizationId: ORG, primaryEmail: 'one@list-one.example' } });
    const day = new Date(NOW.getTime() + 3 * DAY);
    const make = (senderEmailId: string) =>
      prisma.emailCampaign.create({
        data: { organizationId: ORG, name: 'warm', status: 'RUNNING', startedAt: day, senderId: senderEmailId, timezone: 'UTC', sendWindowStart: '00:00', sendWindowEnd: '23:59', sendDays: [0, 1, 2, 3, 4, 5, 6], dailyLimit: 2000 }
      });
    const running = await make(second.id);
    await prisma.emailCampaignStep.create({ data: { organizationId: ORG, campaignId: running.id, stepNumber: 1, subjectTemplate: 's', bodyTemplate: 'b' } });
    await prisma.emailCampaignRecipient.create({ data: { organizationId: ORG, campaignId: running.id, leadId: lead.id, email: lead.primaryEmail, status: 'ACTIVE', nextSendAt: day } });
    // The first address used up the 50 of the domain today.
    const used = await prisma.emailCampaign.create({ data: { organizationId: ORG, name: 'used', status: 'COMPLETED' } });
    for (let i = 0; i < 50; i++) {
      const l = await prisma.lead.create({ data: { organizationId: ORG, name: `W${i}`, normalizedName: `w${i}`, category: 'x', city: '', country: 'DE', primarySource: 'MANUAL_ENTRY' } });
      const r = await prisma.emailCampaignRecipient.create({ data: { organizationId: ORG, campaignId: used.id, leadId: l.id, status: 'COMPLETED' } });
      await prisma.emailCampaignMessage.create({ data: { organizationId: ORG, campaignId: used.id, recipientId: r.id, stepNumber: 1, status: 'SENT', toEmail: 'x@x.example', fromEmail: 'a@lists-warm.example', queuedAt: day, sentAt: day } });
    }
    let now = day;
    const scheduler = new CampaignScheduler({ fromEmail: 'main@lists-main.example', mailboxDailyLimit: 500, clock: () => now, enqueue: async () => undefined });
    expect((await scheduler.tick()).queued).toBe(0);
    now = new Date(day.getTime() + DAY);
    expect((await scheduler.tick()).queued).toBe(1);
  });

  it('deleting a list keeps its contacts', async () => {
    expect((await call('patch', `/contact-lists/${listId}`, 'manager', { name: 'New name' })).status).toBe(200);
    expect((await call('delete', `/contact-lists/${listId}`)).status).toBe(200);
    expect((await call('get', `/contact-lists/${listId}`)).status).toBe(404);
    expect(await prisma.lead.count({ where: { organizationId: ORG, primaryEmail: 'one@list-one.example' } })).toBe(1);
  });
});

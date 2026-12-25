/**
 * M10 step B: /api/v1/email-campaigns — build, check, preview, review and approve.
 * Nothing in this flow sends email.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import prisma, { Role } from '@leadmate/db';
import { ensureTestDatabase } from '@leadmate/db/test-guard';
import { createApp } from '../app.js';
import { hashPassword, hashSessionToken } from '../lib/crypto.js';
import { SESSION_COOKIE_NAME } from '../services/session.service.js';
import { deleteUserDependentRows } from './helpers/user-dependent-cleanup.js';

const ORG_ID = '7a1e0000-0000-4000-8000-0000000000a8';
const OTHER_ORG_ID = '7a1e0000-0000-4000-8000-0000000000a9';

describe('Email campaign builder API', () => {
  const app = createApp();
  let managerCookie: string;
  let execCookie: string;
  let otherCookie: string;
  let managerId: string;
  let demoId: string;
  const leads: Record<string, string> = {};
  let otherOrgLeadId: string;
  let campaignId: string;

  async function mkUser(orgId: string, email: string, role: Role, token: string) {
    const user = await prisma.user.create({
      data: { email, name: email, role, organizationId: orgId, isActive: true, passwordHash: await hashPassword('Campaign-Pass-1!') }
    });
    await prisma.session.create({
      data: { userId: user.id, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 3600_000) }
    });
    return { id: user.id, cookie: `${SESSION_COOKIE_NAME}=${token}` };
  }

  async function mkLead(
    key: string,
    data: { country: string; email?: string | null; lawfulBasis?: 'UNKNOWN' | 'LEGITIMATE_INTEREST' | 'CONSENT'; city?: string },
    orgId = ORG_ID
  ) {
    const lead = await prisma.lead.create({
      data: {
        organizationId: orgId,
        name: `${key} GmbH`,
        normalizedName: `${key} gmbh`,
        category: 'Restaurant',
        city: data.city ?? 'Berlin',
        country: data.country,
        primaryEmail: data.email ?? null,
        primarySource: 'MANUAL_ENTRY',
        lawfulBasis: data.lawfulBasis ?? 'LEGITIMATE_INTEREST'
      }
    });
    return lead.id;
  }

  async function cleanup() {
    for (const org of [ORG_ID, OTHER_ORG_ID]) {
      await deleteUserDependentRows(prisma, org);
      await prisma.emailCampaign.deleteMany({ where: { organizationId: org } });
      await prisma.demoLibraryItem.deleteMany({ where: { organizationId: org } });
      await prisma.suppressionList.deleteMany({ where: { organizationId: org } });
      await prisma.lead.deleteMany({ where: { organizationId: org } });
      await prisma.organization.deleteMany({ where: { id: org } });
    }
  }

  beforeAll(async () => {
    await ensureTestDatabase(prisma);
    await cleanup();
    await prisma.organization.create({ data: { id: ORG_ID, name: 'LeadAtlas Test GmbH', timezone: 'Europe/Berlin' } });
    await prisma.organization.create({ data: { id: OTHER_ORG_ID, name: 'Other Org', timezone: 'Europe/Berlin' } });
    const manager = await mkUser(ORG_ID, 'campaign-manager@leadmate.test', Role.SALES_MANAGER, 'campaign-manager');
    const exec = await mkUser(ORG_ID, 'campaign-exec@leadmate.test', Role.SALES_EXECUTIVE, 'campaign-exec');
    const other = await mkUser(OTHER_ORG_ID, 'campaign-other@leadmate.test', Role.ADMIN, 'campaign-other');
    managerId = manager.id;
    managerCookie = manager.cookie;
    execCookie = exec.cookie;
    otherCookie = other.cookie;

    demoId = (
      await prisma.demoLibraryItem.create({
        data: { organizationId: ORG_ID, title: 'Restaurant demo', demoUrl: 'https://demo.example/restaurant', industries: ['restaurant'] }
      })
    ).id;

    leads.ready = await mkLead('ready', { country: 'DE', email: 'Hello@Ready.example' });
    leads.unknownBasis = await mkLead('unknown', { country: 'FR', email: 'hi@unknown.example', lawfulBasis: 'UNKNOWN' });
    leads.wrongCountry = await mkLead('us', { country: 'US', email: 'hi@us.example' });
    leads.noEmail = await mkLead('noemail', { country: 'DE', email: null });
    leads.suppressed = await mkLead('optout', { country: 'DE', email: 'optout@blocked.example' });
    leads.duplicate = await mkLead('dupe', { country: 'DE', email: 'hello@ready.example' });
    leads.noCity = await mkLead('nocity', { country: 'DE', email: 'hi@nocity.example', city: '' });
    otherOrgLeadId = await mkLead('foreign', { country: 'DE', email: 'x@foreign.example' }, OTHER_ORG_ID);

    await prisma.suppressionList.create({
      data: { organizationId: ORG_ID, type: 'EMAIL', normalizedValue: 'optout@blocked.example', reason: 'OPT_OUT', addedBy: managerId }
    });
  });

  afterAll(async () => {
    await cleanup();
  });

  const steps = [
    {
      subjectTemplate: 'A demo for {{business_name}}',
      bodyTemplate: 'Hello {{business_name}} in {{city}},\n\nSee {{demo_title}}: {{demo_link}}\n\n{{sender_name}}'
    },
    { delayDays: 3, subjectTemplate: 'Re: {{business_name}}', bodyTemplate: 'Just checking in.' }
  ];

  it('creates a campaign with two emails and an audit row', async () => {
    const res = await request(app)
      .post('/api/v1/email-campaigns')
      .set('Cookie', managerCookie)
      .send({ name: 'Germany restaurants', demoLibraryItemId: demoId, allowedCountries: ['de', 'FR'], dailyLimit: 60, steps });
    expect(res.status).toBe(201);
    const c = res.body.data;
    campaignId = c.id;
    expect(c.status).toBe('DRAFT');
    expect(c.allowedCountries).toEqual(['DE', 'FR']);
    expect(c.unknownBasisPolicy).toBe('BLOCK');
    expect(c.steps.map((s: any) => [s.stepNumber, s.delayDays])).toEqual([
      [1, 0],
      [2, 3]
    ]);
    expect(await prisma.auditLog.count({ where: { organizationId: ORG_ID, action: 'email_campaign.created', entityId: c.id } })).toBe(1);
  });

  it('rejects unknown variables, follow-ups without delay, and other organizations\' demos', async () => {
    const bad = await request(app)
      .post('/api/v1/email-campaigns')
      .set('Cookie', managerCookie)
      .send({ name: 'Bad', allowedCountries: ['DE'], steps: [{ subjectTemplate: 'Hi {{first_name}}', bodyTemplate: 'x' }] });
    expect(bad.status).toBe(422);
    expect(bad.body.error.message).toContain('{{first_name}}');

    const noDelay = await request(app)
      .post('/api/v1/email-campaigns')
      .set('Cookie', managerCookie)
      .send({ name: 'Bad', allowedCountries: ['DE'], steps: [steps[0], { ...steps[1], delayDays: 0 }] });
    expect(noDelay.status).toBe(422);

    const foreignDemo = await prisma.demoLibraryItem.create({
      data: { organizationId: OTHER_ORG_ID, title: 'Foreign', demoUrl: 'https://foreign.example' }
    });
    const cross = await request(app)
      .post('/api/v1/email-campaigns')
      .set('Cookie', managerCookie)
      .send({ name: 'Cross', allowedCountries: ['DE'], demoLibraryItemId: foreignDemo.id, steps: [steps[0]] });
    expect(cross.status).toBe(422);
  });

  it('keeps campaigns away from sales executives and other organizations', async () => {
    expect((await request(app).get('/api/v1/email-campaigns').set('Cookie', execCookie)).status).toBe(403);
    expect((await request(app).get(`/api/v1/email-campaigns/${campaignId}`).set('Cookie', otherCookie)).status).toBe(404);
    const otherList = await request(app).get('/api/v1/email-campaigns').set('Cookie', otherCookie);
    expect(otherList.body.data).toHaveLength(0);
  });

  it('adds contacts and blocks each one for the right reason', async () => {
    const res = await request(app)
      .post(`/api/v1/email-campaigns/${campaignId}/recipients`)
      .set('Cookie', managerCookie)
      .send({ leadIds: [...Object.values(leads), otherOrgLeadId, leads.ready] });
    expect(res.status).toBe(200);
    expect(res.body.data.added).toBe(7);
    expect(res.body.data.notFound).toBe(1);

    const list = await request(app).get(`/api/v1/email-campaigns/${campaignId}/recipients?limit=200`).set('Cookie', managerCookie);
    const byLead = new Map(list.body.data.map((r: any) => [r.leadId, r]));
    const reasonOf = (key: string) => (byLead.get(leads[key]) as any)?.blockReason ?? null;
    expect((byLead.get(leads.ready) as any).status).toBe('READY');
    expect((byLead.get(leads.ready) as any).email).toBe('hello@ready.example');
    expect(reasonOf('unknownBasis')).toBe('LAWFUL_BASIS_UNKNOWN');
    expect(reasonOf('wrongCountry')).toBe('COUNTRY_NOT_ALLOWED');
    expect(reasonOf('noEmail')).toBe('NO_EMAIL');
    expect(reasonOf('suppressed')).toBe('SUPPRESSED');
    expect(reasonOf('duplicate')).toBe('DUPLICATE_EMAIL');
    expect(reasonOf('noCity')).toBe('MISSING_FIELD');
    expect(res.body.data.campaign.counts).toMatchObject({ total: 7, ready: 1, blocked: 6 });
  });

  it('previews the real emails for one contact', async () => {
    const list = await request(app).get(`/api/v1/email-campaigns/${campaignId}/recipients?status=READY`).set('Cookie', managerCookie);
    const recipient = list.body.data[0];
    const res = await request(app)
      .get(`/api/v1/email-campaigns/${campaignId}/recipients/${recipient.id}/preview`)
      .set('Cookie', managerCookie);
    expect(res.status).toBe(200);
    expect(res.body.data.emails[0].subject).toBe('A demo for ready GmbH');
    expect(res.body.data.emails[0].body).toBe(
      'Hello ready GmbH in Berlin,\n\nSee Restaurant demo: https://demo.example/restaurant\n\nLeadAtlas Test GmbH'
    );
    expect(res.body.data.emails[1]).toMatchObject({ stepNumber: 2, delayDays: 3, subject: 'Re: ready GmbH' });
    expect(res.body.data.footerPreview).toContain('unsubscribe');
  });

  it('re-checks contacts when the settings change', async () => {
    const res = await request(app)
      .patch(`/api/v1/email-campaigns/${campaignId}`)
      .set('Cookie', managerCookie)
      .send({ unknownBasisPolicy: 'TREAT_AS_LEGITIMATE_INTEREST' });
    expect(res.status).toBe(200);
    expect(res.body.data.counts.ready).toBe(2);
  });

  it('approves only with the reviewed hash and confirmation', async () => {
    const review = await request(app).post(`/api/v1/email-campaigns/${campaignId}/review`).set('Cookie', managerCookie);
    expect(review.status).toBe(200);
    expect(review.body.data.canApprove).toBe(true);
    const reviewHash = review.body.data.reviewHash;

    const noConfirm = await request(app)
      .post(`/api/v1/email-campaigns/${campaignId}/approve`)
      .set('Cookie', managerCookie)
      .send({ confirm: false, reviewHash });
    expect(noConfirm.status).toBe(422);

    const stale = await request(app)
      .post(`/api/v1/email-campaigns/${campaignId}/approve`)
      .set('Cookie', managerCookie)
      .send({ confirm: true, reviewHash: 'a'.repeat(64) });
    expect(stale.status).toBe(409);

    const ok = await request(app)
      .post(`/api/v1/email-campaigns/${campaignId}/approve`)
      .set('Cookie', managerCookie)
      .send({ confirm: true, reviewHash });
    expect(ok.status).toBe(200);
    expect(ok.body.data.status).toBe('APPROVED');
    expect(ok.body.data.approvedByName).toBe('campaign-manager@leadmate.test');
    const audit = await prisma.auditLog.findFirst({ where: { organizationId: ORG_ID, action: 'email_campaign.approved', entityId: campaignId } });
    expect((audit?.after as any)?.approvalHash).toBe(reviewHash);
  });

  it('sends the campaign back to DRAFT when anything changes after approval', async () => {
    const res = await request(app)
      .patch(`/api/v1/email-campaigns/${campaignId}`)
      .set('Cookie', managerCookie)
      .send({ steps: [{ ...steps[0], bodyTemplate: 'Changed text for {{business_name}}' }] });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('DRAFT');
    expect(res.body.data.approvedAt).toBeNull();
    expect(res.body.data.steps).toHaveLength(1);
  });

  it('refuses approval when no contact is ready, and edits of a running campaign', async () => {
    const empty = await request(app)
      .post('/api/v1/email-campaigns')
      .set('Cookie', managerCookie)
      .send({ name: 'Empty', allowedCountries: ['DE'], steps: [steps[1]] });
    const review = await request(app).post(`/api/v1/email-campaigns/${empty.body.data.id}/review`).set('Cookie', managerCookie);
    expect(review.body.data.canApprove).toBe(false);
    expect(review.body.data.problems).toContain('No contact is ready to receive this campaign');

    await prisma.emailCampaign.update({ where: { id: empty.body.data.id }, data: { status: 'RUNNING' } });
    const edit = await request(app)
      .patch(`/api/v1/email-campaigns/${empty.body.data.id}`)
      .set('Cookie', managerCookie)
      .send({ name: 'Renamed' });
    expect(edit.status).toBe(409);
  });

  it('removing a contact clears the duplicate block on the other one', async () => {
    const list = await request(app).get(`/api/v1/email-campaigns/${campaignId}/recipients?limit=200`).set('Cookie', managerCookie);
    const first = list.body.data.find((r: any) => r.leadId === leads.ready);
    const res = await request(app).delete(`/api/v1/email-campaigns/${campaignId}/recipients/${first.id}`).set('Cookie', managerCookie);
    expect(res.status).toBe(200);
    const after = await request(app).get(`/api/v1/email-campaigns/${campaignId}/recipients?limit=200`).set('Cookie', managerCookie);
    expect(after.body.data.find((r: any) => r.leadId === leads.duplicate).status).toBe('READY');
  });
});

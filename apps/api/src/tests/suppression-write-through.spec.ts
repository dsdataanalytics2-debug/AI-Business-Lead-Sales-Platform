/**
 * Regression: sales-mission opt-outs must block lead outreach.
 *
 * Before this fix, opt-outs were written only to `suppression_records`, while both
 * outreach send gates (API Gate A, worker Gate B) read `suppression_lists`, so an
 * unsubscribed contact could still be messaged. These tests drive the real gates.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import prisma from '@leadmate/db';
import { ensureTestDatabase } from '@leadmate/db/test-guard';
import {
  OutreachDeliveryService,
  WorkerDeliveryExecutor,
  normalizePhone,
  buildSuppressionListEntries,
  isSharedPlatformDomain
} from '@leadmate/core';
import { OutreachChannel, OutreachErrorCode } from '@leadmate/shared';
import { suppressionService } from '../services/suppression.service.js';

const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
let orgA: { id: string };
let orgB: { id: string };
let userA: { id: string };

const gateA = new OutreachDeliveryService({ prisma }) as any;
const gateB = new WorkerDeliveryExecutor({ prisma }) as any;
const now = () => new Date();
const phoneKey = (raw: string) => normalizePhone(raw).normalizedValue as string;

async function cleanupOrg(organizationId: string) {
  await prisma.auditLog.deleteMany({ where: { organizationId } });
  await prisma.suppressionList.deleteMany({ where: { organizationId } });
  await prisma.suppressionRecord.deleteMany({ where: { organizationId } });
  await prisma.user.deleteMany({ where: { organizationId } });
  await prisma.organization.deleteMany({ where: { id: organizationId } });
}

describe('buildSuppressionListEntries (pure)', () => {
  it('normalizes phone and email the same way the send gates do', () => {
    const entries = buildSuppressionListEntries({ phone: '+880 1712-345678', email: ' Owner@Shop.COM.bd ' });
    expect(entries).toEqual([
      { type: 'PHONE', normalizedValue: phoneKey('01712345678') },
      { type: 'EMAIL', normalizedValue: 'owner@shop.com.bd' }
    ]);
  });

  it('never suppresses shared platform domains, but does suppress a business domain', () => {
    expect(buildSuppressionListEntries({ domain: 'https://www.facebook.com/shopx' })).toEqual([]);
    expect(buildSuppressionListEntries({ domain: 'gmail.com' })).toEqual([]);
    expect(buildSuppressionListEntries({ domain: 'https://www.shop-x.com.bd/about' })).toEqual([
      { type: 'DOMAIN', normalizedValue: 'shop-x.com.bd' }
    ]);
    expect(isSharedPlatformDomain('m.facebook.com')).toBe(true);
    expect(isSharedPlatformDomain('notfacebook.com')).toBe(false);
  });

  it('skips invalid values instead of guessing', () => {
    expect(buildSuppressionListEntries({ phone: 'abc', email: 'not-an-email', domain: 'localhost' })).toEqual([]);
  });
});

describe('Suppression write-through blocks outreach send gates', () => {
  beforeAll(async () => {
    await ensureTestDatabase(prisma);
    orgA = await prisma.organization.create({ data: { name: `Suppression Org A ${runId}` } });
    orgB = await prisma.organization.create({ data: { name: `Suppression Org B ${runId}` } });
    userA = await prisma.user.create({
      data: {
        organizationId: orgA.id,
        email: `suppression-a-${runId}@leadmate.test`,
        passwordHash: 'not-used',
        name: 'Suppression Admin',
        role: 'ADMIN'
      }
    });
  });

  afterAll(async () => {
    if (orgA) await cleanupOrg(orgA.id);
    if (orgB) await cleanupOrg(orgB.id);
  });

  it('an inbound-reply opt-out blocks WhatsApp at Gate A and Gate B', async () => {
    await suppressionService.createSuppression(
      { phone: '01712345678', reason: 'UNSUBSCRIBE', source: 'INBOUND_REPLY' } as any,
      { organizationId: orgA.id, userId: userA.id }
    );

    const recipient = phoneKey('+8801712345678');
    await expect(gateA.checkSuppressionGateA(orgA.id, OutreachChannel.WHATSAPP, recipient, now())).rejects.toMatchObject({
      code: OutreachErrorCode.OUTREACH_RECIPIENT_SUPPRESSED
    });
    await expect(gateB.checkSuppressionGateB(orgA.id, OutreachChannel.WHATSAPP, recipient, now())).resolves.toBe(true);
  });

  it('an email opt-out and a business-domain opt-out block email at both gates', async () => {
    await suppressionService.createSuppression(
      { email: 'Owner@Shop.com.bd', domain: 'https://shop-x.com.bd', reason: 'MANUAL_OPTOUT', source: 'MANUAL_OPERATOR' } as any,
      { organizationId: orgA.id, userId: userA.id }
    );

    for (const recipient of ['owner@shop.com.bd', 'sales@shop-x.com.bd']) {
      await expect(gateA.checkSuppressionGateA(orgA.id, OutreachChannel.EMAIL, recipient, now())).rejects.toMatchObject({
        code: OutreachErrorCode.OUTREACH_RECIPIENT_SUPPRESSED
      });
      await expect(gateB.checkSuppressionGateB(orgA.id, OutreachChannel.EMAIL, recipient, now())).resolves.toBe(true);
    }
  });

  it('a Facebook page opt-out does not block every other business on Facebook', async () => {
    await suppressionService.createSuppression(
      { domain: 'https://facebook.com/some-shop', reason: 'UNSUBSCRIBE', source: 'INBOUND_REPLY' } as any,
      { organizationId: orgA.id, userId: userA.id }
    );
    const domainRows = await prisma.suppressionList.findMany({
      where: { organizationId: orgA.id, type: 'DOMAIN', normalizedValue: 'facebook.com' }
    });
    expect(domainRows).toHaveLength(0);
  });

  it('stays tenant-scoped: another organization is not blocked', async () => {
    await expect(
      gateA.checkSuppressionGateA(orgB.id, OutreachChannel.WHATSAPP, phoneKey('01712345678'), now())
    ).resolves.toBeUndefined();
    await expect(gateB.checkSuppressionGateB(orgB.id, OutreachChannel.EMAIL, 'owner@shop.com.bd', now())).resolves.toBe(false);
  });

  it('writes an audit log without the suppressed contact values', async () => {
    const logs = await prisma.auditLog.findMany({ where: { organizationId: orgA.id, action: 'suppression.added' } });
    expect(logs.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(logs.map((l) => l.after))).not.toContain('owner@shop.com.bd');
  });

  it('is idempotent when the same contact opts out twice', async () => {
    await suppressionService.createSuppression(
      { phone: '017 1234 5678', reason: 'UNSUBSCRIBE', source: 'INBOUND_REPLY' } as any,
      { organizationId: orgA.id, userId: userA.id }
    );
    const rows = await prisma.suppressionList.findMany({
      where: { organizationId: orgA.id, type: 'PHONE', normalizedValue: phoneKey('01712345678') }
    });
    expect(rows).toHaveLength(1);
  });

  it('backfills opt-outs recorded before the write-through, and re-running adds nothing', async () => {
    await prisma.suppressionRecord.create({
      data: { organizationId: orgB.id, reason: 'UNSUBSCRIBE', source: 'INBOUND_REPLY', phone: '01812345678' }
    });
    const recipient = phoneKey('01812345678');
    await expect(gateB.checkSuppressionGateB(orgB.id, OutreachChannel.WHATSAPP, recipient, now())).resolves.toBe(false);

    const first = await suppressionService.backfillSuppressionList({ organizationId: orgB.id });
    expect(first).toEqual({ recordsScanned: 1, entriesCreated: 1 });
    await expect(gateB.checkSuppressionGateB(orgB.id, OutreachChannel.WHATSAPP, recipient, now())).resolves.toBe(true);

    const second = await suppressionService.backfillSuppressionList({ organizationId: orgB.id });
    expect(second).toEqual({ recordsScanned: 1, entriesCreated: 0 });
  });
});

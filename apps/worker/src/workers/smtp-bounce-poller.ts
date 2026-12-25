/**
 * Reads the mailbox over IMAP (read-only). Bounce reports mark the matching
 * outreach deliveries / campaign emails FAILED or BOUNCED; replies to campaign
 * emails are stored and stop that contact's follow-ups (M10 step D). Hard address failures
 * (5.1.x, 5.2.1) also put the address on the SuppressionList so it is never
 * emailed again.
 *
 * - The mailbox is opened read-only: no message is moved, deleted or flagged.
 * - Only messages from the last few days are read; replays are harmless
 *   because the event processor de-duplicates by bounce Message-ID.
 * - A Redis lock keeps two worker processes from polling at the same time.
 */
import { ImapFlow } from 'imapflow';
import type { Redis } from 'ioredis';
import defaultPrisma, { type PrismaClient } from '@leadmate/db';
import {
  OutreachWebhookEventProcessor,
  parseBounceMessage,
  bounceToOutreachEvent,
  applyCampaignEmailEvent,
  campaignMessageIdFromHeader,
  parseMailMessage,
  recordCampaignReply
} from '@leadmate/core';
import { logger } from '../config/logger.js';

const LOOKBACK_DAYS = 3;
const MAX_MESSAGES_PER_POLL = 500;
const BOUNCE_SUPPRESSION_ADDED_BY = 'smtp-bounce';

export interface BounceProcessingSummary {
  scanned: number;
  bounces: number;
  failedDeliveries: number;
  suppressed: number;
  /** Campaign emails (M10) marked bounced. */
  campaignBounces: number;
  /** New replies to campaign emails (M10 step D), automatic answers included. */
  campaignReplies: number;
  /** Contacts whose follow-ups stopped because they replied. */
  repliesStoppedFollowUps: number;
  /** People who asked in a reply to receive no more email (step E). */
  replyOptOuts: number;
}

/** True for statuses that mean the address itself is bad. */
export function isAddressFailure(status: string | null): boolean {
  return !!status && (/^5\.1\.\d+$/.test(status) || status === '5.2.1');
}

export async function processBounceSources(
  sources: Iterable<string> | AsyncIterable<string>,
  deps: { ownDomain: string; prisma?: PrismaClient; processor?: OutreachWebhookEventProcessor; recordReplies?: boolean }
): Promise<BounceProcessingSummary> {
  const prisma = deps.prisma ?? defaultPrisma;
  const processor = deps.processor ?? new OutreachWebhookEventProcessor({ prisma });
  const summary: BounceProcessingSummary = {
    scanned: 0,
    bounces: 0,
    failedDeliveries: 0,
    suppressed: 0,
    campaignBounces: 0,
    campaignReplies: 0,
    repliesStoppedFollowUps: 0,
    replyOptOuts: 0
  };

  for await (const source of sources) {
    summary.scanned++;
    const bounce = parseBounceMessage(source, deps.ownDomain);
    if (!bounce) {
      // Not a bounce: it may be a reply to a campaign email.
      if (deps.recordReplies !== false) {
        // One unreadable message must not block the others (the mailbox is read again next time).
        try {
          const reply = await recordCampaignReply(parseMailMessage(source), { ownDomain: deps.ownDomain }, prisma);
          if (reply.created) summary.campaignReplies++;
          if (reply.stopped) summary.repliesStoppedFollowUps++;
          if (reply.optedOut) summary.replyOptOuts++;
        } catch (err) {
          logger.error({ error: (err as Error).message }, 'A mailbox message could not be recorded as a reply');
        }
      }
      continue;
    }
    const event = bounceToOutreachEvent(bounce);
    if (!event) continue;
    summary.bounces++;

    const result = await processor.processEvent(event);
    if (!result.matched || !result.deliveryId) {
      // Not a single outreach delivery: it may be a campaign email (same Message-ID scheme).
      const campaignMessageId = campaignMessageIdFromHeader(bounce.deliveryId) ?? campaignMessageIdFromHeader(bounce.originalMessageId);
      if (campaignMessageId) {
        const applied = await applyCampaignEmailEvent(
          {
            messageId: campaignMessageId,
            type: 'BOUNCE',
            suppressAddress: isAddressFailure(bounce.status),
            detail: bounce.status ? `status ${bounce.status}` : null,
            source: 'smtp-bounce'
          },
          prisma
        );
        if (applied.changed) summary.campaignBounces++;
      }
      continue;
    }
    if (result.newStatus === 'FAILED' && result.previousStatus !== 'FAILED') summary.failedDeliveries++;

    if (isAddressFailure(bounce.status)) {
      const delivery = await prisma.outreachDelivery.findUnique({
        where: { id: result.deliveryId },
        select: { organizationId: true, recipientNormalized: true, channel: true }
      });
      if (!delivery || delivery.channel !== 'EMAIL') continue;
      const value = delivery.recipientNormalized.trim().toLowerCase();
      const where = {
        organizationId_type_normalizedValue_channelScope: {
          organizationId: delivery.organizationId,
          type: 'EMAIL' as const,
          normalizedValue: value,
          channelScope: 'EMAIL' as const
        }
      };
      const existing = await prisma.suppressionList.findUnique({ where, select: { id: true } });
      if (!existing) {
        await prisma.suppressionList.create({
          data: {
            organizationId: delivery.organizationId,
            type: 'EMAIL',
            normalizedValue: value,
            channelScope: 'EMAIL',
            reason: 'INVALID',
            sourceNote: `Email bounced (status ${bounce.status})`,
            addedBy: BOUNCE_SUPPRESSION_ADDED_BY
          }
        });
        summary.suppressed++;
      }
    }
  }
  return summary;
}

export interface ImapSettings {
  host: string;
  port: number;
  user: string;
  pass: string;
  mailbox: string;
}

/** Yields raw sources of recent messages, opening the mailbox read-only. */
export async function* fetchRecentMessageSources(settings: ImapSettings, now = new Date()): AsyncGenerator<string> {
  const client = new ImapFlow({
    host: settings.host,
    port: settings.port,
    secure: true,
    auth: { user: settings.user, pass: settings.pass },
    logger: false
  });
  await client.connect();
  try {
    const lock = await client.getMailboxLock(settings.mailbox, { readOnly: true });
    try {
      const since = new Date(now.getTime() - LOOKBACK_DAYS * 24 * 3600 * 1000);
      const uids = (await client.search({ since }, { uid: true })) || [];
      const recent = uids.slice(-MAX_MESSAGES_PER_POLL);
      if (recent.length === 0) return;
      for await (const msg of client.fetch(recent, { source: true }, { uid: true })) {
        if (msg.source) yield msg.source.toString('utf8');
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => undefined);
  }
}

export function startSmtpBouncePoller(options: {
  imap: ImapSettings;
  ownDomain: string;
  intervalMs: number;
  redis: Pick<Redis, 'set' | 'del'>;
  lockKey: string;
}): () => void {
  let stopped = false;
  const runOnce = async () => {
    if (stopped) return;
    const lockTtlSeconds = Math.ceil(options.intervalMs / 1000);
    const acquired = await options.redis.set(options.lockKey, String(process.pid), 'EX', lockTtlSeconds, 'NX').catch(() => null);
    if (acquired !== 'OK') return;
    try {
      const summary = await processBounceSources(fetchRecentMessageSources(options.imap), { ownDomain: options.ownDomain });
      logger.info(summary, 'SMTP bounce poll finished');
    } catch (err) {
      logger.error({ error: (err as Error).message }, 'SMTP bounce poll failed');
    } finally {
      await options.redis.del(options.lockKey).catch(() => undefined);
    }
  };
  const timer = setInterval(() => void runOnce(), options.intervalMs);
  void runOnce();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

/**
 * M10 step C: what happens to a campaign email after it left the mailbox.
 * Used by the SES webhook (SNS), the IMAP bounce reader and the unsubscribe
 * link. Every event is idempotent: applying it twice changes nothing.
 */
import defaultPrisma, { type PrismaClient } from '@leadmate/db';
import { campaignAutoPauseReason } from './campaign-pacing.js';
import { pauseEmailCampaign, suppressEmailAddress } from './campaign-data.js';

export type CampaignEmailEventType = 'BOUNCE' | 'COMPLAINT' | 'DELIVERY' | 'REJECT';

export interface CampaignEmailEvent {
  readonly messageId: string;
  readonly type: CampaignEmailEventType;
  readonly occurredAt?: Date;
  /** For BOUNCE: also put the address on the SuppressionList (hard address failure). */
  readonly suppressAddress?: boolean;
  /** Short, safe text such as "status 5.1.1". */
  readonly detail?: string | null;
  /** Who reported it, for the suppression note (e.g. "ses", "smtp-bounce"). */
  readonly source: string;
}

export interface CampaignEmailEventResult {
  readonly matched: boolean;
  readonly changed: boolean;
  readonly campaignPaused: boolean;
}

/** Recipient states that end the sequence; a later event never overwrites them. */
const FINAL_RECIPIENT = ['BOUNCED', 'COMPLAINED', 'UNSUBSCRIBED', 'CANCELLED'];
const LEFT_MAILBOX = ['SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED'];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "<uuid@domain>" or "uuid" → uuid; null otherwise. */
export function campaignMessageIdFromHeader(value: string | null | undefined): string | null {
  if (!value) return null;
  const inner = value.trim().replace(/^<|>$/g, '');
  const id = inner.split('@')[0];
  return UUID_RE.test(id) ? id.toLowerCase() : null;
}

/** Re-evaluates bounce and complaint rates and pauses the campaign when too high. */
export async function checkCampaignHealth(
  prisma: PrismaClient,
  campaignId: string,
  organizationId: string
): Promise<boolean> {
  const rows = await prisma.emailCampaignMessage.groupBy({
    by: ['status'],
    where: { campaignId, organizationId, status: { in: LEFT_MAILBOX } },
    _count: { _all: true }
  });
  const count = (s: string) => rows.find((r) => r.status === s)?._count._all ?? 0;
  const sent = rows.reduce((n, r) => n + r._count._all, 0);
  const reason = campaignAutoPauseReason({ sent, bounced: count('BOUNCED'), complained: count('COMPLAINED') });
  if (!reason) return false;
  return pauseEmailCampaign(prisma, { campaignId, organizationId, reason });
}

/** The same events for an answer to a reply (step E). A failed answer puts the reply back on the to-do list. */
async function applyAnswerEmailEvent(event: CampaignEmailEvent, prisma: PrismaClient): Promise<CampaignEmailEventResult> {
  const answer = await prisma.emailCampaignAnswer.findUnique({
    where: { id: event.messageId.toLowerCase() },
    select: { id: true, organizationId: true, replyId: true, toEmail: true, reply: { select: { recipientId: true } } }
  });
  if (!answer) return { matched: false, changed: false, campaignPaused: false };
  const at = event.occurredAt ?? new Date();
  const changed = await prisma.$transaction(async (tx) => {
    if (event.type === 'DELIVERY') {
      const delivered = await tx.emailCampaignAnswer.updateMany({
        where: { id: answer.id, status: 'SENT', deliveredAt: null },
        data: { deliveredAt: at }
      });
      return delivered.count > 0;
    }
    if (event.type === 'COMPLAINT') {
      const marked = await tx.emailCampaignRecipient.updateMany({
        where: { id: answer.reply.recipientId, organizationId: answer.organizationId, status: { notIn: ['COMPLAINED', 'UNSUBSCRIBED'] } },
        data: { status: 'COMPLAINED', nextSendAt: null, finishedAt: at }
      });
      const added = await suppressEmailAddress(tx, {
        organizationId: answer.organizationId,
        email: answer.toEmail,
        reason: 'COMPLAINT',
        sourceNote: 'Recipient marked our answer as spam',
        addedBy: `campaign-${event.source}`.slice(0, 60)
      });
      return added || marked.count > 0;
    }
    const failed = await tx.emailCampaignAnswer.updateMany({
      where: { id: answer.id, status: { in: ['SENDING', 'SENT'] } },
      data: {
        status: 'FAILED',
        errorCode: event.type,
        safeError: `The answer was not delivered${event.detail ? ` (${event.detail.slice(0, 200)})` : ''}`
      }
    });
    if (failed.count === 0) return false;
    await tx.emailCampaignReply.updateMany({
      where: { id: answer.replyId, organizationId: answer.organizationId },
      data: { status: 'OPEN', closedAt: null }
    });
    if (event.type === 'BOUNCE' && event.suppressAddress) {
      await suppressEmailAddress(tx, {
        organizationId: answer.organizationId,
        email: answer.toEmail,
        reason: 'INVALID',
        sourceNote: 'Our answer bounced',
        addedBy: `campaign-${event.source}`.slice(0, 60)
      });
    }
    return true;
  });
  return { matched: true, changed, campaignPaused: false };
}

export async function applyCampaignEmailEvent(
  event: CampaignEmailEvent,
  prisma: PrismaClient = defaultPrisma
): Promise<CampaignEmailEventResult> {
  const none: CampaignEmailEventResult = { matched: false, changed: false, campaignPaused: false };
  if (!UUID_RE.test(event.messageId)) return none;
  const message = await prisma.emailCampaignMessage.findUnique({
    where: { id: event.messageId.toLowerCase() },
    select: { id: true, organizationId: true, campaignId: true, recipientId: true, status: true, toEmail: true }
  });
  if (!message) return applyAnswerEmailEvent(event, prisma);
  const at = event.occurredAt ?? new Date();
  const where = { id: message.id, organizationId: message.organizationId };

  if (event.type === 'DELIVERY') {
    const updated = await prisma.emailCampaignMessage.updateMany({
      where: { ...where, status: 'SENT' },
      data: { status: 'DELIVERED', deliveredAt: at }
    });
    return { matched: true, changed: updated.count > 0, campaignPaused: false };
  }

  const target =
    event.type === 'BOUNCE'
      ? { message: 'BOUNCED', recipient: 'BOUNCED', from: ['SENT', 'DELIVERED'] }
      : event.type === 'COMPLAINT'
        ? { message: 'COMPLAINED', recipient: 'COMPLAINED', from: ['SENT', 'DELIVERED', 'BOUNCED'] }
        : { message: 'FAILED', recipient: 'FAILED', from: ['SENDING', 'SENT'] };

  const changed = await prisma.$transaction(async (tx) => {
    const updated = await tx.emailCampaignMessage.updateMany({
      where: { ...where, status: { in: target.from } },
      data: {
        status: target.message,
        ...(event.type === 'BOUNCE' ? { bouncedAt: at } : {}),
        ...(event.type === 'COMPLAINT' ? { complainedAt: at } : {}),
        ...(event.detail ? { safeError: event.detail.slice(0, 300) } : {})
      }
    });
    if (updated.count === 0) return false;

    const recipientStatus =
      event.type === 'COMPLAINT' ? { notIn: ['COMPLAINED', 'UNSUBSCRIBED', 'CANCELLED'] } : { notIn: FINAL_RECIPIENT };
    await tx.emailCampaignRecipient.updateMany({
      where: { id: message.recipientId, organizationId: message.organizationId, status: recipientStatus },
      data: { status: target.recipient, nextSendAt: null, finishedAt: at }
    });

    if (event.type === 'COMPLAINT' || (event.type === 'BOUNCE' && event.suppressAddress)) {
      await suppressEmailAddress(tx, {
        organizationId: message.organizationId,
        email: message.toEmail,
        reason: event.type === 'COMPLAINT' ? 'COMPLAINT' : 'INVALID',
        sourceNote:
          event.type === 'COMPLAINT'
            ? 'Recipient marked a campaign email as spam'
            : `Campaign email bounced${event.detail ? ` (${event.detail.slice(0, 100)})` : ''}`,
        addedBy: `campaign-${event.source}`.slice(0, 60)
      });
    }
    return true;
  });

  let campaignPaused = false;
  if (changed && event.type === 'REJECT') {
    campaignPaused = await pauseEmailCampaign(prisma, {
      campaignId: message.campaignId,
      organizationId: message.organizationId,
      reason: 'Paused automatically: the email service rejected a message (content refused). Check the text before resuming.'
    });
  } else if (changed) {
    campaignPaused = await checkCampaignHealth(prisma, message.campaignId, message.organizationId);
  }
  return { matched: true, changed, campaignPaused };
}

/**
 * Called by the unsubscribe link (its token carries the message id): the
 * contact stops getting this campaign. The SuppressionList entry is written
 * by the unsubscribe route itself.
 */
export async function markCampaignRecipientUnsubscribed(
  messageId: string,
  organizationId: string,
  prisma: PrismaClient = defaultPrisma,
  now: Date = new Date()
): Promise<boolean> {
  if (!UUID_RE.test(messageId)) return false;
  const message = await prisma.emailCampaignMessage.findFirst({
    where: { id: messageId.toLowerCase(), organizationId },
    select: { recipientId: true }
  });
  // The unsubscribe link of an answer (step E) carries the answer's id.
  const answer = message
    ? null
    : await prisma.emailCampaignAnswer.findFirst({
        where: { id: messageId.toLowerCase(), organizationId },
        select: { reply: { select: { recipientId: true } } }
      });
  const recipientId = message?.recipientId ?? answer?.reply.recipientId;
  if (!recipientId) return false;
  const updated = await prisma.emailCampaignRecipient.updateMany({
    where: { id: recipientId, organizationId, status: { notIn: FINAL_RECIPIENT } },
    data: { status: 'UNSUBSCRIBED', nextSendAt: null, finishedAt: now }
  });
  return updated.count > 0;
}

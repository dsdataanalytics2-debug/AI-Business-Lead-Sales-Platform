/**
 * M10 step E: sends the answers a person approved. Runs in the worker with
 * every scheduler tick (under its Redis lock) and only when campaign sending
 * is on. An answer goes to someone who wrote to us, so the campaign's send
 * window and daily pacing do not apply; the mailbox limit of the provider does.
 *
 * An answer is never sent twice: a send that may have gone out is marked
 * FAILED for a person to look at, not retried.
 */
import { OutreachChannel } from '@leadmate/shared';
import defaultPrisma, { type PrismaClient } from '@leadmate/db';
import type { OutreachDeliveryProvider } from '../outreach/interfaces.js';
import { OutreachDeliveryProviderError, OutreachProviderErrorCode } from '../outreach/errors.js';
import { CAMPAIGN_SEND_RETRY } from './campaign-pacing.js';
import { isSenderUsable } from './email-sender.js';
import { findSuppressedCampaignLeadIds, suppressEmailAddress } from './campaign-data.js';

const MAX_PER_TICK = 10;
/** When the mailbox limit of the day is used up, keep trying this long after approval. */
const RATE_LIMIT_PATIENCE_MS = 48 * 3600 * 1000;

export interface CampaignAnswerSenderOptions {
  readonly prisma?: PrismaClient;
  readonly provider: OutreachDeliveryProvider;
  readonly clock?: () => Date;
}

export interface CampaignAnswerTickSummary {
  sent: number;
  failed: number;
  retry: number;
}

export class CampaignAnswerSender {
  private readonly prisma: PrismaClient;
  private readonly provider: OutreachDeliveryProvider;
  private readonly clock: () => Date;

  constructor(options: CampaignAnswerSenderOptions) {
    if (!options.provider || options.provider.channel !== OutreachChannel.EMAIL) {
      throw new Error('Answer sender needs an EMAIL provider');
    }
    this.prisma = options.prisma ?? defaultPrisma;
    this.provider = options.provider;
    this.clock = options.clock ?? (() => new Date());
  }

  async tick(): Promise<CampaignAnswerTickSummary> {
    const now = this.clock();
    const summary: CampaignAnswerTickSummary = { sent: 0, failed: 0, retry: 0 };
    const interrupted = await this.prisma.emailCampaignAnswer.updateMany({
      where: { status: 'SENDING', sendingAt: { lt: new Date(now.getTime() - CAMPAIGN_SEND_RETRY.STALE_SENDING_MS) } },
      data: {
        status: 'FAILED',
        errorCode: 'SEND_INTERRUPTED',
        safeError: 'Sending was interrupted. It may have gone out: check the Sent folder before approving again.'
      }
    });
    summary.failed += interrupted.count;

    const due = await this.prisma.emailCampaignAnswer.findMany({
      where: { status: 'APPROVED', OR: [{ retryAt: null }, { retryAt: { lte: now } }] },
      orderBy: { approvedAt: 'asc' },
      take: MAX_PER_TICK,
      select: { id: true }
    });
    for (const { id } of due) {
      const outcome = await this.send(id);
      if (outcome === 'SENT') summary.sent++;
      else if (outcome === 'FAILED') summary.failed++;
      else if (outcome === 'RETRY') summary.retry++;
    }
    return summary;
  }

  async send(answerId: string): Promise<'SENT' | 'FAILED' | 'RETRY' | 'NOOP'> {
    const now = this.clock();
    const claimed = await this.prisma.emailCampaignAnswer.updateMany({
      where: { id: answerId, status: 'APPROVED' },
      data: { status: 'SENDING', sendingAt: now, attemptCount: { increment: 1 } }
    });
    if (claimed.count === 0) return 'NOOP';
    const answer = await this.prisma.emailCampaignAnswer.findUnique({
      where: { id: answerId },
      include: {
        reply: {
          include: {
            recipient: { select: { leadId: true } },
            campaign: { select: { sender: { select: { email: true, displayName: true, isActive: true, verifiedAt: true } } } }
          }
        }
      }
    });
    if (!answer) return 'NOOP';
    const { reply } = answer;

    const suppressed = await findSuppressedCampaignLeadIds(
      this.prisma,
      [reply.recipient.leadId],
      answer.organizationId,
      new Map([[reply.recipient.leadId, answer.toEmail]]),
      now
    );
    if (suppressed.size > 0) {
      return this.fail(answer.id, 'SUPPRESSED', 'Not sent: this contact is on the suppression list');
    }

    // The customer gets the answer from the address they wrote to.
    const { sender } = reply.campaign;
    if (sender && !isSenderUsable(sender)) {
      return this.fail(answer.id, 'SENDER_NOT_USABLE', `Not sent: the address ${sender.email} is switched off. Switch it on, then approve again.`);
    }

    const threadId = reply.mailMessageId.endsWith('@no-message-id.local>') ? null : reply.mailMessageId;
    try {
      const result = await this.provider.send({
        channel: OutreachChannel.EMAIL,
        deliveryId: answer.id,
        organizationId: answer.organizationId,
        recipientNormalized: answer.toEmail,
        // A new approval (edited text) is a new email for providers with idempotency keys.
        providerIdempotencyToken: `${answer.id}-${answer.approvedAt?.getTime() ?? 0}`,
        subject: answer.subject,
        body: answer.body,
        ...(sender ? { from: { email: sender.email, name: sender.displayName } } : {}),
        ...(threadId ? { inReplyTo: threadId, references: [...reply.referenceIds, threadId] } : {})
      });
      const sentAt = this.clock();
      await this.prisma.$transaction([
        this.prisma.emailCampaignAnswer.update({
          where: { id: answer.id },
          data: {
            status: 'SENT',
            sentAt,
            providerName: result.providerName,
            providerMessageId: result.replacedMessageId ?? result.providerMessageId,
            errorCode: null,
            safeError: null,
            retryAt: null
          }
        }),
        this.prisma.emailCampaignReply.update({ where: { id: reply.id }, data: { status: 'ANSWERED', closedAt: null } }),
        this.prisma.auditLog.create({
          data: {
            organizationId: answer.organizationId,
            userId: null,
            action: 'campaign_reply.answer_sent',
            entityType: 'EmailCampaignReply',
            entityId: reply.id,
            after: { answerId: answer.id, approvedByUserId: answer.approvedByUserId }
          }
        })
      ]);
      return 'SENT';
    } catch (err) {
      const known = err instanceof OutreachDeliveryProviderError ? err : null;
      // Anything unexpected may have happened after the email left: a person decides.
      if (!known) return this.fail(answer.id, 'UNEXPECTED_ERROR', 'Sending failed unexpectedly. Check the Sent folder before approving again.');

      if (known.code === OutreachProviderErrorCode.RECIPIENT_REJECTED) {
        await suppressEmailAddress(this.prisma, {
          organizationId: answer.organizationId,
          email: answer.toEmail,
          reason: 'INVALID',
          sourceNote: 'The mail server rejected this address when an answer was sent',
          addedBy: 'campaign-answer'
        });
        return this.fail(answer.id, known.code, known.safeMessage);
      }
      const rateLimited = known.code === OutreachProviderErrorCode.PROVIDER_RATE_LIMITED;
      const patient = rateLimited && now.getTime() - (answer.approvedAt?.getTime() ?? 0) < RATE_LIMIT_PATIENCE_MS;
      if (known.retryable && (patient || (!rateLimited && answer.attemptCount < CAMPAIGN_SEND_RETRY.MAX_ATTEMPTS))) {
        await this.prisma.emailCampaignAnswer.update({
          where: { id: answer.id },
          data: {
            status: 'APPROVED',
            retryAt: new Date(now.getTime() + CAMPAIGN_SEND_RETRY.DELAY_MS),
            errorCode: known.code,
            safeError: known.safeMessage.slice(0, 300)
          }
        });
        return 'RETRY';
      }
      return this.fail(answer.id, known.code, known.safeMessage);
    }
  }

  private async fail(id: string, code: string, message: string): Promise<'FAILED'> {
    await this.prisma.emailCampaignAnswer.update({
      where: { id },
      data: { status: 'FAILED', errorCode: code, safeError: message.slice(0, 300), retryAt: null }
    });
    return 'FAILED';
  }
}

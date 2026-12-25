/**
 * M10 step C scheduler. Runs every minute in the worker (one process at a time).
 * It never sends: it creates EmailCampaignMessage rows for due recipients and
 * hands their ids to the send queue, within every cap:
 * campaign daily limit, mailbox ceiling + warm-up, even pacing over the send
 * window, and a per-minute maximum. The sender re-checks every email.
 */
import defaultPrisma, { Prisma, type PrismaClient } from '@leadmate/db';
import {
  CAMPAIGN_SEND_RETRY,
  mailboxDailyCap,
  pacedAllowance,
  sendWindowState,
  utcDayStart
} from './campaign-pacing.js';

export interface CampaignSchedulerOptions {
  readonly prisma?: PrismaClient;
  /** The sending mailbox (SMTP_FROM_EMAIL); caps are counted per mailbox. */
  readonly fromEmail: string;
  /** Owner's ceiling per mailbox per UTC day (SMTP_DAILY_LIMIT). */
  readonly mailboxDailyLimit: number;
  /** Adds a send job; `attempt` makes the job id unique per try. */
  readonly enqueue: (messageId: string, attempt: number) => Promise<void>;
  readonly clock?: () => Date;
  readonly maxPerTick?: number;
}

export interface CampaignTickSummary {
  queued: number;
  requeued: number;
  interrupted: number;
  completedCampaigns: number;
  mailboxCap: number;
  mailboxUsedToday: number;
}

const IN_FLIGHT = ['QUEUED', 'RETRY', 'SENDING'];
/** Messages that used a slot of the day (skipped ones did not leave the mailbox). */
const COUNTED = { notIn: ['SKIPPED'] };

export class CampaignScheduler {
  private readonly prisma: PrismaClient;
  private readonly fromEmail: string;
  private readonly clock: () => Date;
  private readonly maxPerTick: number;

  constructor(private readonly options: CampaignSchedulerOptions) {
    this.prisma = options.prisma ?? defaultPrisma;
    this.fromEmail = options.fromEmail.trim().toLowerCase();
    this.clock = options.clock ?? (() => new Date());
    this.maxPerTick = options.maxPerTick ?? CAMPAIGN_SEND_RETRY.MAX_PER_TICK;
  }

  async tick(): Promise<CampaignTickSummary> {
    const now = this.clock();
    const summary: CampaignTickSummary = {
      queued: 0,
      requeued: 0,
      interrupted: 0,
      completedCampaigns: 0,
      mailboxCap: 0,
      mailboxUsedToday: 0
    };
    summary.interrupted = await this.markInterrupted(now);
    summary.requeued = await this.requeue(now);

    const first = await this.prisma.emailCampaignMessage.findFirst({
      where: { fromEmail: this.fromEmail, sentAt: { not: null } },
      orderBy: { sentAt: 'asc' },
      select: { sentAt: true }
    });
    const mailboxCap = mailboxDailyCap({ ceiling: this.options.mailboxDailyLimit, firstSentAt: first?.sentAt ?? null, now });
    const mailboxUsed = await this.prisma.emailCampaignMessage.count({
      where: { fromEmail: this.fromEmail, queuedAt: { gte: utcDayStart(now) }, status: COUNTED }
    });
    summary.mailboxCap = mailboxCap;
    summary.mailboxUsedToday = mailboxUsed;
    let mailboxLeft = Math.max(0, mailboxCap - mailboxUsed);
    let tickLeft = this.maxPerTick;

    const campaigns = await this.prisma.emailCampaign.findMany({
      where: { status: 'RUNNING' },
      orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        organizationId: true,
        dailyLimit: true,
        timezone: true,
        sendWindowStart: true,
        sendWindowEnd: true,
        sendDays: true,
        steps: { select: { stepNumber: true } }
      }
    });

    for (const campaign of campaigns) {
      if (await this.completeIfDone(campaign.id, campaign.organizationId, now)) {
        summary.completedCampaigns++;
        continue;
      }
      if (mailboxLeft <= 0 || tickLeft <= 0) continue;

      const window = sendWindowState(
        {
          timezone: campaign.timezone,
          start: campaign.sendWindowStart,
          end: campaign.sendWindowEnd,
          days: campaign.sendDays
        },
        now
      );
      if (!window.open || !window.openedAt) continue;

      const usedToday = await this.prisma.emailCampaignMessage.count({
        where: { campaignId: campaign.id, queuedAt: { gte: window.openedAt }, status: COUNTED }
      });
      const allowance = Math.min(
        pacedAllowance({ dailyCap: campaign.dailyLimit, usedToday, window }),
        mailboxLeft,
        tickLeft
      );
      if (allowance <= 0) continue;

      const due = await this.prisma.emailCampaignRecipient.findMany({
        where: {
          campaignId: campaign.id,
          organizationId: campaign.organizationId,
          status: 'ACTIVE',
          nextSendAt: { lte: now }
        },
        orderBy: [{ nextSendAt: 'asc' }, { createdAt: 'asc' }],
        take: allowance,
        select: { id: true, email: true, currentStep: true }
      });

      const stepNumbers = new Set(campaign.steps.map((s) => s.stepNumber));
      for (const recipient of due) {
        const stepNumber = recipient.currentStep + 1;
        const messageId = await this.createMessage(campaign, recipient, stepNumber, stepNumbers.has(stepNumber), now);
        if (!messageId) continue;
        await this.options.enqueue(messageId, 0);
        summary.queued++;
        mailboxLeft--;
        tickLeft--;
      }
    }
    return summary;
  }

  /** Creates the message and takes the recipient out of the due list, atomically. */
  private async createMessage(
    campaign: { id: string; organizationId: string },
    recipient: { id: string; email: string | null; currentStep: number },
    stepNumber: number,
    stepExists: boolean,
    now: Date
  ): Promise<string | null> {
    const recipientWhere = { id: recipient.id, organizationId: campaign.organizationId, status: 'ACTIVE' };
    if (!stepExists || !recipient.email) {
      // Nothing left to send (steps changed are impossible after approval; this is a safety net).
      await this.prisma.emailCampaignRecipient.updateMany({
        where: recipientWhere,
        data: stepExists
          ? { status: 'SKIPPED', blockReason: 'NO_EMAIL', nextSendAt: null, finishedAt: now }
          : { status: 'COMPLETED', nextSendAt: null, finishedAt: now }
      });
      return null;
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        const claimed = await tx.emailCampaignRecipient.updateMany({
          where: { ...recipientWhere, currentStep: recipient.currentStep, nextSendAt: { lte: now } },
          data: { nextSendAt: null }
        });
        if (claimed.count === 0) throw new SkipRecipient();
        const message = await tx.emailCampaignMessage.create({
          data: {
            organizationId: campaign.organizationId,
            campaignId: campaign.id,
            recipientId: recipient.id,
            stepNumber,
            status: 'QUEUED',
            toEmail: recipient.email!,
            fromEmail: this.fromEmail,
            queuedAt: now
          },
          select: { id: true }
        });
        return message.id;
      });
    } catch (err) {
      if (err instanceof SkipRecipient) return null;
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        // This step already has a message: never create a second copy.
        await this.prisma.emailCampaignRecipient.updateMany({ where: recipientWhere, data: { nextSendAt: null } });
        return null;
      }
      throw err;
    }
  }

  /** A message stuck in SENDING may have gone out: mark it failed, never send again. */
  private async markInterrupted(now: Date): Promise<number> {
    const stale = await this.prisma.emailCampaignMessage.findMany({
      where: { status: 'SENDING', sendingAt: { lt: new Date(now.getTime() - CAMPAIGN_SEND_RETRY.STALE_SENDING_MS) } },
      select: { id: true, organizationId: true, recipientId: true },
      take: 200
    });
    for (const m of stale) {
      await this.prisma.$transaction([
        this.prisma.emailCampaignMessage.updateMany({
          where: { id: m.id, status: 'SENDING' },
          data: {
            status: 'FAILED',
            errorCode: 'SEND_INTERRUPTED',
            safeError: 'Sending was interrupted; not retried so the contact never gets two copies'
          }
        }),
        this.prisma.emailCampaignRecipient.updateMany({
          where: { id: m.recipientId, organizationId: m.organizationId, status: 'ACTIVE' },
          data: { status: 'FAILED', nextSendAt: null, finishedAt: now }
        })
      ]);
    }
    return stale.length;
  }

  /** Retries that are due, and queued messages whose job was lost. */
  private async requeue(now: Date): Promise<number> {
    const due = await this.prisma.emailCampaignMessage.findMany({
      where: {
        campaign: { status: 'RUNNING' },
        OR: [
          { status: 'RETRY', retryAt: { lte: now } },
          { status: 'QUEUED', queuedAt: { lt: new Date(now.getTime() - CAMPAIGN_SEND_RETRY.STALE_QUEUED_MS) }, updatedAt: { lt: new Date(now.getTime() - CAMPAIGN_SEND_RETRY.STALE_QUEUED_MS) } }
        ]
      },
      select: { id: true, attemptCount: true, status: true },
      take: this.maxPerTick
    });
    let n = 0;
    for (const m of due) {
      const updated = await this.prisma.emailCampaignMessage.updateMany({
        where: { id: m.id, status: m.status },
        data: { status: 'QUEUED', retryAt: null }
      });
      if (updated.count === 0) continue;
      await this.options.enqueue(m.id, m.attemptCount);
      n++;
    }
    return n;
  }

  private async completeIfDone(campaignId: string, organizationId: string, now: Date): Promise<boolean> {
    const [active, inFlight] = await Promise.all([
      this.prisma.emailCampaignRecipient.count({ where: { campaignId, organizationId, status: 'ACTIVE' } }),
      this.prisma.emailCampaignMessage.count({ where: { campaignId, organizationId, status: { in: IN_FLIGHT } } })
    ]);
    if (active > 0 || inFlight > 0) return false;
    const updated = await this.prisma.emailCampaign.updateMany({
      where: { id: campaignId, organizationId, status: 'RUNNING' },
      data: { status: 'COMPLETED', completedAt: now }
    });
    if (updated.count === 0) return false;
    await this.prisma.auditLog.create({
      data: {
        organizationId,
        userId: null,
        action: 'email_campaign.completed',
        entityType: 'EmailCampaign',
        entityId: campaignId,
        after: { completedAt: now.toISOString() }
      }
    });
    return true;
  }
}

class SkipRecipient extends Error {}

/**
 * Sending addresses a person adds in the app (all through the same mail account).
 * An address can be used only after a test email from it was accepted.
 */
import { randomUUID } from 'node:crypto';
import { OutreachChannel } from '@leadmate/shared';
import defaultPrisma, { type PrismaClient } from '@leadmate/db';
import type { OutreachDeliveryProvider } from '../outreach/interfaces.js';
import { OutreachDeliveryProviderError } from '../outreach/errors.js';
import { CAMPAIGN_SEND_RETRY } from './campaign-pacing.js';

export const SENDER_NOT_USABLE_REASON =
  'Paused automatically: the sending address of this campaign is switched off or not tested. Fix it under Settings, then resume.';

export function isSenderUsable(sender: { isActive: boolean; verifiedAt: Date | null }): boolean {
  return sender.isActive && sender.verifiedAt !== null;
}

const MAX_PER_TICK = 5;

/** Sends the test emails people asked for. Runs in the worker, which holds the mail login. */
export class EmailSenderTester {
  private readonly prisma: PrismaClient;
  private readonly clock: () => Date;

  constructor(private readonly options: { prisma?: PrismaClient; provider: OutreachDeliveryProvider; clock?: () => Date }) {
    this.prisma = options.prisma ?? defaultPrisma;
    this.clock = options.clock ?? (() => new Date());
  }

  async tick(): Promise<{ sent: number; failed: number }> {
    const summary = { sent: 0, failed: 0 };
    const now = this.clock();
    await this.prisma.emailSender.updateMany({
      where: { testStatus: 'SENDING', updatedAt: { lt: new Date(now.getTime() - CAMPAIGN_SEND_RETRY.STALE_SENDING_MS) } },
      data: { testStatus: 'FAILED', testError: 'The test was interrupted. Try again.' }
    });
    const due = await this.prisma.emailSender.findMany({
      where: { testStatus: 'REQUESTED' },
      orderBy: { testRequestedAt: 'asc' },
      take: MAX_PER_TICK
    });
    for (const sender of due) {
      const claimed = await this.prisma.emailSender.updateMany({
        where: { id: sender.id, testStatus: 'REQUESTED' },
        data: { testStatus: 'SENDING' }
      });
      if (claimed.count === 0) continue;
      const id = randomUUID();
      try {
        if (!sender.testToEmail) throw new Error('No address to send the test to');
        await this.options.provider.send({
          channel: OutreachChannel.EMAIL,
          deliveryId: id,
          organizationId: sender.organizationId,
          recipientNormalized: sender.testToEmail,
          providerIdempotencyToken: id,
          subject: `Test email from ${sender.email}`,
          body: `This is a test. Campaign emails can now be sent from ${sender.email}.`,
          from: { email: sender.email, name: sender.displayName }
        });
        await this.prisma.emailSender.update({
          where: { id: sender.id },
          data: { testStatus: 'SENT', testError: null, verifiedAt: this.clock() }
        });
        summary.sent++;
      } catch (err) {
        const known = err instanceof OutreachDeliveryProviderError ? err : null;
        await this.prisma.emailSender.update({
          where: { id: sender.id },
          data: {
            testStatus: 'FAILED',
            testError: (known?.safeMessage ?? 'The test could not be sent').slice(0, 300),
            // A server that is down says nothing about the address; a refusal does.
            ...(known && !known.retryable ? { verifiedAt: null } : {})
          }
        });
        summary.failed++;
      }
    }
    return summary;
  }
}

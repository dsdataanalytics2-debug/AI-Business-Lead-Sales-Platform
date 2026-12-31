/**
 * Sending addresses of our own domain. Adding or testing one sends no campaign
 * email: the worker sends the one test email the admin asked for, to the admin.
 */
import prisma, { Prisma, type EmailSender } from '@leadmate/db';
import { isSenderUsable, pauseEmailCampaign } from '@leadmate/core';
import type { CreateEmailSenderInput, EmailSenderDto, EmailSenderListDto, EmailSenderTestStatus, UpdateEmailSenderInput } from '@leadmate/shared';
import { env } from '../config/env.js';
import { ConflictError, NotFoundError } from '../lib/errors.js';

export interface EmailSenderContext {
  organizationId: string;
  userId: string;
}

const toDto = (s: EmailSender): EmailSenderDto => ({
  id: s.id,
  email: s.email,
  displayName: s.displayName,
  dailyLimit: s.dailyLimit,
  isActive: s.isActive,
  usable: isSenderUsable(s),
  testStatus: s.testStatus as EmailSenderTestStatus | null,
  testToEmail: s.testToEmail,
  testError: s.testError
});

export class EmailSenderService {
  private async load(id: string, organizationId: string): Promise<EmailSender> {
    const sender = await prisma.emailSender.findFirst({ where: { id, organizationId } });
    if (!sender) throw new NotFoundError('Sending address not found');
    return sender;
  }

  private audit(tx: Prisma.TransactionClient, ctx: EmailSenderContext, action: string, id: string, after: Prisma.InputJsonValue) {
    return tx.auditLog.create({
      data: { organizationId: ctx.organizationId, userId: ctx.userId, action, entityType: 'EmailSender', entityId: id, after }
    });
  }

  async list(ctx: EmailSenderContext): Promise<EmailSenderListDto> {
    const senders = await prisma.emailSender.findMany({ where: { organizationId: ctx.organizationId }, orderBy: { createdAt: 'asc' } });
    return { mainEmail: env.SMTP_FROM_EMAIL?.trim().toLowerCase() || null, senders: senders.map(toDto) };
  }

  async create(input: CreateEmailSenderInput, ctx: EmailSenderContext): Promise<EmailSenderDto> {
    if (input.email === env.SMTP_FROM_EMAIL?.trim().toLowerCase()) throw new ConflictError('This is already the main address');
    try {
      return await prisma.$transaction(async (tx) => {
        const sender = await tx.emailSender.create({ data: { ...input, organizationId: ctx.organizationId, createdByUserId: ctx.userId } });
        await this.audit(tx, ctx, 'email_sender.created', sender.id, { email: sender.email, dailyLimit: sender.dailyLimit });
        return toDto(sender);
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new ConflictError('This address was added before');
      throw err;
    }
  }

  async update(id: string, input: UpdateEmailSenderInput, ctx: EmailSenderContext): Promise<EmailSenderDto> {
    const before = await this.load(id, ctx.organizationId);
    return prisma.$transaction(async (tx) => {
      const sender = await tx.emailSender.update({
        where: { id: before.id },
        data: { ...input, ...(input.displayName !== undefined ? { displayName: input.displayName || null } : {}) }
      });
      if (before.isActive && !sender.isActive) {
        const running = await tx.emailCampaign.findMany({
          where: { senderId: id, organizationId: ctx.organizationId, status: 'RUNNING' },
          select: { id: true }
        });
        for (const campaign of running) {
          await pauseEmailCampaign(tx, {
            campaignId: campaign.id,
            organizationId: ctx.organizationId,
            reason: `Paused: the sending address ${sender.email} was switched off`,
            userId: ctx.userId
          });
        }
      }
      await this.audit(tx, ctx, 'email_sender.updated', id, { ...input });
      return toDto(sender);
    });
  }

  /** Asks the worker for one test email to the person who pressed the button. */
  async requestTest(id: string, ctx: EmailSenderContext): Promise<EmailSenderDto> {
    const sender = await this.load(id, ctx.organizationId);
    if (!sender.isActive) throw new ConflictError('Switch the address on first');
    const user = await prisma.user.findUniqueOrThrow({ where: { id: ctx.userId }, select: { email: true } });
    return prisma.$transaction(async (tx) => {
      const updated = await tx.emailSender.updateMany({
        where: { id: sender.id, OR: [{ testStatus: null }, { testStatus: { notIn: ['REQUESTED', 'SENDING'] } }] },
        data: { testStatus: 'REQUESTED', testToEmail: user.email, testRequestedAt: new Date(), testError: null }
      });
      if (updated.count > 0) await this.audit(tx, ctx, 'email_sender.test_requested', id, { to: user.email });
      return toDto(await tx.emailSender.findUniqueOrThrow({ where: { id } }));
    });
  }
}

export const emailSenderService = new EmailSenderService();

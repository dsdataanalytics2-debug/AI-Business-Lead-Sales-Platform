/** PDFs for campaigns. A stored file never changes, so an approved campaign keeps the exact PDF a person saw. */
import { createHash } from 'node:crypto';
import prisma from '@leadmate/db';
import { cleanPdfName, isPdf } from '@leadmate/core';
import { EMAIL_CAMPAIGN_FILE_MAX_BYTES, type EmailCampaignFileDto } from '@leadmate/shared';
import { NotFoundError, ValidationError } from '../lib/errors.js';
import type { EmailCampaignContext } from './email-campaign.service.js';

const dto = { id: true, fileName: true, sizeBytes: true } as const;

export const emailCampaignFileService = {
  async upload(content: unknown, name: string, ctx: EmailCampaignContext): Promise<EmailCampaignFileDto> {
    if (!Buffer.isBuffer(content) || !isPdf(content)) throw new ValidationError('This file is not a PDF');
    if (content.length > EMAIL_CAMPAIGN_FILE_MAX_BYTES) throw new ValidationError('The PDF is larger than 10 MB');
    const fileName = cleanPdfName(name);
    const sha256 = createHash('sha256').update(content).digest('hex');
    const same = await prisma.emailCampaignFile.findFirst({ where: { organizationId: ctx.organizationId, sha256, fileName }, select: dto });
    if (same) return same;
    return prisma.$transaction(async (tx) => {
      const file = await tx.emailCampaignFile.create({
        data: { organizationId: ctx.organizationId, uploadedByUserId: ctx.userId, fileName, sizeBytes: content.length, sha256, content: new Uint8Array(content) },
        select: dto
      });
      await tx.auditLog.create({
        data: {
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          action: 'email_campaign.file_uploaded',
          entityType: 'EmailCampaignFile',
          entityId: file.id,
          after: { fileName, sizeBytes: file.sizeBytes, sha256 }
        }
      });
      return file;
    });
  },

  async content(id: string, ctx: EmailCampaignContext): Promise<{ fileName: string; content: Uint8Array }> {
    const file = await prisma.emailCampaignFile.findFirst({ where: { id, organizationId: ctx.organizationId }, select: { fileName: true, content: true } });
    if (!file) throw new NotFoundError('PDF not found');
    return file;
  }
};

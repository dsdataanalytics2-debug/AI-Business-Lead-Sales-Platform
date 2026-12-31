/**
 * M10 Email Campaign Service: builder, checks, approval (step B) and the
 * start / pause / resume / cancel controls (step C).
 *
 * Rule 2.1.7 (amended 2026-12-24): nothing is sent until a person approves the
 * whole campaign and starts it. This service never sends: the worker does,
 * and re-checks every email.
 * Every query is scoped by organization; every change writes an AuditLog row.
 */

import prisma, { Prisma } from '@leadmate/db';
import {
  EmailCampaignStatus,
  type CreateEmailCampaignInput,
  type UpdateEmailCampaignInput,
  type ApproveEmailCampaignInput,
  type ListEmailCampaignRecipientsQuery,
  type EmailCampaignDto,
  type EmailCampaignCounts,
  type EmailCampaignRecipientDto,
  type EmailCampaignPreviewDto,
  type EmailCampaignReviewDto,
  type EmailCampaignStepInput,
  type EmailCampaignSendStats,
  type PauseEmailCampaignInput,
  type UnknownBasisPolicy
} from '@leadmate/shared';
import {
  buildCampaignTemplateValues,
  findTemplatePlaceholders,
  checkCampaignRecipient,
  computeCampaignApprovalHash,
  pauseEmailCampaign,
  sendWindowState,
  findUnknownTemplateVariables,
  hasBrokenPlaceholder,
  isSenderUsable,
  pickRecipientEmail,
  renderCampaignEmails,
  type CampaignTemplateValues
} from '@leadmate/core';
import { ConflictError, NotFoundError, ValidationError } from '../lib/errors.js';
import { isTrackingReady } from './campaign-tracking-config.js';
import { suppressionService } from './suppression.service.js';

const SENDER_PROBLEM = 'The chosen sending address is switched off or not tested yet';

export interface EmailCampaignContext {
  organizationId: string;
  userId: string;
}

const EDITABLE: readonly string[] = [EmailCampaignStatus.DRAFT, EmailCampaignStatus.APPROVED];

export const CAMPAIGN_FOOTER_PREVIEW =
  '— When sent, your company footer (EMAIL_FOOTER_TEXT) and an unsubscribe link are added here. —';

const campaignInclude = {
  steps: { orderBy: { stepNumber: 'asc' } },
  product: { select: { name: true } },
  demoLibraryItem: { select: { title: true, demoUrl: true, status: true } },
  file: { select: { id: true, fileName: true, sizeBytes: true } },
  sender: { select: { id: true, email: true, displayName: true, isActive: true, verifiedAt: true } },
  approvedByUser: { select: { name: true } },
  organization: { select: { name: true } }
} satisfies Prisma.EmailCampaignInclude;

type CampaignRecord = Prisma.EmailCampaignGetPayload<{ include: typeof campaignInclude }>;

function templateErrors(steps: readonly EmailCampaignStepInput[]): string[] {
  const errors: string[] = [];
  steps.forEach((step, index) => {
    const label = index === 0 ? 'First email' : `Follow-up ${index}`;
    for (const text of [step.subjectTemplate, step.bodyTemplate]) {
      const unknown = findUnknownTemplateVariables(text);
      if (unknown.length > 0) errors.push(`${label}: unknown variable ${unknown.map((u) => `{{${u}}}`).join(', ')}`);
      if (hasBrokenPlaceholder(text)) errors.push(`${label}: a {{ }} placeholder is not closed`);
    }
  });
  return Array.from(new Set(errors));
}

export class EmailCampaignService {
  private async load(id: string, organizationId: string): Promise<CampaignRecord> {
    const campaign = await prisma.emailCampaign.findFirst({ where: { id, organizationId }, include: campaignInclude });
    if (!campaign) throw new NotFoundError('Campaign not found');
    return campaign;
  }

  private assertEditable(campaign: { status: string }): void {
    if (!EDITABLE.includes(campaign.status)) {
      throw new ConflictError('A campaign that is sending or finished cannot be changed', { status: campaign.status });
    }
  }

  private async assertReferences(
    productId: string | null | undefined,
    demoLibraryItemId: string | null | undefined,
    fileId: string | null | undefined,
    senderId: string | null | undefined,
    organizationId: string
  ): Promise<void> {
    if (senderId) {
      const sender = await prisma.emailSender.findFirst({ where: { id: senderId, organizationId }, select: { isActive: true, verifiedAt: true } });
      if (!sender) throw new ValidationError('The sending address was not found');
      if (!isSenderUsable(sender)) throw new ValidationError(SENDER_PROBLEM);
    }
    if (fileId) {
      const file = await prisma.emailCampaignFile.findFirst({ where: { id: fileId, organizationId }, select: { id: true } });
      if (!file) throw new ValidationError('The PDF was not found');
    }
    if (productId) {
      const product = await prisma.product.findFirst({ where: { id: productId, organizationId }, select: { id: true } });
      if (!product) throw new ValidationError('Product not found in this organization');
    }
    if (demoLibraryItemId) {
      const demo = await prisma.demoLibraryItem.findFirst({
        where: { id: demoLibraryItemId, organizationId, status: 'ACTIVE' },
        select: { id: true }
      });
      if (!demo) throw new ValidationError('The demo was not found or is archived');
    }
  }

  private async counts(campaignIds: string[], organizationId: string): Promise<Map<string, EmailCampaignCounts>> {
    const rows = campaignIds.length
      ? await prisma.emailCampaignRecipient.groupBy({
          by: ['campaignId', 'status', 'blockReason'],
          where: { organizationId, campaignId: { in: campaignIds } },
          _count: { _all: true }
        })
      : [];
    const result = new Map<string, EmailCampaignCounts>();
    for (const id of campaignIds) result.set(id, { total: 0, ready: 0, blocked: 0, blockedByReason: {}, byStatus: {} });
    for (const row of rows) {
      const c = result.get(row.campaignId)!;
      const n = row._count._all;
      c.total += n;
      c.byStatus[row.status] = (c.byStatus[row.status] ?? 0) + n;
      if (row.status === 'READY') c.ready += n;
      if (row.status === 'BLOCKED') {
        c.blocked += n;
        const reason = row.blockReason ?? 'UNKNOWN';
        c.blockedByReason[reason] = (c.blockedByReason[reason] ?? 0) + n;
      }
    }
    return result;
  }

  private async sendStats(
    campaigns: readonly CampaignRecord[],
    organizationId: string,
    now: Date = new Date()
  ): Promise<Map<string, EmailCampaignSendStats>> {
    const ids = campaigns.map((c) => c.id);
    const rows = ids.length
      ? await prisma.emailCampaignMessage.groupBy({
          by: ['campaignId', 'status'],
          where: { organizationId, campaignId: { in: ids } },
          _count: { _all: true }
        })
      : [];
    const result = new Map<string, EmailCampaignSendStats>();
    for (const c of campaigns) {
      const stats: EmailCampaignSendStats = {
        queued: 0,
        sent: 0,
        delivered: 0,
        bounced: 0,
        complained: 0,
        failed: 0,
        skipped: 0,
        clickedContacts: 0,
        repliedContacts: 0,
        today: 0
      };
      for (const r of rows.filter((x) => x.campaignId === c.id)) {
        const n = r._count._all;
        if (['QUEUED', 'RETRY', 'SENDING'].includes(r.status)) stats.queued += n;
        // "sent" counts every email that left the mailbox, whatever happened next.
        if (['SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED'].includes(r.status)) stats.sent += n;
        if (r.status === 'DELIVERED') stats.delivered += n;
        if (r.status === 'BOUNCED') stats.bounced += n;
        if (r.status === 'COMPLAINED') stats.complained += n;
        if (r.status === 'FAILED') stats.failed += n;
        if (r.status === 'SKIPPED') stats.skipped += n;
      }
      // Also for a campaign that finished or was cancelled today; DRAFT and APPROVED have sent nothing.
      if (c.status !== EmailCampaignStatus.DRAFT && c.status !== EmailCampaignStatus.APPROVED) {
        const window = sendWindowState(
          { timezone: c.timezone, start: c.sendWindowStart, end: c.sendWindowEnd, days: c.sendDays },
          now
        );
        const since = window.openedAt ?? new Date(now.getTime() - 24 * 3600 * 1000);
        stats.today = await prisma.emailCampaignMessage.count({
          where: { organizationId, campaignId: c.id, queuedAt: { gte: since }, status: { not: 'SKIPPED' } }
        });
      }
      result.set(c.id, stats);
    }
    if (ids.length > 0) {
      const [clicked, replied] = await Promise.all([
        prisma.emailCampaignRecipient.groupBy({
          by: ['campaignId'],
          where: { organizationId, campaignId: { in: ids }, clickCount: { gt: 0 } },
          _count: { _all: true }
        }),
        prisma.emailCampaignRecipient.groupBy({
          by: ['campaignId'],
          where: { organizationId, campaignId: { in: ids }, repliedAt: { not: null } },
          _count: { _all: true }
        })
      ]);
      for (const r of clicked) result.get(r.campaignId)!.clickedContacts = r._count._all;
      for (const r of replied) result.get(r.campaignId)!.repliedContacts = r._count._all;
    }
    return result;
  }

  private toDto(c: CampaignRecord, counts: EmailCampaignCounts, sendStats: EmailCampaignSendStats): EmailCampaignDto {
    return {
      id: c.id,
      organizationId: c.organizationId,
      name: c.name,
      status: c.status as EmailCampaignStatus,
      productId: c.productId,
      productName: c.product?.name ?? null,
      demoLibraryItemId: c.demoLibraryItemId,
      demoTitle: c.demoLibraryItem?.title ?? null,
      allowedCountries: c.allowedCountries,
      unknownBasisPolicy: c.unknownBasisPolicy as UnknownBasisPolicy,
      dailyLimit: c.dailyLimit,
      timezone: c.timezone,
      sendWindowStart: c.sendWindowStart,
      sendWindowEnd: c.sendWindowEnd,
      sendDays: c.sendDays,
      pauseReason: c.pauseReason,
      trackClicks: c.trackClicks,
      trackOpens: c.trackOpens,
      file: c.file,
      sender: c.sender && { id: c.sender.id, email: c.sender.email, displayName: c.sender.displayName },
      startedAt: c.startedAt,
      pausedAt: c.pausedAt,
      completedAt: c.completedAt,
      cancelledAt: c.cancelledAt,
      approvedAt: c.approvedAt,
      approvedByName: c.approvedByUser?.name ?? null,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      steps: c.steps.map((s) => ({
        id: s.id,
        stepNumber: s.stepNumber,
        delayDays: s.delayDays,
        subjectTemplate: s.subjectTemplate,
        bodyTemplate: s.bodyTemplate
      })),
      counts,
      sendStats
    };
  }

  private async dto(id: string, organizationId: string): Promise<EmailCampaignDto> {
    const campaign = await this.load(id, organizationId);
    const counts = await this.counts([id], organizationId);
    const stats = await this.sendStats([campaign], organizationId);
    return this.toDto(campaign, counts.get(id)!, stats.get(id)!);
  }

  private templateValues(
    campaign: CampaignRecord,
    lead: { name: string; city: string; country: string; category: string }
  ): CampaignTemplateValues {
    return buildCampaignTemplateValues(
      { organizationName: campaign.organization.name, demo: campaign.demoLibraryItem, file: campaign.file },
      lead
    );
  }

  private async audit(
    tx: Prisma.TransactionClient,
    ctx: EmailCampaignContext,
    action: string,
    campaignId: string,
    after: Prisma.InputJsonValue
  ): Promise<void> {
    await tx.auditLog.create({
      data: { organizationId: ctx.organizationId, userId: ctx.userId, action, entityType: 'EmailCampaign', entityId: campaignId, after }
    });
  }

  /** Any change after approval sends the campaign back to DRAFT. */
  private readonly resetApproval = {
    status: EmailCampaignStatus.DRAFT,
    approvedAt: null,
    approvedByUserId: null,
    approvalHash: null
  };

  async create(input: CreateEmailCampaignInput, ctx: EmailCampaignContext): Promise<EmailCampaignDto> {
    const errors = templateErrors(input.steps);
    if (errors.length > 0) throw new ValidationError(errors[0], { problems: errors });
    await this.assertReferences(input.productId, input.demoLibraryItemId, input.fileId, input.senderId, ctx.organizationId);

    const id = await prisma.$transaction(async (tx) => {
      const campaign = await tx.emailCampaign.create({
        data: {
          organizationId: ctx.organizationId,
          createdByUserId: ctx.userId,
          name: input.name,
          productId: input.productId,
          demoLibraryItemId: input.demoLibraryItemId,
          allowedCountries: input.allowedCountries,
          unknownBasisPolicy: input.unknownBasisPolicy,
          dailyLimit: input.dailyLimit,
          timezone: input.timezone,
          sendWindowStart: input.sendWindowStart,
          sendWindowEnd: input.sendWindowEnd,
          sendDays: input.sendDays,
          trackClicks: input.trackClicks,
          trackOpens: input.trackOpens,
          fileId: input.fileId,
          senderId: input.senderId,
          steps: {
            // organizationId comes from the campaign (composite relation).
            create: input.steps.map((step, index) => ({
              stepNumber: index + 1,
              delayDays: step.delayDays,
              subjectTemplate: step.subjectTemplate,
              bodyTemplate: step.bodyTemplate
            }))
          }
        }
      });
      await this.audit(tx, ctx, 'email_campaign.created', campaign.id, {
        name: campaign.name,
        steps: input.steps.length,
        allowedCountries: input.allowedCountries,
        unknownBasisPolicy: input.unknownBasisPolicy
      });
      return campaign.id;
    });
    return this.dto(id, ctx.organizationId);
  }

  async list(ctx: EmailCampaignContext): Promise<EmailCampaignDto[]> {
    const campaigns = await prisma.emailCampaign.findMany({
      where: { organizationId: ctx.organizationId },
      include: campaignInclude,
      orderBy: { createdAt: 'desc' },
      take: 200
    });
    const counts = await this.counts(
      campaigns.map((c) => c.id),
      ctx.organizationId
    );
    const stats = await this.sendStats(campaigns, ctx.organizationId);
    return campaigns.map((c) => this.toDto(c, counts.get(c.id)!, stats.get(c.id)!));
  }

  async get(id: string, ctx: EmailCampaignContext): Promise<EmailCampaignDto> {
    return this.dto(id, ctx.organizationId);
  }

  async update(id: string, input: UpdateEmailCampaignInput, ctx: EmailCampaignContext): Promise<EmailCampaignDto> {
    const campaign = await this.load(id, ctx.organizationId);
    this.assertEditable(campaign);
    if (input.steps) {
      const errors = templateErrors(input.steps);
      if (errors.length > 0) throw new ValidationError(errors[0], { problems: errors });
    }
    await this.assertReferences(input.productId, input.demoLibraryItemId, input.fileId, input.senderId, ctx.organizationId);
    const start = input.sendWindowStart ?? campaign.sendWindowStart;
    const end = input.sendWindowEnd ?? campaign.sendWindowEnd;
    const minutes = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
    if (minutes(end) - minutes(start) < 60) {
      throw new ValidationError('The sending window must be at least one hour, ending after it starts');
    }

    await prisma.$transaction(async (tx) => {
      const data: Prisma.EmailCampaignUncheckedUpdateManyInput = { ...this.resetApproval };
      if (input.name !== undefined) data.name = input.name;
      if (input.productId !== undefined) data.productId = input.productId;
      if (input.demoLibraryItemId !== undefined) data.demoLibraryItemId = input.demoLibraryItemId;
      if (input.allowedCountries !== undefined) data.allowedCountries = input.allowedCountries;
      if (input.unknownBasisPolicy !== undefined) data.unknownBasisPolicy = input.unknownBasisPolicy;
      if (input.dailyLimit !== undefined) data.dailyLimit = input.dailyLimit;
      if (input.timezone !== undefined) data.timezone = input.timezone;
      if (input.sendWindowStart !== undefined) data.sendWindowStart = input.sendWindowStart;
      if (input.sendWindowEnd !== undefined) data.sendWindowEnd = input.sendWindowEnd;
      if (input.sendDays !== undefined) data.sendDays = input.sendDays;
      if (input.trackClicks !== undefined) data.trackClicks = input.trackClicks;
      if (input.trackOpens !== undefined) data.trackOpens = input.trackOpens;
      if (input.fileId !== undefined) data.fileId = input.fileId;
      if (input.senderId !== undefined) data.senderId = input.senderId;

      // Guarded on status, so a campaign that started meanwhile is not changed.
      const updated = await tx.emailCampaign.updateMany({
        where: { id, organizationId: ctx.organizationId, status: { in: EDITABLE as string[] } },
        data
      });
      if (updated.count === 0) throw new ConflictError('The campaign changed meanwhile; reload it');

      if (input.steps) {
        await tx.emailCampaignStep.deleteMany({ where: { campaignId: id, organizationId: ctx.organizationId } });
        await tx.emailCampaignStep.createMany({
          data: input.steps.map((step, index) => ({
            organizationId: ctx.organizationId,
            campaignId: id,
            stepNumber: index + 1,
            delayDays: step.delayDays,
            subjectTemplate: step.subjectTemplate,
            bodyTemplate: step.bodyTemplate
          }))
        });
      }
      await this.audit(tx, ctx, 'email_campaign.updated', id, {
        fields: Object.keys(input).filter((k) => (input as Record<string, unknown>)[k] !== undefined),
        approvalReset: campaign.status === EmailCampaignStatus.APPROVED
      });
    });

    await this.recheck(id, ctx.organizationId);
    return this.dto(id, ctx.organizationId);
  }

  async addRecipients(
    id: string,
    leadIds: readonly string[],
    ctx: EmailCampaignContext
  ): Promise<{ added: number; alreadyInCampaign: number; notFound: number; campaign: EmailCampaignDto }> {
    const campaign = await this.load(id, ctx.organizationId);
    this.assertEditable(campaign);

    const leads = await prisma.lead.findMany({
      where: { id: { in: leadIds as string[] }, organizationId: ctx.organizationId },
      select: { id: true }
    });
    const existing = await prisma.emailCampaignRecipient.findMany({
      where: { campaignId: id, organizationId: ctx.organizationId, leadId: { in: leads.map((l) => l.id) } },
      select: { leadId: true }
    });
    const existingIds = new Set(existing.map((e) => e.leadId));
    const leadIdsInOrg = new Set(leads.map((l) => l.id));
    const toAdd = Array.from(new Set(leadIds)).filter((leadId) => leadIdsInOrg.has(leadId) && !existingIds.has(leadId));
    const addedAt = Date.now();

    await prisma.$transaction(async (tx) => {
      if (toAdd.length > 0) {
        await tx.emailCampaignRecipient.createMany({
          // Increasing timestamps keep the order contacts were added in, which decides
          // which of two contacts sharing an email keeps it (the first one).
          data: toAdd.map((leadId, index) => ({
            organizationId: ctx.organizationId,
            campaignId: id,
            leadId,
            status: 'READY',
            createdAt: new Date(addedAt + index)
          })),
          skipDuplicates: true
        });
        await tx.emailCampaign.updateMany({
          where: { id, organizationId: ctx.organizationId, status: { in: EDITABLE as string[] } },
          data: this.resetApproval
        });
      }
      await this.audit(tx, ctx, 'email_campaign.recipients_added', id, { added: toAdd.length, requested: leadIds.length });
    });

    await this.recheck(id, ctx.organizationId);
    return {
      added: toAdd.length,
      alreadyInCampaign: existingIds.size,
      notFound: leadIds.length - leads.length,
      campaign: await this.dto(id, ctx.organizationId)
    };
  }

  async removeRecipient(id: string, recipientId: string, ctx: EmailCampaignContext): Promise<EmailCampaignDto> {
    const campaign = await this.load(id, ctx.organizationId);
    this.assertEditable(campaign);
    await prisma.$transaction(async (tx) => {
      const removed = await tx.emailCampaignRecipient.deleteMany({
        where: { id: recipientId, campaignId: id, organizationId: ctx.organizationId }
      });
      if (removed.count === 0) throw new NotFoundError('Recipient not found in this campaign');
      await tx.emailCampaign.updateMany({
        where: { id, organizationId: ctx.organizationId, status: { in: EDITABLE as string[] } },
        data: this.resetApproval
      });
      await this.audit(tx, ctx, 'email_campaign.recipient_removed', id, { recipientId });
    });
    // Removing one address can clear a DUPLICATE_EMAIL block on another.
    await this.recheck(id, ctx.organizationId);
    return this.dto(id, ctx.organizationId);
  }

  /**
   * Re-evaluates every recipient: email, suppression, country, lawful basis,
   * duplicates and template fields. Writes grouped updates.
   */
  async recheck(id: string, organizationId: string): Promise<void> {
    const campaign = await this.load(id, organizationId);
    // Once sending started, statuses belong to the sender; it re-checks every email itself.
    if (!EDITABLE.includes(campaign.status)) return;
    const recipients = await prisma.emailCampaignRecipient.findMany({
      where: { campaignId: id, organizationId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        email: true,
        status: true,
        blockReason: true,
        blockDetail: true,
        lead: {
          select: {
            id: true,
            name: true,
            city: true,
            country: true,
            category: true,
            lawfulBasis: true,
            primaryEmail: true,
            contacts: { where: { type: 'EMAIL' }, select: { type: true, normalizedValue: true, status: true, isPrimary: true } }
          }
        }
      }
    });
    if (recipients.length === 0) return;

    const suppressed = await suppressionService.findSuppressedLeadIds(
      recipients.map((r) => r.lead.id),
      organizationId
    );
    const seenEmails = new Set<string>();
    const groups = new Map<string, { ids: string[]; email: string | null; status: string; reason: string | null; detail: string | null }>();
    const now = new Date();

    for (const r of recipients) {
      const email = pickRecipientEmail(r.lead);
      const result = checkCampaignRecipient({
        email,
        country: r.lead.country,
        lawfulBasis: r.lead.lawfulBasis,
        isSuppressed: suppressed.has(r.lead.id),
        isDuplicateEmail: email ? seenEmails.has(email) : false,
        allowedCountries: campaign.allowedCountries,
        unknownBasisPolicy: campaign.unknownBasisPolicy as UnknownBasisPolicy,
        templateValues: this.templateValues(campaign, r.lead),
        templates: campaign.steps
      });
      if (email && result.reason !== 'DUPLICATE_EMAIL') seenEmails.add(email);

      // After approval a check may block a contact (e.g. newly suppressed) but never
      // unblock one: only contacts a person approved may be emailed.
      const keepBlocked = campaign.status === EmailCampaignStatus.APPROVED && r.status === 'BLOCKED' && result.status === 'READY';
      const outcome = keepBlocked
        ? { email: r.email, status: r.status, reason: r.blockReason, detail: r.blockDetail }
        : { email, status: result.status, reason: result.reason, detail: result.detail };

      const key = JSON.stringify([outcome.email, outcome.status, outcome.reason, outcome.detail]);
      const group = groups.get(key) ?? { ids: [], ...outcome };
      group.ids.push(r.id);
      groups.set(key, group);
    }

    await prisma.$transaction(
      Array.from(groups.values()).map((g) =>
        prisma.emailCampaignRecipient.updateMany({
          where: { id: { in: g.ids }, campaignId: id, organizationId },
          data: { email: g.email, status: g.status, blockReason: g.reason, blockDetail: g.detail, checkedAt: now }
        })
      )
    );
  }

  async listRecipients(
    id: string,
    query: ListEmailCampaignRecipientsQuery,
    ctx: EmailCampaignContext
  ): Promise<{ recipients: EmailCampaignRecipientDto[]; total: number; page: number; totalPages: number }> {
    await this.load(id, ctx.organizationId);
    const where: Prisma.EmailCampaignRecipientWhereInput = {
      campaignId: id,
      organizationId: ctx.organizationId,
      ...(query.status !== 'ALL' ? { status: query.status } : {})
    };
    const [total, rows] = await Promise.all([
      prisma.emailCampaignRecipient.count({ where }),
      prisma.emailCampaignRecipient.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: { lead: { select: { name: true, country: true, city: true } } }
      })
    ]);
    return {
      recipients: rows.map((r) => ({
        id: r.id,
        leadId: r.leadId,
        businessName: r.lead.name,
        country: r.lead.country,
        city: r.lead.city,
        email: r.email,
        status: r.status,
        blockReason: r.blockReason,
        blockDetail: r.blockDetail,
        currentStep: r.currentStep,
        nextSendAt: r.nextSendAt,
        lastSentAt: r.lastSentAt,
        clickCount: r.clickCount,
        firstClickedAt: r.firstClickedAt,
        openCount: r.openCount,
        fileViewCount: r.fileViewCount,
        repliedAt: r.repliedAt
      })),
      total,
      page: query.page,
      totalPages: Math.max(1, Math.ceil(total / query.limit))
    };
  }

  async preview(id: string, recipientId: string, ctx: EmailCampaignContext): Promise<EmailCampaignPreviewDto> {
    const campaign = await this.load(id, ctx.organizationId);
    const recipient = await prisma.emailCampaignRecipient.findFirst({
      where: { id: recipientId, campaignId: id, organizationId: ctx.organizationId },
      include: { lead: { select: { id: true, name: true, city: true, country: true, category: true } } }
    });
    if (!recipient) throw new NotFoundError('Recipient not found in this campaign');

    const rendered = renderCampaignEmails(campaign.steps, this.templateValues(campaign, recipient.lead));
    return {
      recipientId: recipient.id,
      leadId: recipient.leadId,
      businessName: recipient.lead.name,
      email: recipient.email,
      status: recipient.status,
      blockReason: recipient.blockReason,
      blockDetail: recipient.blockDetail,
      emails: rendered.map((e) => ({
        ...e,
        delayDays: campaign.steps.find((s) => s.stepNumber === e.stepNumber)?.delayDays ?? 0
      })),
      footerPreview: CAMPAIGN_FOOTER_PREVIEW
    };
  }

  private async computeReview(id: string, organizationId: string): Promise<EmailCampaignReviewDto> {
    await this.recheck(id, organizationId);
    const campaign = await this.load(id, organizationId);
    const counts = (await this.counts([id], organizationId)).get(id)!;
    const ready = await prisma.emailCampaignRecipient.findMany({
      where: { campaignId: id, organizationId, status: 'READY' },
      select: { leadId: true }
    });

    const problems: string[] = [];
    if (!EDITABLE.includes(campaign.status)) problems.push(`The campaign is ${campaign.status.toLowerCase()}`);
    if (campaign.steps.length === 0) problems.push('Add the first email');
    problems.push(...templateErrors(campaign.steps));
    if (campaign.demoLibraryItemId && campaign.demoLibraryItem?.status !== 'ACTIVE') problems.push('The chosen demo is archived');
    const linksPdf = campaign.steps.some((s) => findTemplatePlaceholders(s.bodyTemplate).some((p) => p.name === 'pdf_link'));
    if (campaign.file && !linksPdf) problems.push('A PDF is chosen, but no email contains {{pdf_link}}');
    if (campaign.file && linksPdf && !isTrackingReady()) {
      problems.push('The PDF cannot be sent yet: customers can open it only when the app is online (PUBLIC_API_URL)');
    }
    if (campaign.sender && !isSenderUsable(campaign.sender)) problems.push(SENDER_PROBLEM);
    if (counts.ready === 0) problems.push('No contact is ready to receive this campaign');

    const reviewHash = computeCampaignApprovalHash({
      name: campaign.name,
      productId: campaign.productId,
      demoLibraryItemId: campaign.demoLibraryItemId,
      allowedCountries: campaign.allowedCountries,
      unknownBasisPolicy: campaign.unknownBasisPolicy,
      dailyLimit: campaign.dailyLimit,
      steps: campaign.steps,
      readyLeadIds: ready.map((r) => r.leadId),
      schedule: {
        timezone: campaign.timezone,
        start: campaign.sendWindowStart,
        end: campaign.sendWindowEnd,
        days: campaign.sendDays
      },
      trackClicks: campaign.trackClicks,
      trackOpens: campaign.trackOpens,
      fileId: campaign.fileId,
      sender: campaign.sender
    });
    return { campaignId: id, counts, reviewHash, canApprove: problems.length === 0, problems };
  }

  async review(id: string, ctx: EmailCampaignContext): Promise<EmailCampaignReviewDto> {
    return this.computeReview(id, ctx.organizationId);
  }

  async approve(id: string, input: ApproveEmailCampaignInput, ctx: EmailCampaignContext): Promise<EmailCampaignDto> {
    const review = await this.computeReview(id, ctx.organizationId);
    if (!review.canApprove) throw new ValidationError(review.problems[0], { problems: review.problems });
    if (review.reviewHash !== input.reviewHash) {
      throw new ConflictError('The campaign changed after your review; review it again', { reason: 'CAMPAIGN_CHANGED' });
    }

    await prisma.$transaction(async (tx) => {
      const updated = await tx.emailCampaign.updateMany({
        where: { id, organizationId: ctx.organizationId, status: { in: EDITABLE as string[] } },
        data: {
          status: EmailCampaignStatus.APPROVED,
          approvedAt: new Date(),
          approvedByUserId: ctx.userId,
          approvalHash: review.reviewHash
        }
      });
      if (updated.count === 0) throw new ConflictError('The campaign changed meanwhile; reload it');
      await this.audit(tx, ctx, 'email_campaign.approved', id, {
        approvalHash: review.reviewHash,
        ready: review.counts.ready,
        blocked: review.counts.blocked
      });
    });
    return this.dto(id, ctx.organizationId);
  }

  /** APPROVED → RUNNING. READY contacts become ACTIVE; the worker starts sending in the window. */
  async start(id: string, ctx: EmailCampaignContext): Promise<EmailCampaignDto> {
    const campaign = await this.load(id, ctx.organizationId);
    if (campaign.status !== EmailCampaignStatus.APPROVED || !campaign.approvalHash) {
      throw new ConflictError('Only an approved campaign can be started', { status: campaign.status });
    }
    if (campaign.sender && !isSenderUsable(campaign.sender)) throw new ValidationError(SENDER_PROBLEM);
    const now = new Date();
    await prisma.$transaction(async (tx) => {
      const updated = await tx.emailCampaign.updateMany({
        where: { id, organizationId: ctx.organizationId, status: EmailCampaignStatus.APPROVED },
        data: { status: EmailCampaignStatus.RUNNING, startedAt: now, pauseReason: null, pausedAt: null }
      });
      if (updated.count === 0) throw new ConflictError('The campaign changed meanwhile; reload it');
      const activated = await tx.emailCampaignRecipient.updateMany({
        where: { campaignId: id, organizationId: ctx.organizationId, status: 'READY' },
        data: { status: 'ACTIVE', currentStep: 0, nextSendAt: now }
      });
      if (activated.count === 0) throw new ValidationError('No contact is ready to receive this campaign');
      await this.audit(tx, ctx, 'email_campaign.started', id, { contacts: activated.count, approvalHash: campaign.approvalHash });
    });
    return this.dto(id, ctx.organizationId);
  }

  async pause(id: string, input: PauseEmailCampaignInput, ctx: EmailCampaignContext): Promise<EmailCampaignDto> {
    const campaign = await this.load(id, ctx.organizationId);
    if (campaign.status !== EmailCampaignStatus.RUNNING) {
      throw new ConflictError('Only a sending campaign can be paused', { status: campaign.status });
    }
    const reason = input.reason ? `Paused by a team member: ${input.reason}` : 'Paused by a team member';
    const paused = await pauseEmailCampaign(prisma, { campaignId: id, organizationId: ctx.organizationId, reason, userId: ctx.userId });
    if (!paused) throw new ConflictError('The campaign changed meanwhile; reload it');
    return this.dto(id, ctx.organizationId);
  }

  async resume(id: string, ctx: EmailCampaignContext): Promise<EmailCampaignDto> {
    const campaign = await this.load(id, ctx.organizationId);
    if (campaign.status !== EmailCampaignStatus.PAUSED) {
      throw new ConflictError('Only a paused campaign can be resumed', { status: campaign.status });
    }
    if (campaign.sender && !isSenderUsable(campaign.sender)) throw new ValidationError(SENDER_PROBLEM);
    await prisma.$transaction(async (tx) => {
      const updated = await tx.emailCampaign.updateMany({
        where: { id, organizationId: ctx.organizationId, status: EmailCampaignStatus.PAUSED },
        data: { status: EmailCampaignStatus.RUNNING, pauseReason: null, pausedAt: null }
      });
      if (updated.count === 0) throw new ConflictError('The campaign changed meanwhile; reload it');
      await this.audit(tx, ctx, 'email_campaign.resumed', id, { previousPauseReason: campaign.pauseReason });
    });
    return this.dto(id, ctx.organizationId);
  }

  /** Stops the campaign for good: no further email of any step goes out. */
  async cancel(id: string, ctx: EmailCampaignContext): Promise<EmailCampaignDto> {
    const campaign = await this.load(id, ctx.organizationId);
    const cancellable: string[] = [
      EmailCampaignStatus.DRAFT,
      EmailCampaignStatus.APPROVED,
      EmailCampaignStatus.RUNNING,
      EmailCampaignStatus.PAUSED
    ];
    if (!cancellable.includes(campaign.status)) {
      throw new ConflictError('This campaign is already finished', { status: campaign.status });
    }
    const now = new Date();
    await prisma.$transaction(async (tx) => {
      const updated = await tx.emailCampaign.updateMany({
        where: { id, organizationId: ctx.organizationId, status: { in: cancellable } },
        data: { status: EmailCampaignStatus.CANCELLED, cancelledAt: now }
      });
      if (updated.count === 0) throw new ConflictError('The campaign changed meanwhile; reload it');
      const stopped = await tx.emailCampaignRecipient.updateMany({
        where: { campaignId: id, organizationId: ctx.organizationId, status: 'ACTIVE' },
        data: { status: 'CANCELLED', nextSendAt: null, finishedAt: now }
      });
      const dropped = await tx.emailCampaignMessage.updateMany({
        where: { campaignId: id, organizationId: ctx.organizationId, status: { in: ['QUEUED', 'RETRY'] } },
        data: { status: 'SKIPPED', errorCode: 'CANCELLED', safeError: 'The campaign was cancelled', retryAt: null }
      });
      await this.audit(tx, ctx, 'email_campaign.cancelled', id, {
        previousStatus: campaign.status,
        contactsStopped: stopped.count,
        emailsDropped: dropped.count
      });
    });
    return this.dto(id, ctx.organizationId);
  }
}

export const emailCampaignService = new EmailCampaignService();

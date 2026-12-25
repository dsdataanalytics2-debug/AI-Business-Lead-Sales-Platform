/**
 * M10 step E: replies to email campaigns and our answers.
 *
 * Rule 2.1.7: an answer written by AI stays a draft until a person approves
 * its exact text. This service never sends; the worker sends APPROVED answers.
 * Rule 2.1.2: no draft and no approval for a suppressed contact (409).
 * Every query is scoped by organization; every change writes an AuditLog row.
 */
import prisma, { Prisma } from '@leadmate/db';
import {
  ErrorCodes,
  GEMINI_DEFAULT_MODEL,
  type ApproveCampaignAnswerInput,
  type CampaignAnswerDto,
  type CampaignAnswerSource,
  type CampaignAnswerStatus,
  type CampaignReplyDetailDto,
  type CampaignReplyListDto,
  type CampaignReplyListItemDto,
  type CampaignReplyStatus,
  type ListCampaignRepliesQuery,
  type ReplyClassificationCategory,
  type SaveCampaignAnswerInput
} from '@leadmate/shared';
import {
  answerSubject,
  buildReplyDraftPrompt,
  checkReplyDraft,
  fallbackReplyDraft,
  findSuppressedCampaignLeadIds,
  replyDraftOutputSchema,
  REPLY_ANSWER_PLACEHOLDER,
  REPLY_DRAFT_SYSTEM_INSTRUCTION,
  type ReplyDraftFacts,
  type ReplyDraftOutput
} from '@leadmate/core';
import { getAiProvider, type AIProvider } from '@leadmate/ai';
import { AppError, ConflictError, NotFoundError, ValidationError } from '../lib/errors.js';
import { logger } from '../middleware/logger.js';
import { aiSettingsService } from './ai-settings.service.js';

export interface CampaignReplyContext {
  organizationId: string;
  userId: string;
}

const AI_TIMEOUT_MS = 30_000;
/** States in which the text may still change. */
const EDITABLE = ['DRAFT', 'FAILED'];

const listInclude = {
  campaign: { select: { name: true } },
  recipient: { select: { leadId: true, lead: { select: { name: true, city: true, country: true, category: true } } } },
  answer: { select: { status: true } }
} satisfies Prisma.EmailCampaignReplyInclude;

const detailInclude = {
  ...listInclude,
  campaign: {
    select: {
      name: true,
      organization: { select: { name: true } },
      product: { select: { name: true, description: true, sellingPrice: true, currency: true, minimumOrderQuantity: true } },
      demoLibraryItem: { select: { title: true, demoUrl: true, status: true } }
    }
  },
  message: { select: { subject: true, body: true } },
  answer: { include: { approvedByUser: { select: { name: true } } } }
} satisfies Prisma.EmailCampaignReplyInclude;

type ReplyRow = Prisma.EmailCampaignReplyGetPayload<{ include: typeof listInclude }>;
type ReplyDetail = Prisma.EmailCampaignReplyGetPayload<{ include: typeof detailInclude }>;

function toItem(r: ReplyRow | ReplyDetail): CampaignReplyListItemDto {
  return {
    id: r.id,
    campaignId: r.campaignId,
    campaignName: r.campaign.name,
    recipientId: r.recipientId,
    leadId: r.recipient.leadId,
    businessName: r.recipient.lead.name,
    fromEmail: r.fromEmail,
    subject: r.subject,
    snippet: (r.bodyText ?? '').replace(/\s+/g, ' ').trim().slice(0, 160),
    classification: r.classification as ReplyClassificationCategory | null,
    isAutoReply: r.isAutoReply,
    status: r.status as CampaignReplyStatus,
    receivedAt: r.receivedAt,
    answerStatus: (r.answer?.status as CampaignAnswerStatus | undefined) ?? null
  };
}

export class CampaignReplyService {
  constructor(
    private readonly deps: {
      provider?: Pick<AIProvider, 'generateStructured'>;
      aiContext?: (organizationId: string) => Promise<{ apiKey?: string; model: string; isEnabled: boolean }>;
    } = {}
  ) {}

  async list(query: ListCampaignRepliesQuery, ctx: CampaignReplyContext): Promise<CampaignReplyListDto> {
    const scope: Prisma.EmailCampaignReplyWhereInput = {
      organizationId: ctx.organizationId,
      ...(query.campaignId ? { campaignId: query.campaignId } : {})
    };
    const where = { ...scope, ...(query.status !== 'ALL' ? { status: query.status } : {}) };
    const [groups, rows] = await Promise.all([
      prisma.emailCampaignReply.groupBy({ by: ['status'], where: scope, _count: { _all: true } }),
      prisma.emailCampaignReply.findMany({
        where,
        orderBy: [{ receivedAt: 'desc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: listInclude
      })
    ]);
    const counts: Record<CampaignReplyStatus, number> = { OPEN: 0, ANSWERED: 0, CLOSED: 0 };
    for (const g of groups) counts[g.status as CampaignReplyStatus] = g._count._all;
    const total = query.status === 'ALL' ? counts.OPEN + counts.ANSWERED + counts.CLOSED : counts[query.status];
    return { replies: rows.map(toItem), counts, total, page: query.page, totalPages: Math.max(1, Math.ceil(total / query.limit)) };
  }

  private async load(id: string, organizationId: string): Promise<ReplyDetail> {
    const reply = await prisma.emailCampaignReply.findFirst({ where: { id, organizationId }, include: detailInclude });
    if (!reply) throw new NotFoundError('Reply not found');
    return reply;
  }

  private async isSuppressed(reply: ReplyDetail): Promise<boolean> {
    const leadId = reply.recipient.leadId;
    const hits = await findSuppressedCampaignLeadIds(prisma, [leadId], reply.organizationId, new Map([[leadId, reply.fromEmail]]));
    return hits.size > 0;
  }

  private async assertAnswerable(reply: ReplyDetail, action: string): Promise<void> {
    if (await this.isSuppressed(reply)) {
      throw new AppError(ErrorCodes.SUPPRESSED_CONTACT, `This contact is on the suppression list; ${action} is blocked.`, 409);
    }
    if (reply.isAutoReply) throw new ConflictError('This is an automatic answer; there is nobody to reply to');
    if (reply.answer && !EDITABLE.includes(reply.answer.status)) {
      throw new ConflictError('This answer is already approved or sent', { status: reply.answer.status });
    }
  }

  async get(id: string, ctx: CampaignReplyContext): Promise<CampaignReplyDetailDto> {
    const reply = await this.load(id, ctx.organizationId);
    const [suppressed, messages, replies] = await Promise.all([
      this.isSuppressed(reply),
      prisma.emailCampaignMessage.findMany({
        where: { organizationId: ctx.organizationId, recipientId: reply.recipientId, sentAt: { not: null } },
        select: { subject: true, body: true, sentAt: true }
      }),
      prisma.emailCampaignReply.findMany({
        where: { organizationId: ctx.organizationId, recipientId: reply.recipientId },
        select: {
          subject: true,
          bodyText: true,
          receivedAt: true,
          isAutoReply: true,
          answer: { select: { subject: true, body: true, sentAt: true, status: true } }
        }
      })
    ]);

    const conversation: CampaignReplyDetailDto['conversation'] = [
      ...messages.map((m) => ({ kind: 'OUR_EMAIL' as const, at: m.sentAt!, subject: m.subject, body: m.body ?? '' })),
      ...replies.map((r) => ({
        kind: r.isAutoReply ? ('AUTO_REPLY' as const) : ('REPLY' as const),
        at: r.receivedAt,
        subject: r.subject,
        body: r.bodyText ?? ''
      })),
      ...replies
        .filter((r) => r.answer?.status === 'SENT' && r.answer.sentAt)
        .map((r) => ({ kind: 'OUR_ANSWER' as const, at: r.answer!.sentAt!, subject: r.answer!.subject, body: r.answer!.body }))
    ].sort((a, b) => a.at.getTime() - b.at.getTime());

    return {
      ...toItem(reply),
      city: reply.recipient.lead.city,
      country: reply.recipient.lead.country,
      conversation,
      answer: reply.answer ? this.toAnswer(reply.answer) : null,
      suppressed,
      cannotAnswerReason: suppressed
        ? 'This contact asked for no more email or is on the suppression list.'
        : reply.isAutoReply
          ? 'This is an automatic answer; there is nobody to reply to.'
          : null
    };
  }

  private toAnswer(a: NonNullable<ReplyDetail['answer']>): CampaignAnswerDto {
    return {
      id: a.id,
      status: a.status as CampaignAnswerStatus,
      source: a.source as CampaignAnswerSource,
      model: a.model,
      subject: a.subject,
      body: a.body,
      warnings: a.warnings,
      toEmail: a.toEmail,
      approvedAt: a.approvedAt,
      approvedByName: a.approvedByUser?.name ?? null,
      sentAt: a.sentAt,
      safeError: a.safeError,
      updatedAt: a.updatedAt
    };
  }

  private facts(reply: ReplyDetail): ReplyDraftFacts {
    const { campaign, recipient } = reply;
    const demo = campaign.demoLibraryItem?.status === 'ACTIVE' ? campaign.demoLibraryItem : null;
    return {
      senderCompany: campaign.organization.name,
      contactCompany: recipient.lead.name,
      contactCategory: recipient.lead.category,
      contactCity: recipient.lead.city,
      product: campaign.product
        ? {
            name: campaign.product.name,
            description: campaign.product.description,
            price: campaign.product.sellingPrice?.toString() ?? null,
            currency: campaign.product.currency,
            minimumOrderQuantity: campaign.product.minimumOrderQuantity
          }
        : null,
      demo: demo ? { title: demo.title, url: demo.demoUrl } : null
    };
  }

  /** Writes (or rewrites) a draft with AI; a simple frame when AI is off or fails. Nothing is sent. */
  async generateDraft(id: string, ctx: CampaignReplyContext): Promise<CampaignReplyDetailDto> {
    const reply = await this.load(id, ctx.organizationId);
    await this.assertAnswerable(reply, 'writing an answer');
    const facts = this.facts(reply);

    const ai = await (this.deps.aiContext ?? ((org: string) => aiSettingsService.getActiveAiContext(org)))(ctx.organizationId);
    let draft: { source: CampaignAnswerSource; model: string | null; body: string; warnings: string[] };
    if (!ai.isEnabled || !ai.apiKey) {
      draft = {
        source: 'TEMPLATE',
        model: null,
        body: fallbackReplyDraft(facts),
        warnings: ['AI is not set up (Settings → AI Models). Write the answer yourself.']
      };
    } else {
      const model = ai.model || GEMINI_DEFAULT_MODEL;
      const prompt = buildReplyDraftPrompt({
        facts,
        sentSubject: reply.message?.subject ?? null,
        sentBody: reply.message?.body ?? null,
        replyText: reply.bodyText ?? ''
      });
      try {
        const provider = this.deps.provider ?? getAiProvider();
        const result = await provider.generateStructured<ReplyDraftOutput>(
          prompt,
          replyDraftOutputSchema as unknown as Parameters<typeof provider.generateStructured<ReplyDraftOutput>>[1],
          {
            apiKey: ai.apiKey,
            model,
            systemInstruction: REPLY_DRAFT_SYSTEM_INSTRUCTION,
            temperature: 0.3,
            maxOutputTokens: 2000,
            signal: AbortSignal.timeout(AI_TIMEOUT_MS)
          }
        );
        await this.recordUsage(ctx.organizationId, result.model, (result.usage?.inputTokens ?? Math.ceil(prompt.length / 4)) + (result.usage?.outputTokens ?? 0));
        draft = {
          source: 'AI',
          model: result.model,
          body: result.data.body,
          warnings: checkReplyDraft(result.data.body, facts, result.data.missingFacts)
        };
      } catch (err) {
        logger.warn({ replyId: id, errorName: (err as Error).name }, 'AI answer draft failed');
        draft = {
          source: 'TEMPLATE',
          model: null,
          body: fallbackReplyDraft(facts),
          warnings: ['The AI could not write a draft this time. Try again or write the answer yourself.']
        };
      }
    }
    await this.writeAnswer(reply, { ...draft, subject: answerSubject(reply.subject, reply.message?.subject ?? null) }, ctx, 'campaign_reply.draft_generated');
    return this.get(id, ctx);
  }

  async saveAnswer(id: string, input: SaveCampaignAnswerInput, ctx: CampaignReplyContext): Promise<CampaignReplyDetailDto> {
    const reply = await this.load(id, ctx.organizationId);
    await this.assertAnswerable(reply, 'writing an answer');
    await this.writeAnswer(reply, { ...input, ...this.authorship(reply, input.body), warnings: checkReplyDraft(input.body, this.facts(reply)) }, ctx, 'campaign_reply.answer_saved');
    return this.get(id, ctx);
  }

  /** An AI text a person changed still counts as AI-written; a text from scratch does not. */
  private authorship(reply: ReplyDetail, body: string): { source: CampaignAnswerSource; model: string | null } {
    const current = reply.answer;
    if (current?.source === 'AI') return { source: 'AI', model: current.model };
    return { source: current?.source === 'TEMPLATE' && current.body === body ? 'TEMPLATE' : 'PERSON', model: null };
  }

  private async writeAnswer(
    reply: ReplyDetail,
    text: { subject: string; body: string; source: CampaignAnswerSource; model: string | null; warnings: string[] },
    ctx: CampaignReplyContext,
    action: string,
    approval?: { approvedAt: Date }
  ): Promise<void> {
    const data = {
      ...text,
      toEmail: reply.fromEmail,
      status: approval ? 'APPROVED' : 'DRAFT',
      approvedAt: approval?.approvedAt ?? null,
      approvedByUserId: approval ? ctx.userId : null,
      attemptCount: 0,
      retryAt: null,
      errorCode: null,
      safeError: null
    };
    const conflict = () => new ConflictError('Someone else changed this answer. Reload and look again.');
    try {
      await prisma.$transaction(async (tx) => {
        if (reply.answer) {
          const updated = await tx.emailCampaignAnswer.updateMany({
            // updatedAt: two people editing at once must not overwrite each other silently.
            where: { id: reply.answer.id, organizationId: ctx.organizationId, status: { in: EDITABLE }, updatedAt: reply.answer.updatedAt },
            data
          });
          if (updated.count === 0) throw conflict();
        } else {
          await tx.emailCampaignAnswer.create({
            data: { ...data, organizationId: ctx.organizationId, replyId: reply.id, createdByUserId: ctx.userId }
          });
        }
        await tx.emailCampaignReply.update({ where: { id: reply.id }, data: { status: 'OPEN', closedAt: null } });
        await this.audit(tx, ctx, action, reply.id, { source: text.source, model: text.model });
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw conflict();
      throw err;
    }
  }

  /** Approves the exact text in the request. The worker sends it at its next tick. */
  async approve(id: string, input: ApproveCampaignAnswerInput, ctx: CampaignReplyContext): Promise<CampaignReplyDetailDto> {
    const reply = await this.load(id, ctx.organizationId);
    await this.assertAnswerable(reply, 'answering');
    if (input.body.includes(REPLY_ANSWER_PLACEHOLDER)) {
      throw new ValidationError(`Replace "${REPLY_ANSWER_PLACEHOLDER}" with your answer first`);
    }
    await this.writeAnswer(
      reply,
      { subject: input.subject, body: input.body, ...this.authorship(reply, input.body), warnings: checkReplyDraft(input.body, this.facts(reply)) },
      ctx,
      'campaign_reply.answer_approved',
      { approvedAt: new Date() }
    );
    return this.get(id, ctx);
  }

  /** Takes an approval back while the worker has not picked the answer up. */
  async withdraw(id: string, ctx: CampaignReplyContext): Promise<CampaignReplyDetailDto> {
    await this.load(id, ctx.organizationId);
    await prisma.$transaction(async (tx) => {
      const updated = await tx.emailCampaignAnswer.updateMany({
        where: { replyId: id, organizationId: ctx.organizationId, status: 'APPROVED' },
        data: { status: 'DRAFT', approvedAt: null, approvedByUserId: null, retryAt: null, errorCode: null, safeError: null }
      });
      if (updated.count === 0) throw new ConflictError('This answer is not waiting to be sent any more');
      await this.audit(tx, ctx, 'campaign_reply.answer_withdrawn', id, {});
    });
    return this.get(id, ctx);
  }

  /** Marks a reply as handled without an answer, or puts it back on the list. */
  async setClosed(id: string, closed: boolean, ctx: CampaignReplyContext): Promise<CampaignReplyDetailDto> {
    const reply = await this.load(id, ctx.organizationId);
    if (closed && reply.answer && ['APPROVED', 'SENDING'].includes(reply.answer.status)) {
      throw new ConflictError('An approved answer is waiting to be sent. Withdraw it first.');
    }
    const status = closed ? 'CLOSED' : reply.answer?.status === 'SENT' ? 'ANSWERED' : 'OPEN';
    await prisma.$transaction(async (tx) => {
      await tx.emailCampaignReply.update({ where: { id: reply.id }, data: { status, closedAt: closed ? new Date() : null } });
      await this.audit(tx, ctx, closed ? 'campaign_reply.closed' : 'campaign_reply.reopened', id, {});
    });
    return this.get(id, ctx);
  }

  private async audit(tx: Prisma.TransactionClient, ctx: CampaignReplyContext, action: string, id: string, after: Prisma.InputJsonObject): Promise<void> {
    await tx.auditLog.create({
      data: { organizationId: ctx.organizationId, userId: ctx.userId, action, entityType: 'EmailCampaignReply', entityId: id, after }
    });
  }

  private async recordUsage(organizationId: string, model: string, tokens: number): Promise<void> {
    await prisma.usageLedger
      .create({
        data: {
          organizationId,
          provider: `gemini:${model}`,
          operation: 'ai.campaign_reply_draft',
          units: Math.max(tokens, 1),
          unitType: 'TOKENS',
          costAmountMinor: 0,
          currency: 'BDT',
          isEstimate: false
        }
      })
      .catch(() => undefined); // Usage logging never blocks the draft.
  }
}

export const campaignReplyService = new CampaignReplyService();

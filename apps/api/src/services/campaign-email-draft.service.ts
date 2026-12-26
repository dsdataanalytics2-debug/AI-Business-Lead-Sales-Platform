/**
 * AI draft of a campaign email. It returns text and saves nothing: the person
 * edits it, and the campaign is reviewed and approved like any other (rule 2.1.7).
 * Contacts are never sent to the AI, only product facts and country names.
 */
import prisma from '@leadmate/db';
import { DRAFT_LANGUAGES, ErrorCodes, GEMINI_DEFAULT_MODEL, type CampaignEmailDraftDto, type CampaignEmailDraftInput } from '@leadmate/shared';
import {
  CAMPAIGN_EMAIL_DRAFT_SYSTEM_INSTRUCTION,
  buildCampaignEmailDraftPrompt,
  campaignEmailDraftOutputSchema,
  finishCampaignEmailDraft,
  type CampaignEmailDraftFacts,
  type CampaignEmailDraftOutput
} from '@leadmate/core';
import { AIProviderError, getAiProvider, type AIProvider } from '@leadmate/ai';
import { AppError, ConflictError, ValidationError } from '../lib/errors.js';
import { logger } from '../middleware/logger.js';
import { aiSettingsService } from './ai-settings.service.js';

const AI_TIMEOUT_MS = 30_000;

export interface CampaignEmailDraftDeps {
  provider?: Pick<AIProvider, 'generateStructured'>;
  aiContext?: (organizationId: string) => Promise<{ apiKey?: string; model: string; isEnabled: boolean }>;
}

export class CampaignEmailDraftService {
  constructor(private readonly deps: CampaignEmailDraftDeps = {}) {}

  private async facts(input: CampaignEmailDraftInput, organizationId: string): Promise<CampaignEmailDraftFacts> {
    const own = { details: input.details, link: input.link };
    if (input.demoLibraryItemId) {
      const demo = await prisma.demoLibraryItem.findFirst({
        where: { id: input.demoLibraryItemId, organizationId, status: 'ACTIVE' },
        select: { title: true, description: true, industries: true }
      });
      if (!demo) throw new ValidationError('Demo not found in this organization');
      return { productName: demo.title, description: demo.description, targetMarket: demo.industries.join(', ') || null, ...own };
    }
    if (!input.productId) return { productName: input.productName!, ...own };
    // Cost price, stock and internal notes stay out on purpose.
    const p = await prisma.product.findFirst({
      where: { id: input.productId, organizationId },
      select: { name: true, description: true, category: true, brand: true, targetMarket: true, sellingPrice: true, currency: true, minimumOrderQuantity: true }
    });
    if (!p) throw new ValidationError('Product not found in this organization');
    return {
      productName: p.name,
      description: p.description,
      category: p.category,
      brand: p.brand,
      targetMarket: p.targetMarket,
      price: p.sellingPrice && Number(p.sellingPrice) > 0 ? p.sellingPrice.toString() : null,
      currency: p.currency,
      minimumOrderQuantity: p.minimumOrderQuantity,
      ...own
    };
  }

  async draft(input: CampaignEmailDraftInput, ctx: { organizationId: string; userId: string }): Promise<CampaignEmailDraftDto> {
    const facts = await this.facts(input, ctx.organizationId);
    const ai = await (this.deps.aiContext ?? ((org: string) => aiSettingsService.getActiveAiContext(org)))(ctx.organizationId);
    if (!ai.isEnabled || !ai.apiKey) throw new ConflictError('AI is not set up (Settings → AI Models)');

    const prompt = buildCampaignEmailDraftPrompt({
      facts,
      countries: input.countries,
      languageName: DRAFT_LANGUAGES[input.language],
      useContactName: input.useContactName
    });
    const provider = this.deps.provider ?? getAiProvider();
    let result: { data: CampaignEmailDraftOutput; usage?: { inputTokens?: number; outputTokens?: number }; model: string };
    try {
      result = await provider.generateStructured<CampaignEmailDraftOutput>(
        prompt,
        campaignEmailDraftOutputSchema as unknown as Parameters<typeof provider.generateStructured<CampaignEmailDraftOutput>>[1],
        {
          apiKey: ai.apiKey,
          model: ai.model || GEMINI_DEFAULT_MODEL,
          systemInstruction: CAMPAIGN_EMAIL_DRAFT_SYSTEM_INSTRUCTION,
          temperature: 0.6,
          maxOutputTokens: 6000,
          signal: AbortSignal.timeout(AI_TIMEOUT_MS)
        }
      );
    } catch (err) {
      const code = err instanceof AIProviderError ? err.code : 'UNKNOWN';
      logger.warn({ errorName: (err as Error).name, code }, 'AI campaign email draft failed');
      if (code === 'INVALID_API_KEY') throw new ConflictError('The AI key was refused (Settings → AI Models)');
      if (code === 'QUOTA_EXCEEDED') throw new AppError(ErrorCodes.RATE_LIMITED, 'The AI limit is used up for now. Try again later.');
      throw new AppError(ErrorCodes.EXTERNAL_SERVICE_ERROR, 'The AI could not write a draft this time. Try again.');
    }

    const tokens = (result.usage?.inputTokens ?? Math.ceil(prompt.length / 4)) + (result.usage?.outputTokens ?? 0);
    await prisma.usageLedger
      .create({
        data: {
          organizationId: ctx.organizationId,
          provider: `gemini:${result.model}`,
          operation: 'ai.campaign_email_draft',
          units: Math.max(tokens, 1),
          unitType: 'TOKENS',
          costAmountMinor: 0,
          currency: 'BDT',
          isEstimate: false
        }
      })
      .catch(() => undefined); // Usage logging never blocks the draft.
    await prisma.auditLog.create({
      data: {
        organizationId: ctx.organizationId,
        userId: ctx.userId,
        action: 'email_campaign.ai_draft_generated',
        entityType: input.demoLibraryItemId ? 'DemoLibraryItem' : 'Product',
        entityId: input.demoLibraryItemId ?? input.productId,
        after: { countries: input.countries, language: input.language, model: result.model }
      }
    });
    return finishCampaignEmailDraft(result.data, { facts, useContactName: input.useContactName });
  }
}

export const campaignEmailDraftService = new CampaignEmailDraftService();

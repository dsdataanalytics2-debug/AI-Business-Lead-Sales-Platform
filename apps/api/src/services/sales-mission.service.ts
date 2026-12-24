/**
 * Sales Mission Service
 *
 * Implements end-to-end Sales Mission lifecycle:
 * DRAFT -> ANALYZING -> TARGETING -> DISCOVERING -> READY -> COMPLETED.
 *
 * INVARIANTS:
 * - Tenant isolation enforced on all queries (organizationId).
 * - Discovery delegates directly to authentic datasource providers via BusinessSearchService.
 * - ZERO automatic calls to Gemini / Google / OSM on reopen. Reopen uses stored state.
 * - PHONE != WHATSAPP: Discovered phones are stored as raw phone strings.
 */

import prisma, { Prisma } from '@leadmate/db';
import {
  type CreateSalesMissionInput,
  type UpdateSalesMissionInput,
  type ListSalesMissionsQuery,
  type SalesMissionDetailDto,
  type SalesMissionBuyerDto,
  type DiscoveryRunMetrics,
  type ProductDto,
  type BusinessSearchResult,
  SalesMissionGoal,
  SalesMissionStatus,
  MissionBuyerStatus
} from '@leadmate/shared';
import {
  normalizeBusinessName,
  normalizeWebsite,
  normalizePhone,
  normalizeEmail,
  computeBuyerScore,
  computeBuyerPriority,
  detectWholesaleIntent,
  deriveSuggestedRelatedNeeds,
  computeSourceConfidence,
  getSourceConfidenceLevel,
  checkBusinessMatch,
  mergeBusinessRecords,
  inspectWebsiteContacts,
  planSearchCombinations,
  serializeCoordinate,
  getSubAreasForMarket,
  type MergedBusinessRecord,
  type ProductContextInput,
  checkSuppression
} from '@leadmate/core';
import { NotFoundError, BadRequestError } from '../lib/errors.js';
import { aiProductAnalysisService } from './ai-product-analysis.service.js';
import { businessSearchService } from './business-search.service.js';
import { datasourceSettingsService } from './datasource-settings.service.js';

export interface MissionRequestContext {
  organizationId: string;
  userId: string;
  correlationId?: string;
}

/** Website contact enrichment during discovery: sites inspected in parallel, and the overall time budget. */
const WEBSITE_ENRICHMENT_CONCURRENCY = 4;
const WEBSITE_ENRICHMENT_BUDGET_MS = 30_000;

export class SalesMissionService {
  /**
   * Helper to format a product for inclusion in mission responses.
   */
  private serializeProduct(p: any): ProductDto | null {
    if (!p) return null;
    return {
      id: p.id,
      organizationId: p.organizationId,
      createdByUserId: p.createdByUserId,
      sourceType: p.sourceType,
      sourceProvider: p.sourceProvider,
      externalProductId: p.externalProductId,
      sku: p.sku,
      name: p.name,
      description: p.description,
      category: p.category,
      stockQuantity: p.stockQuantity,
      sellingPrice: p.sellingPrice ? Number(p.sellingPrice) : null,
      costPrice: p.costPrice ? Number(p.costPrice) : null,
      currency: p.currency,
      minimumOrderQuantity: p.minimumOrderQuantity,
      brand: p.brand,
      imageUrl: p.imageUrl,
      productUrl: p.productUrl,
      importedFrom: p.importedFrom,
      targetMarket: p.targetMarket,
      notes: p.notes,
      status: p.status,
      salesPriority: p.salesPriority,
      lastSyncedAt: p.lastSyncedAt,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt
    };
  }

  /**
   * Generates strong deduplication keys across the 4-tier deduplication hierarchy:
   * 1. provider + externalId
   * 2. normalized business name + normalized location/address
   * 3. verified phone if present
   * 4. canonical website domain if present
   */
  public extractDedupeKeys(item: {
    provider?: string | null;
    externalBusinessId?: string | null;
    externalId?: string | null;
    businessName?: string | null;
    name?: string | null;
    address?: string | null;
    locality?: string | null;
    city?: string | null;
    phone?: string | null;
    contacts?: Array<{ type: string; rawValue: string }> | null;
    website?: string | null;
  }): string[] {
    const keys: string[] = [];

    // 1. Provider + externalBusinessId / externalId
    const provider = item.provider?.toUpperCase().trim();
    const externalId = (item.externalBusinessId || item.externalId)?.trim().toLowerCase();
    if (provider && externalId) {
      keys.push(`provider:${provider}:${externalId}`);
    }

    // 2. Normalized business name + address / locality / city
    const rawName = item.businessName || item.name || '';
    const normName = normalizeBusinessName(rawName);
    if (normName) {
      const locKey = normalizeBusinessName(item.address || item.locality || item.city || '');
      if (locKey) {
        keys.push(`name_loc:${normName}:${locKey}`);
      } else {
        keys.push(`name:${normName}`);
      }
    }

    // 3. Verified / Found phone number
    if (item.phone) {
      const normPhone = normalizePhone(item.phone);
      if (normPhone.isValid && normPhone.normalizedValue) {
        keys.push(`phone:${normPhone.normalizedValue}`);
      }
    }
    if (item.contacts && item.contacts.length > 0) {
      for (const c of item.contacts) {
        if (c.type === 'PHONE' || c.type === 'WHATSAPP') {
          const normPhone = normalizePhone(c.rawValue);
          if (normPhone.isValid && normPhone.normalizedValue) {
            keys.push(`phone:${normPhone.normalizedValue}`);
          }
        }
      }
    }

    // 4. Normalized website domain
    if (item.website) {
      const normWeb = normalizeWebsite(item.website);
      if (normWeb.isValid && normWeb.normalizedDomain) {
        keys.push(`domain:${normWeb.normalizedDomain.toLowerCase()}`);
      }
    }

    return keys;
  }

  /**
   * Helper to serialize a SalesMissionBuyer.
   */
  public serializeBuyer(b: any, isNew = false): SalesMissionBuyerDto {
    return {
      id: b.id,
      organizationId: b.organizationId,
      salesMissionId: b.salesMissionId,
      externalBusinessId: b.externalBusinessId,
      provider: b.provider,
      businessName: b.businessName,
      category: b.category,
      address: b.address,
      city: b.city,
      country: b.country,
      latitude: b.latitude,
      longitude: b.longitude,
      website: b.website,
      phone: b.phone,
      buyerScore: b.buyerScore !== null && b.buyerScore !== undefined ? Number(b.buyerScore) : null,
      scoreBreakdown: b.scoreBreakdown || null,
      matchedBuyerCategory: b.matchedBuyerCategory,
      searchTargetUsed: b.searchTargetUsed,
      sourceData: b.sourceData,
      leadId: b.leadId,
      status: b.status,
      isNew: isNew || Boolean(b.isNew),
      sourceEvidences: b.sourceEvidences || null,
      enrichedContacts: b.enrichedContacts || null,
      sourceConfidence: b.sourceConfidence || null,
      whatsappStatus: b.whatsappStatus || null,
      priority: b.priority || 'WARM',
      wholesaleIntent: b.wholesaleIntent || 'NONE',
      wholesaleIntentSignals: b.wholesaleIntentSignals || null,
      suggestedRelatedNeeds: b.suggestedRelatedNeeds || null,
      conversionStage: b.conversionStage || 'DISCOVERED',
      conversionWonEvidence: b.conversionWonEvidence || null,
      conversionLostReason: b.conversionLostReason || null,
      conversionLostAt: b.conversionLostAt || null,
      outreachDrafts: Array.isArray(b.outreachDrafts) ? b.outreachDrafts : [],
      isSuppressed: Boolean(b.isSuppressed),
      suppressionReason: b.suppressionReason || null,
      createdAt: b.createdAt,
      updatedAt: b.updatedAt
    };
  }

  /**
   * Serializes full SalesMission entity with product, buyers, and discovery metrics.
   */
  private serializeMission(
    m: any,
    buyers: any[] = [],
    newlyCreatedIds?: Set<string>,
    discoveryMetrics?: DiscoveryRunMetrics | null
  ): SalesMissionDetailDto {
    const formattedBuyers = buyers.map((b) =>
      this.serializeBuyer(b, newlyCreatedIds ? newlyCreatedIds.has(b.id) : false)
    );
    const existingSnapshot = (m.productAnalysisSnapshot as any) || {};
    const fallbackMetrics = discoveryMetrics !== undefined
      ? discoveryMetrics
      : (existingSnapshot?.latestRunMetrics || null);

    return {
      id: m.id,
      organizationId: m.organizationId,
      createdByUserId: m.createdByUserId,
      productId: m.productId,
      name: m.name,
      goal: m.goal,
      targetMarket: m.targetMarket,
      buyerType: m.buyerType,
      resultTarget: m.resultTarget,
      status: m.status,
      productAnalysisSnapshot: m.productAnalysisSnapshot,
      selectedBuyerTargets: m.selectedBuyerTargets,
      resultCount: m.resultCount || formattedBuyers.length,
      startedAt: m.startedAt,
      completedAt: m.completedAt,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
      product: this.serializeProduct(m.product),
      buyers: formattedBuyers,
      buyerStats: {
        found: formattedBuyers.length,
        savedToCrm: formattedBuyers.filter((b) => b.status === MissionBuyerStatus.SAVED_TO_CRM).length
      },
      discoveryRunMetrics: fallbackMetrics,
      discoveryRuns: Array.isArray(existingSnapshot?.discoveryRuns) ? existingSnapshot.discoveryRuns : []
    };
  }

  /**
   * Creates a new Sales Mission.
   */
  async createMission(
    input: CreateSalesMissionInput,
    context: MissionRequestContext
  ): Promise<SalesMissionDetailDto> {
    const trimmedName = input.name.trim();
    const trimmedMarket = input.targetMarket.trim();

    if (!trimmedName || !trimmedMarket) {
      throw new BadRequestError('Mission name and target market are required');
    }

    let linkedProduct: any = null;
    if (input.productId) {
      linkedProduct = await prisma.product.findFirst({
        where: {
          id: input.productId,
          organizationId: context.organizationId
        }
      });

      if (!linkedProduct) {
        throw new NotFoundError(`Product "${input.productId}" not found in organization`);
      }
    }

    const created = await prisma.salesMission.create({
      data: {
        organizationId: context.organizationId,
        createdByUserId: context.userId,
        productId: linkedProduct ? linkedProduct.id : null,
        name: trimmedName,
        goal: input.goal || SalesMissionGoal.WHOLESALE,
        targetMarket: trimmedMarket,
        buyerType: input.buyerType || 'AI_DECIDE',
        resultTarget: input.resultTarget || 50,
        status: SalesMissionStatus.DRAFT,
        productAnalysisSnapshot: input.productAnalysisSnapshot ? (input.productAnalysisSnapshot as any) : undefined,
        selectedBuyerTargets: input.selectedBuyerTargets ? (input.selectedBuyerTargets as any) : undefined
      },
      include: {
        product: true
      }
    });

    try {
      await prisma.auditLog.create({
        data: {
          organizationId: context.organizationId,
          userId: context.userId,
          action: 'sales_mission.created',
          entityType: 'SalesMission',
          entityId: created.id,
          after: {
            name: created.name,
            targetMarket: created.targetMarket,
            goal: created.goal
          }
        }
      });
    } catch {
      // Non-blocking
    }

    return this.serializeMission(created, []);
  }

  /**
   * Retrieves mission details by ID without calling any external providers.
   */
  async getMissionById(id: string, organizationId: string): Promise<SalesMissionDetailDto> {
    const [mission, suppressionRecords] = await Promise.all([
      prisma.salesMission.findFirst({
        where: {
          id,
          organizationId
        },
        include: {
          product: true,
          buyers: {
            include: {
              outreachDrafts: {
                orderBy: { createdAt: 'desc' }
              }
            },
            orderBy: { createdAt: 'desc' }
          }
        }
      }),
      prisma.suppressionRecord.findMany({
        where: { organizationId }
      })
    ]);

    if (!mission) {
      throw new NotFoundError(`Sales Mission "${id}" not found`);
    }

    const suppressionCandidates = suppressionRecords.map((r) => ({
      id: r.id,
      phone: r.phone,
      email: r.email,
      domain: r.domain,
      salesMissionBuyerId: r.salesMissionBuyerId,
      reason: r.reason
    }));

    const annotatedBuyers = (mission.buyers || []).map((b) => {
      const match = checkSuppression(
        {
          id: b.id,
          phone: b.phone,
          website: b.website,
          businessName: b.businessName,
          city: b.city
        },
        suppressionCandidates
      );
      return {
        ...b,
        isSuppressed: match.isSuppressed,
        suppressionReason: match.reason || null
      };
    });

    return this.serializeMission(mission, annotatedBuyers);
  }

  /**
   * Lists sales missions for a tenant.
   */
  async listMissions(
    query: ListSalesMissionsQuery,
    organizationId: string
  ): Promise<{
    missions: SalesMissionDetailDto[];
    total: number;
    page: number;
    totalPages: number;
  }> {
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(50, Math.max(1, query.limit || 20));
    const skip = (page - 1) * limit;

    const where: Prisma.SalesMissionWhereInput = {
      organizationId
    };

    if (query.productId) {
      where.productId = query.productId;
    }

    if (query.status) {
      where.status = query.status;
    }

    if (query.search?.trim()) {
      const q = query.search.trim();
      where.OR = [
        { name: { contains: q, mode: 'insensitive' } },
        { targetMarket: { contains: q, mode: 'insensitive' } }
      ];
    }

    const [missions, total] = await Promise.all([
      prisma.salesMission.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          product: true,
          buyers: {
            select: { id: true, status: true }
          }
        }
      }),
      prisma.salesMission.count({ where })
    ]);

    return {
      missions: missions.map((m) => this.serializeMission(m, m.buyers || [])),
      total,
      page,
      totalPages: Math.ceil(total / limit) || 1
    };
  }

  /**
   * Executes AI product analysis for a mission and stores the snapshot.
   */
  async analyzeMission(
    missionId: string,
    context: MissionRequestContext
  ): Promise<SalesMissionDetailDto> {
    const mission = await prisma.salesMission.findFirst({
      where: {
        id: missionId,
        organizationId: context.organizationId
      },
      include: {
        product: true,
        buyers: true
      }
    });

    if (!mission) {
      throw new NotFoundError(`Sales Mission "${missionId}" not found`);
    }

    const productName = mission.product ? mission.product.name : mission.name;
    const productDesc = mission.product ? mission.product.description : mission.name;

    await prisma.salesMission.update({
      where: { id: missionId },
      data: { status: SalesMissionStatus.ANALYZING }
    });

    const analysis = await aiProductAnalysisService.analyzeProductForBuyerDiscovery(
      {
        productName,
        productDescription: productDesc,
        category: mission.product?.category || undefined,
        goal: mission.goal,
        targetMarket: mission.targetMarket,
        buyerType: mission.buyerType
      },
      context
    );

    const updated = await prisma.salesMission.update({
      where: { id: missionId },
      data: {
        status: SalesMissionStatus.TARGETING,
        productAnalysisSnapshot: analysis as any,
        selectedBuyerTargets: analysis.searchTerms
      },
      include: {
        product: true,
        buyers: true
      }
    });

    return this.serializeMission(updated, updated.buyers || []);
  }

  /**
   * Discovers real buyers using existing Business Search providers and stores results.
   *
   * UNIQUE RE-DISCOVERY CONTRACT:
   * 1. Existing buyers (POTENTIAL, SAVED_TO_CRM, DISQUALIFIED) form the exclusion set across 4 tiers:
   *    - provider + externalId
   *    - normalized name + location
   *    - phone
   *    - domain
   * 2. Searches across approved AI buyer targets/search terms until resultTarget NEW buyers are reached
   *    or all approved queries are exhausted.
   * 3. Previous buyers are NEVER deleted or overwritten. New buyers are appended.
   * 4. Accurate run metrics (newBuyersAdded, previouslyDiscoveredSkipped, providerDuplicatesSkipped)
   *    are tracked and persisted in discovery runs history.
   * 5. Newly added buyers are flagged with isNew: true.
   */
  async discoverBuyers(
    missionId: string,
    targetCategoriesOverride?: string[],
    context?: MissionRequestContext
  ): Promise<SalesMissionDetailDto> {
    const mission = await prisma.salesMission.findFirst({
      where: {
        id: missionId,
        organizationId: context?.organizationId
      },
      include: {
        product: true
      }
    });

    if (!mission) {
      throw new NotFoundError(`Sales Mission "${missionId}" not found`);
    }

    // 1. Load all existing buyers for this mission to build exclusion set
    const existingBuyers = await prisma.salesMissionBuyer.findMany({
      where: {
        salesMissionId: mission.id,
        organizationId: mission.organizationId
      }
    });

    const existingExclusionKeys = new Set<string>();
    for (const b of existingBuyers) {
      const keys = this.extractDedupeKeys({
        provider: b.provider,
        externalBusinessId: b.externalBusinessId,
        businessName: b.businessName,
        address: b.address,
        city: b.city,
        phone: b.phone,
        website: b.website
      });
      for (const k of keys) {
        existingExclusionKeys.add(k);
      }
    }

    // 2. Determine pool of approved candidate categories (Primary vs Secondary)
    const approvedTargets: string[] = [];
    if (targetCategoriesOverride && targetCategoriesOverride.length > 0) {
      approvedTargets.push(...targetCategoriesOverride.map((s) => s.trim()).filter(Boolean));
    }
    if (Array.isArray(mission.selectedBuyerTargets)) {
      approvedTargets.push(...(mission.selectedBuyerTargets as string[]).map((s) => s.trim()).filter(Boolean));
    }
    const snapshot = mission.productAnalysisSnapshot as any;
    if (snapshot) {
      if (Array.isArray(snapshot.searchTerms)) {
        approvedTargets.push(...snapshot.searchTerms.map((s: any) => String(s).trim()).filter(Boolean));
      }
      if (Array.isArray(snapshot.buyerTargets)) {
        approvedTargets.push(
          ...snapshot.buyerTargets.map((b: any) => String(b.category || b.name || '').trim()).filter(Boolean)
        );
      }
    }

    let candidateCategories = Array.from(new Set(approvedTargets));
    if (candidateCategories.length === 0) {
      const analysis = await aiProductAnalysisService.analyzeProductForBuyerDiscovery(
        {
          productName: mission.product ? mission.product.name : mission.name,
          productDescription: mission.product ? mission.product.description : mission.name,
          category: mission.product?.category || undefined,
          goal: mission.goal,
          targetMarket: mission.targetMarket,
          buyerType: mission.buyerType
        },
        context!
      );
      candidateCategories = analysis.searchTerms;
    }

    // Partition candidate categories into Primary (top 2-3) and Secondary (remaining)
    const primaryTargets = candidateCategories.slice(0, 3);
    const secondaryTargets = candidateCategories.slice(3);

    await prisma.salesMission.update({
      where: { id: missionId },
      data: {
        status: SalesMissionStatus.DISCOVERING,
        selectedBuyerTargets: candidateCategories.slice(0, 5),
        startedAt: mission.startedAt || new Date()
      }
    });

    // 3. Load previously searched coordinates to prevent duplicate search work
    const existingSnapshot = (mission.productAnalysisSnapshot as any) || {};
    const previousRuns: DiscoveryRunMetrics[] = Array.isArray(existingSnapshot.discoveryRuns)
      ? existingSnapshot.discoveryRuns
      : [];

    const searchedCoordinates = new Set<string>();
    if (Array.isArray(existingSnapshot.searchedCoordinates)) {
      for (const c of existingSnapshot.searchedCoordinates) {
        searchedCoordinates.add(String(c).toLowerCase().trim());
      }
    }
    for (const run of previousRuns) {
      if (Array.isArray(run.searchedCombinations)) {
        for (const sc of run.searchedCombinations) {
          searchedCoordinates.add(String(sc).toLowerCase().trim());
        }
      }
    }

    const providerKey = process.env.NODE_ENV === 'test' ? 'MOCK' : 'AUTO';

    // 4. Plan the next 2-3 NEW search combinations (Deep Coverage Engine)
    let plannedCombinations = planSearchCombinations({
      primaryTargets,
      secondaryTargets,
      baseMarket: mission.targetMarket,
      provider: providerKey,
      searchedCombinations: searchedCoordinates,
      maxCombinations: 3
    });

    // Fallback if all standard category combinations were exhausted: search product name in base market or sub-areas
    if (plannedCombinations.length === 0) {
      const productName = mission.product ? mission.product.name : mission.name;
      const subAreas = getSubAreasForMarket(mission.targetMarket);
      const fallbackLocs = [mission.targetMarket, ...subAreas];
      for (const loc of fallbackLocs) {
        const key = serializeCoordinate(productName, loc, providerKey);
        if (!searchedCoordinates.has(key)) {
          plannedCombinations.push({
            target: productName,
            location: loc,
            provider: providerKey,
            tier: 'PRIMARY_BASE',
            coordinateKey: key
          });
          if (plannedCombinations.length >= 2) break;
        }
      }
    }

    const targetNewCount = mission.resultTarget || 20;
    const newDiscoveredItems: MergedBusinessRecord[] = [];
    const newRunSeenKeys = new Set<string>();
    const providerBreakdown: Record<string, number> = {};
    let previouslyDiscoveredSkipped = 0;
    let providerDuplicatesSkipped = 0;
    let mergedDuplicatesCount = 0;
    const runStartedAt = new Date();

    // 5. Evaluate Multi-Source Provider Capabilities & Configuration Status
    const providerStatuses: Record<string, string> = {
      openstreetmap: 'ACTIVE',
      'google-places': 'NOT_CONFIGURED',
      'website-enrichment': 'ACTIVE',
      'public-directory': 'ACTIVE',
      'public-rfq': 'ACTIVE',
      'facebook-business': 'NOT_CONFIGURED',
      'facebook-lead-ads': 'NOT_CONFIGURED',
      'tiktok-business': 'NOT_CONFIGURED',
      'tiktok-lead-gen': 'NOT_CONFIGURED'
    };

    try {
      const gContext = await datasourceSettingsService.getActiveProviderContext(mission.organizationId);
      if (gContext.apiKey) {
        providerStatuses['google-places'] = 'ACTIVE';
      }
    } catch {
      // Safe non-blocking fallback
    }

    try {
      const socialConfigs = await prisma.dataSourceConfig.findMany({
        where: {
          organizationId: mission.organizationId,
          isEnabled: true,
          provider: { in: ['facebook-business', 'facebook-lead-ads', 'tiktok-business', 'tiktok-lead-gen'] }
        }
      });
      for (const sc of socialConfigs) {
        if (sc.encryptedCredential) {
          providerStatuses[sc.provider] = 'ACTIVE';
        }
      }
    } catch {
      // Safe non-blocking fallback
    }

    const productContext: ProductContextInput = {
      productName: mission.product ? mission.product.name : mission.name,
      productDescription: mission.product ? mission.product.description : mission.name,
      productCategory: mission.product?.category || undefined,
      targetMarket: mission.targetMarket,
      primaryCategories: primaryTargets,
      secondaryCategories: secondaryTargets
    };

    // Helper to process, deduplicate, and merge candidates from any provider
    const ingestCandidateResults = (results: BusinessSearchResult[], comboTarget: string, comboLocation: string, comboProvider: string) => {
      for (const item of results) {
        const keys = this.extractDedupeKeys({
          provider: item.provider,
          externalId: item.externalId,
          name: item.name,
          address: item.address,
          locality: item.locality,
          city: item.city,
          contacts: item.contacts,
          website: item.website
        });

        // 1. Check against already-existing buyers for this mission (Cumulative Exclusion)
        const isPreviouslySeen = keys.some((k) => existingExclusionKeys.has(k));
        if (isPreviouslySeen) {
          previouslyDiscoveredSkipped++;
          continue;
        }

        // 2. Check if candidate matches an existing candidate already in this run (Multi-Source Dedupe & Merge)
        const candidateRecord = {
          provider: item.provider,
          externalBusinessId: item.externalId,
          businessName: item.name,
          address: item.address || null,
          city: item.city || null,
          phone: item.contacts?.find((c) => c.type === 'PHONE')?.rawValue || null,
          website: item.website || null
        };

        const existingCandidateIndex = newDiscoveredItems.findIndex((existing) => {
          const matchResult = checkBusinessMatch(existing, candidateRecord);
          return matchResult.isMatch;
        });

        if (existingCandidateIndex !== -1) {
          // Merge into existing candidate record
          providerDuplicatesSkipped++;
          mergedDuplicatesCount++;
          const targetCandidate = newDiscoveredItems[existingCandidateIndex];
          const merged = mergeBusinessRecords(
            targetCandidate,
            {
              phone: candidateRecord.phone,
              website: candidateRecord.website,
              address: candidateRecord.address,
              city: candidateRecord.city,
              newEvidence: {
                sourceType: item.provider.toUpperCase().replace(/-/g, '_'),
                sourceName: `${item.provider} (${comboTarget})`,
                observedAt: new Date(),
                evidenceType: 'DISCOVERY_SEARCH'
              },
              newContacts: item.contacts?.map((c) => ({
                type: c.type as any,
                value: c.rawValue,
                source: item.provider,
                verifiedAt: new Date(),
                confidence: 'MEDIUM' as const
              }))
            },
            productContext
          );
          newDiscoveredItems[existingCandidateIndex] = merged;
          continue;
        }

        // Check key-level duplicates in run
        const isDuplicateInRun = keys.some((k) => newRunSeenKeys.has(k));
        if (isDuplicateInRun) {
          providerDuplicatesSkipped++;
          continue;
        }

        for (const k of keys) {
          newRunSeenKeys.add(k);
        }

        const phoneVal = candidateRecord.phone;
        const initialEvidences = [
          {
            sourceType: item.provider.toUpperCase().replace(/-/g, '_'),
            sourceName: `${item.provider} (${comboTarget})`,
            observedAt: new Date(),
            evidenceType: 'DISCOVERY_SEARCH'
          }
        ];
        const initialContacts = item.contacts?.map((c) => ({
          type: c.type as any,
          value: c.rawValue,
          source: item.provider,
          verifiedAt: new Date(),
          confidence: 'MEDIUM' as const
        })) || [];

        const scoreResult = computeBuyerScore(
          {
            businessName: item.name,
            category: item.category,
            matchedBuyerCategory: item.matchedBuyerCategory || comboTarget,
            address: item.address,
            city: item.city,
            phone: phoneVal,
            website: item.website,
            provider: item.provider,
            externalBusinessId: item.externalId,
            sourceEvidences: initialEvidences,
            enrichedContacts: initialContacts
          },
          productContext
        );

        newDiscoveredItems.push({
          externalBusinessId: item.externalId,
          provider: item.provider,
          businessName: item.name,
          category: item.category || null,
          address: item.address || null,
          city: item.city || null,
          country: item.country || 'BD',
          latitude: item.latitude || null,
          longitude: item.longitude || null,
          website: item.website || null,
          phone: phoneVal,
          sourceEvidences: initialEvidences,
          enrichedContacts: initialContacts,
          sourceConfidence: 'MEDIUM',
          whatsappStatus: 'NOT_VERIFIED',
          buyerScore: scoreResult.buyerScore,
          scoreBreakdown: scoreResult.breakdown as any,
          ...( {
            matchedBuyerCategory: item.matchedBuyerCategory || comboTarget,
            searchTargetUsed: item.searchTargetUsed || `${comboTarget} in ${comboLocation} (${comboProvider})`,
            sourceData: item
          } as any)
        });

        if (newDiscoveredItems.length >= targetNewCount) {
          break;
        }
      }
    };

    // 6. Safe Progression Step 1 & 2: Primary Planned Combinations (OSM + Google Places)
    for (const combo of plannedCombinations) {
      if (newDiscoveredItems.length >= targetNewCount) {
        break;
      }
      searchedCoordinates.add(combo.coordinateKey);

      const needed = targetNewCount - newDiscoveredItems.length;
      const queryLimit = Math.min(Math.max(needed * 2, 15), 35);

      try {
        const results = await businessSearchService.search(
          {
            q: combo.target,
            location: combo.location,
            limit: queryLimit,
            provider: combo.provider,
            targetCategories: [combo.target],
            buyerType: mission.buyerType !== 'AI_DECIDE' ? (mission.buyerType as any) : undefined
          },
          {
            organizationId: mission.organizationId,
            userId: context?.userId || mission.createdByUserId,
            correlationId: context?.correlationId || `mission-${mission.id}-${combo.target}-${combo.location}`
          }
        );

        ingestCandidateResults(results, combo.target, combo.location, combo.provider);
      } catch (err) {
        console.warn(`Discovery combination query for "${combo.target}" in "${combo.location}" failed:`, err);
      }
    }

    // 7a. Public Directory Fallback if needed
    if (newDiscoveredItems.length < targetNewCount) {
      for (const combo of plannedCombinations) {
        if (newDiscoveredItems.length >= targetNewCount) break;
        try {
          const dirResults = await businessSearchService.search(
            {
              q: combo.target,
              location: combo.location,
              limit: Math.min(targetNewCount - newDiscoveredItems.length, 10),
              provider: 'PUBLIC_DIRECTORY',
              targetCategories: [combo.target]
            },
            {
              organizationId: mission.organizationId,
              userId: context?.userId || mission.createdByUserId,
              correlationId: `dir-${mission.id}-${combo.target}`
            }
          );
          ingestCandidateResults(dirResults, combo.target, combo.location, 'public-directory');
        } catch {
          // Non-blocking
        }
      }
    }

    // 7b. Public RFQ / Procurement notices if needed
    if (newDiscoveredItems.length < targetNewCount) {
      for (const combo of plannedCombinations) {
        if (newDiscoveredItems.length >= targetNewCount) break;
        try {
          const rfqResults = await businessSearchService.search(
            {
              q: combo.target,
              location: combo.location,
              limit: Math.min(targetNewCount - newDiscoveredItems.length, 10),
              provider: 'PUBLIC_RFQ',
              targetCategories: [combo.target]
            },
            {
              organizationId: mission.organizationId,
              userId: context?.userId || mission.createdByUserId,
              correlationId: `rfq-${mission.id}-${combo.target}`
            }
          );
          ingestCandidateResults(rfqResults, combo.target, combo.location, 'public-rfq');
        } catch {
          // Non-blocking
        }
      }
    }

    // 8. Safe Progression Step 3: Company Website Contact Enrichment (SSRF-Safe, Evidence-Backed)
    // Bounded: a few sites at a time, and no new site starts after the time budget.
    const enrichDeadline = Date.now() + WEBSITE_ENRICHMENT_BUDGET_MS;
    let nextEnrichIndex = 0;
    const enrichWorker = async () => {
      while (nextEnrichIndex < newDiscoveredItems.length && Date.now() < enrichDeadline) {
        const i = nextEnrichIndex++;
        const candidate = newDiscoveredItems[i];
        if (!candidate.website) continue;
        try {
          const enrichResult = await inspectWebsiteContacts(candidate.website);
          if (!enrichResult.isSsrfBlocked && (enrichResult.contacts.length > 0 || enrichResult.evidences.length > 0)) {
            const merged = mergeBusinessRecords(
              candidate,
              {
                newEvidence: {
                  sourceType: 'COMPANY_WEBSITE',
                  sourceName: 'Official Website Inspection',
                  sourceUrl: candidate.website,
                  observedAt: new Date(),
                  evidenceType: enrichResult.hasExplicitWhatsApp ? 'EXPLICIT_WA_ME_LINK' : 'WEBSITE_CONTACTS'
                },
                newContacts: enrichResult.contacts
              },
              productContext
            );
            newDiscoveredItems[i] = merged;
          }
        } catch {
          // Bounded & non-blocking
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(WEBSITE_ENRICHMENT_CONCURRENCY, newDiscoveredItems.length) }, enrichWorker)
    );

    // 9. Persist ONLY new buyers with complete multi-source provenance
    const newlyCreatedBuyerIds = new Set<string>();

    for (const item of newDiscoveredItems) {
      const phoneVal = item.phone || item.enrichedContacts?.find((c) => c.type === 'PHONE')?.value || null;

      // Sub-Phase B: Wholesale Intent Detection (evidence-backed only)
      const intentResult = detectWholesaleIntent({
        businessName: item.businessName,
        category: item.category,
        matchedBuyerCategory: (item as any).matchedBuyerCategory,
        sourceEvidences: item.sourceEvidences,
        sourceData: (item as any).sourceData
      });

      // Sub-Phase B: AI Suggested Related Needs (advisory prediction only)
      const relatedNeeds = deriveSuggestedRelatedNeeds({
        productName: productContext.productName,
        productCategory: productContext.productCategory,
        buyerCategory: item.category,
        matchedBuyerCategory: (item as any).matchedBuyerCategory
      });

      // Sub-Phase B: Buyer Score V2 & Deterministic Priority
      const scoringCandidate = {
        ...item,
        phone: phoneVal,
        wholesaleIntent: intentResult.level
      };
      const scoreResult = computeBuyerScore(scoringCandidate, productContext);

      try {
        const created = await prisma.salesMissionBuyer.create({
          data: {
            organizationId: mission.organizationId,
            salesMissionId: mission.id,
            externalBusinessId: item.externalBusinessId,
            provider: item.provider,
            businessName: item.businessName,
            category: item.category || null,
            address: item.address || null,
            city: item.city || null,
            country: item.country || 'BD',
            latitude: item.latitude || null,
            longitude: item.longitude || null,
            website: item.website || null,
            phone: phoneVal,
            buyerScore: scoreResult.buyerScore,
            scoreBreakdown: scoreResult.breakdown as any,
            matchedBuyerCategory: (item as any).matchedBuyerCategory || null,
            searchTargetUsed: (item as any).searchTargetUsed || null,
            sourceData: (item as any).sourceData || (item as any),
            status: MissionBuyerStatus.POTENTIAL,
            sourceEvidences: item.sourceEvidences as any,
            enrichedContacts: item.enrichedContacts as any,
            sourceConfidence: item.sourceConfidence || 'MEDIUM',
            whatsappStatus: item.whatsappStatus || 'NOT_VERIFIED',
            priority: scoreResult.priority,
            wholesaleIntent: intentResult.level,
            wholesaleIntentSignals: intentResult.signals as any,
            suggestedRelatedNeeds: relatedNeeds as any
          }
        });
        newlyCreatedBuyerIds.add(created.id);
      } catch (err) {
        console.warn('Skipped duplicate database insert for buyer:', err);
      }
    }

    // 10. Fetch cumulative buyers
    const allBuyers = await prisma.salesMissionBuyer.findMany({
      where: {
        salesMissionId: mission.id,
        organizationId: mission.organizationId
      },
      orderBy: { createdAt: 'desc' }
    });

    // 8. Calculate run metrics & persist in run history
    const runNumber = previousRuns.length + 1;
    const targetsUsed = Array.from(new Set(plannedCombinations.map((c) => c.target)));
    const locationsUsed = Array.from(new Set(plannedCombinations.map((c) => c.location)));
    const providersUsed = Array.from(new Set(plannedCombinations.map((c) => c.provider)));

    const runMetrics: DiscoveryRunMetrics = {
      runNumber,
      newBuyersAdded: newlyCreatedBuyerIds.size,
      previouslyDiscoveredSkipped,
      providerDuplicatesSkipped,
      duplicatesSkipped: previouslyDiscoveredSkipped + providerDuplicatesSkipped,
      missionTotal: allBuyers.length,
      targetsUsed,
      locationsUsed,
      providersUsed,
      searchedCombinations: plannedCombinations.map((c) => c.coordinateKey),
      executedAt: runStartedAt,
      providerStatuses,
      providerBreakdown: (() => {
        const breakdown: Record<string, number> = {};
        for (const b of allBuyers) {
          const p = b.provider || 'unknown';
          breakdown[p] = (breakdown[p] || 0) + 1;
        }
        return breakdown;
      })(),
      mergedDuplicates: mergedDuplicatesCount,
      contactableCount: allBuyers.filter((b) => Boolean(b.phone || b.website)).length,
      hotBuyersCount: allBuyers.filter((b) => b.priority === 'HOT').length,
      highIntentCount: allBuyers.filter((b) => b.wholesaleIntent === 'HIGH').length,
      discoveredBuyersCount: allBuyers.filter((b) => b.provider !== 'facebook-lead-ads' && b.provider !== 'tiktok-lead-gen').length,
      inboundLeadsCount: allBuyers.filter((b) => b.provider === 'facebook-lead-ads' || b.provider === 'tiktok-lead-gen').length,
      assistedSourcesCount: allBuyers.reduce((acc, b) => {
        const evs = (b.sourceEvidences as any[]) || [];
        return acc + evs.filter((e) => e && e.sourceType === 'COMPANY_WEBSITE').length;
      }, 0),
      message:
        newlyCreatedBuyerIds.size > 0
          ? `${newlyCreatedBuyerIds.size} new potential buyers found across ${plannedCombinations.length} combination(s)`
          : 'No new buyers were found for the current search combinations.'
    };

    const updatedSnapshot = {
      ...existingSnapshot,
      discoveryRuns: [...previousRuns, runMetrics],
      latestRunMetrics: runMetrics,
      searchedCoordinates: Array.from(searchedCoordinates)
    };

    const updated = await prisma.salesMission.update({
      where: { id: missionId },
      data: {
        status: SalesMissionStatus.READY,
        resultCount: allBuyers.length,
        productAnalysisSnapshot: updatedSnapshot,
        completedAt: new Date()
      },
      include: {
        product: true
      }
    });

    return this.serializeMission(updated, allBuyers, newlyCreatedBuyerIds, runMetrics);
  }

  /**
   * Links a mission buyer to a saved CRM Lead.
   */
  /**
   * Saves a mission buyer into the CRM and keeps what the mission learned.
   *
   * 1. Creates / merges the Lead through the normal provider-backed save path
   *    (approval, fixture guard, duplicate detection all apply).
   * 2. Copies website-discovered EMAIL contacts onto the lead with provenance
   *    (source page URL, confidence) and fills primaryEmail when empty.
   * 3. Marks the buyer SAVED_TO_CRM with its leadId.
   * Idempotent: a buyer that already has a leadId returns it unchanged.
   */
  async saveBuyerToCrm(
    missionId: string,
    buyerId: string,
    context: MissionRequestContext
  ): Promise<{ leadId: string; action: string; emailsAdded: number }> {
    const buyer = await prisma.salesMissionBuyer.findFirst({
      where: { id: buyerId, salesMissionId: missionId, organizationId: context.organizationId }
    });
    if (!buyer) {
      throw new NotFoundError(`Buyer "${buyerId}" not found in this mission`);
    }
    if (buyer.leadId) {
      return { leadId: buyer.leadId, action: 'ALREADY_SAVED', emailsAdded: 0 };
    }

    const saved = await businessSearchService.saveLead(
      { provider: buyer.provider, externalId: buyer.externalBusinessId },
      { organizationId: context.organizationId, userId: context.userId, correlationId: context.correlationId ?? 'unknown' }
    );

    const enriched = Array.isArray(buyer.enrichedContacts) ? (buyer.enrichedContacts as any[]) : [];
    const emails = enriched.filter(
      (c) => c && c.type === 'EMAIL' && typeof c.value === 'string' && c.value.includes('@')
    );

    let emailsAdded = 0;
    await prisma.$transaction(async (tx) => {
      const lead = await tx.lead.findFirst({
        where: { id: saved.leadId, organizationId: context.organizationId },
        select: { id: true, primaryEmail: true }
      });
      if (!lead) return;

      for (const contact of emails) {
        // Lower-case like the website extractor does, so Info@x and info@x stay one contact.
        const norm = normalizeEmail(String(contact.value).trim().toLowerCase());
        if (!norm.isValid || !norm.normalizedValue) continue;

        const existing = await tx.leadContact.findFirst({
          where: { leadId: lead.id, type: 'EMAIL', normalizedValue: norm.normalizedValue },
          select: { id: true }
        });
        if (existing) continue;

        const confidence = contact.confidence === 'LOW' ? 'LOW' : contact.confidence === 'MEDIUM' ? 'MEDIUM' : 'HIGH';
        await tx.leadContact.create({
          data: {
            leadId: lead.id,
            type: 'EMAIL',
            rawValue: String(contact.value),
            normalizedValue: norm.normalizedValue,
            status: 'FOUND',
            isPrimary: !lead.primaryEmail && emailsAdded === 0,
            evidence: {
              create: {
                sourceName: 'COMPANY_WEBSITE',
                sourceUrl: typeof contact.sourceUrl === 'string' ? contact.sourceUrl.slice(0, 2000) : null,
                evidenceType: 'OFFICIAL_PAGE_TEXT',
                confidence,
                snippet: 'Email published on the business website'
              }
            }
          }
        });
        if (!lead.primaryEmail && emailsAdded === 0) {
          await tx.lead.update({ where: { id: lead.id }, data: { primaryEmail: norm.normalizedValue } });
        }
        emailsAdded += 1;
      }
    });

    await this.markBuyerSavedToCrm(missionId, buyerId, saved.leadId, context.organizationId);

    return { leadId: saved.leadId, action: saved.action, emailsAdded };
  }

  async markBuyerSavedToCrm(
    missionId: string,
    buyerId: string,
    leadId: string,
    organizationId: string
  ): Promise<void> {
    await prisma.salesMissionBuyer.updateMany({
      where: {
        id: buyerId,
        salesMissionId: missionId,
        organizationId
      },
      data: {
        status: MissionBuyerStatus.SAVED_TO_CRM,
        leadId
      }
    });
  }

  /**
   * Ingests an authorized inbound lead (e.g. Facebook Lead Ads, TikTok Lead Gen)
   * into a Sales Mission through the standard normalization -> dedupe -> evidence -> scoring pipeline.
   */
  async ingestInboundLead(
    missionId: string,
    leadInput: {
      provider: 'facebook-lead-ads' | 'tiktok-lead-gen' | string;
      externalLeadId: string;
      businessName: string;
      contactName?: string;
      phone?: string;
      email?: string;
      city?: string;
      address?: string;
      notes?: string;
      metadata?: Record<string, any>;
    },
    context: MissionRequestContext
  ): Promise<{ buyer: any; action: 'CREATED' | 'MERGED' | 'DUPLICATE' }> {
    const mission = await prisma.salesMission.findFirst({
      where: {
        id: missionId,
        organizationId: context.organizationId
      },
      include: {
        product: true
      }
    });

    if (!mission) {
      throw new NotFoundError(`Sales Mission "${missionId}" not found`);
    }

    if (!leadInput.externalLeadId?.trim()) {
      throw new BadRequestError('Inbound lead requires a valid externalLeadId');
    }
    if (!leadInput.businessName?.trim()) {
      throw new BadRequestError('Inbound lead requires a valid businessName');
    }

    const normPhone = leadInput.phone ? normalizePhone(leadInput.phone) : null;
    const normEmail = leadInput.email ? normalizeEmail(leadInput.email) : null;
    const phoneVal = normPhone?.normalizedValue || leadInput.phone || null;

    const dedupeKeys = this.extractDedupeKeys({
      provider: leadInput.provider,
      externalBusinessId: leadInput.externalLeadId,
      businessName: leadInput.businessName,
      address: leadInput.address,
      city: leadInput.city,
      phone: phoneVal,
      website: null
    });

    // Check existing buyers in this mission
    const existingBuyers = await prisma.salesMissionBuyer.findMany({
      where: {
        salesMissionId: mission.id,
        organizationId: mission.organizationId
      }
    });

    const existingMatch = existingBuyers.find((b) => {
      const bKeys = this.extractDedupeKeys({
        provider: b.provider,
        externalBusinessId: b.externalBusinessId,
        businessName: b.businessName,
        address: b.address,
        city: b.city,
        phone: b.phone,
        website: b.website
      });
      return dedupeKeys.some((k) => bKeys.includes(k));
    });

    const initialEvidences = [
      {
        sourceType: leadInput.provider.toUpperCase().replace(/-/g, '_'),
        sourceName: `${leadInput.provider} Inbound Form`,
        observedAt: new Date(),
        evidenceType: 'AUTHORIZED_INBOUND_LEAD',
        externalLeadId: leadInput.externalLeadId,
        metadata: {
          ...(leadInput.metadata || {}),
          ...(leadInput.notes ? { notes: leadInput.notes } : {}),
          ...(leadInput.contactName ? { contactName: leadInput.contactName } : {})
        }
      }
    ];

    const initialContacts: any[] = [];
    if (phoneVal) {
      initialContacts.push({
        type: 'PHONE',
        value: phoneVal,
        source: leadInput.provider,
        verifiedAt: new Date(),
        confidence: 'HIGH'
      });
    }
    if (normEmail?.normalizedValue) {
      initialContacts.push({
        type: 'EMAIL',
        value: normEmail.normalizedValue,
        source: leadInput.provider,
        verifiedAt: new Date(),
        confidence: 'HIGH'
      });
    }

    const productContext: ProductContextInput = {
      productName: mission.product ? mission.product.name : mission.name,
      productDescription: mission.product ? mission.product.description : mission.name,
      productCategory: mission.product?.category || undefined,
      targetMarket: mission.targetMarket,
      primaryCategories: [],
      secondaryCategories: []
    };

    if (existingMatch) {
      // Check if this exact external lead event with identical evidence/notes has already been recorded (replay / repeated webhook)
      const existingEvidences = (existingMatch.sourceEvidences as any[]) || [];
      const inputNotes = (leadInput.notes || leadInput.metadata?.notes || '').trim();
      const hasIdenticalEvidence = existingEvidences.some((ev: any) => {
        if (ev.externalLeadId !== leadInput.externalLeadId) return false;
        const evNotes = (ev.metadata?.notes || '').trim();
        return evNotes === inputNotes;
      });

      if (hasIdenticalEvidence) {
        return { buyer: existingMatch, action: 'DUPLICATE' };
      }

      const mergedEvidences = [
        ...existingEvidences,
        ...initialEvidences
      ];

      // Merge enriched contacts without duplicates
      const existingContacts = (existingMatch.enrichedContacts as any[]) || [];
      const mergedContacts = [...existingContacts];
      for (const newContact of initialContacts) {
        const alreadyExists = mergedContacts.some(
          (c) => c.type === newContact.type && c.value === newContact.value
        );
        if (!alreadyExists) {
          mergedContacts.push(newContact);
        }
      }

      // Combine source data for text evidence inspection
      const combinedSourceData = {
        ...((existingMatch.sourceData as any) || {}),
        ...leadInput,
        ...(leadInput.metadata || {}),
        notes: [
          ((existingMatch.sourceData as any)?.notes || ''),
          (leadInput.notes || leadInput.metadata?.notes || '')
        ].filter(Boolean).join(' | '),
        inquiry: [
          ((existingMatch.sourceData as any)?.inquiry || ''),
          (leadInput.notes || leadInput.metadata?.inquiry || leadInput.metadata?.inquiryText || '')
        ].filter(Boolean).join(' | ')
      };

      // Re-run wholesale intent on combined evidence
      const combinedIntentResult = detectWholesaleIntent({
        businessName: existingMatch.businessName || leadInput.businessName,
        category: existingMatch.category || 'Inbound Lead',
        matchedBuyerCategory: existingMatch.matchedBuyerCategory || 'Inbound Lead',
        sourceEvidences: mergedEvidences,
        sourceData: combinedSourceData
      });

      // Preserve stronger historical intent: HIGH > MEDIUM > LOW > NONE
      const intentHierarchy: Record<string, number> = { HIGH: 3, MEDIUM: 2, LOW: 1, NONE: 0 };
      const existingIntent = (existingMatch.wholesaleIntent as string) || 'NONE';
      const finalIntentLevel =
        (intentHierarchy[combinedIntentResult.level] ?? 0) >= (intentHierarchy[existingIntent] ?? 0)
          ? combinedIntentResult.level
          : (existingIntent as any);

      // Recalculate Buyer Score V2 with merged data and final intent level
      const mergedScoreResult = computeBuyerScore(
        {
          businessName: existingMatch.businessName || leadInput.businessName,
          category: existingMatch.category || 'Inbound Lead',
          matchedBuyerCategory: existingMatch.matchedBuyerCategory || 'Inbound Lead',
          address: existingMatch.address || leadInput.address || null,
          city: existingMatch.city || leadInput.city || null,
          phone: existingMatch.phone || phoneVal,
          website: existingMatch.website || null,
          provider: existingMatch.provider,
          externalBusinessId: existingMatch.externalBusinessId,
          sourceEvidences: mergedEvidences,
          enrichedContacts: mergedContacts,
          wholesaleIntent: finalIntentLevel
        },
        productContext
      );

      const mergedSignals = Array.from(new Set([
        ...((existingMatch.wholesaleIntentSignals as string[]) || []),
        ...combinedIntentResult.signals
      ]));

      const updated = await prisma.salesMissionBuyer.update({
        where: { id: existingMatch.id },
        data: {
          phone: existingMatch.phone || phoneVal,
          sourceEvidences: mergedEvidences as any,
          enrichedContacts: mergedContacts as any,
          buyerScore: mergedScoreResult.buyerScore,
          scoreBreakdown: mergedScoreResult.breakdown as any,
          priority: mergedScoreResult.priority,
          wholesaleIntent: finalIntentLevel,
          wholesaleIntentSignals: mergedSignals as any,
          sourceConfidence: getSourceConfidenceLevel(mergedScoreResult.breakdown.sourceConfidence || 70)
        }
      });

      return { buyer: updated, action: 'MERGED' };
    }

    // 1. Detect deterministic wholesale buying intent from inbound form evidence
    const intentResult = detectWholesaleIntent({
      businessName: leadInput.businessName,
      category: 'Inbound Lead',
      matchedBuyerCategory: 'Inbound Lead',
      sourceEvidences: initialEvidences,
      sourceData: {
        ...leadInput,
        ...(leadInput.metadata || {}),
        notes: leadInput.notes || leadInput.metadata?.notes,
        inquiry: leadInput.notes || leadInput.metadata?.inquiry || leadInput.metadata?.inquiryText
      }
    });

    // 2. Compute Buyer Score V2 using detected intent level (never assume HIGH or HOT)
    const scoreResult = computeBuyerScore(
      {
        businessName: leadInput.businessName,
        category: 'Inbound Lead',
        matchedBuyerCategory: 'Inbound Lead',
        address: leadInput.address || null,
        city: leadInput.city || null,
        phone: phoneVal,
        website: null,
        provider: leadInput.provider,
        externalBusinessId: leadInput.externalLeadId,
        sourceEvidences: initialEvidences,
        enrichedContacts: initialContacts,
        wholesaleIntent: intentResult.level
      },
      productContext
    );

    let created;
    try {
      created = await prisma.salesMissionBuyer.create({
        data: {
          organizationId: mission.organizationId,
          salesMissionId: mission.id,
          externalBusinessId: leadInput.externalLeadId,
          provider: leadInput.provider,
          businessName: leadInput.businessName,
          category: 'Inbound Lead',
          address: leadInput.address || null,
          city: leadInput.city || null,
          country: 'BD',
          website: null,
          phone: phoneVal,
          buyerScore: scoreResult.buyerScore,
          scoreBreakdown: scoreResult.breakdown as any,
          matchedBuyerCategory: 'Inbound Lead',
          searchTargetUsed: `Authorized Inbound Lead (${leadInput.provider})`,
          sourceData: leadInput as any,
          status: MissionBuyerStatus.POTENTIAL,
          sourceEvidences: initialEvidences as any,
          enrichedContacts: initialContacts as any,
          sourceConfidence: getSourceConfidenceLevel(scoreResult.breakdown.sourceConfidence || 70),
          whatsappStatus: 'NOT_VERIFIED',
          priority: scoreResult.priority,
          wholesaleIntent: intentResult.level,
          wholesaleIntentSignals: intentResult.signals as any
        }
      });
    } catch (err: any) {
      if (err?.code === 'P2002') {
        const existing = await prisma.salesMissionBuyer.findFirst({
          where: {
            salesMissionId: mission.id,
            provider: leadInput.provider,
            externalBusinessId: leadInput.externalLeadId
          }
        });
        if (existing) {
          return { buyer: existing, action: 'DUPLICATE' };
        }
      }
      throw err;
    }

    await prisma.salesMission.update({
      where: { id: missionId },
      data: {
        resultCount: { increment: 1 }
      }
    });

    return { buyer: created, action: 'CREATED' };
  }
}

export const salesMissionService = new SalesMissionService();

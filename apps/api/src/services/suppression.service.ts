import prisma, { SuppressionType, SuppressionReason, ChannelScope } from '@leadmate/db';
import {
  buildSuppressionListEntries,
  checkSuppression,
  type SuppressionMatchResult,
  type SuppressionRecordCandidate
} from '@leadmate/core';
import { BadRequestError, NotFoundError } from '../lib/errors.js';
import type { CreateSuppressionInput } from '@leadmate/shared';

export interface SuppressionRequestContext {
  organizationId: string;
  userId?: string;
  correlationId?: string;
}

/** Maps sales-mission suppression reasons onto the canonical SuppressionList reasons. */
export function toSuppressionListReason(reason: CreateSuppressionInput['reason']): SuppressionReason {
  return reason === 'DO_NOT_CONTACT' ? SuppressionReason.DO_NOT_CONTACT : SuppressionReason.OPT_OUT;
}

export class SuppressionService {
  /**
   * Checks whether a buyer is suppressed in the organization.
   */
  async checkBuyerSuppression(
    buyer: {
      id?: string;
      phone?: string | null;
      email?: string | null;
      website?: string | null;
      businessName?: string | null;
      locality?: string | null;
      city?: string | null;
    },
    organizationId: string
  ): Promise<SuppressionMatchResult> {
    const records = await prisma.suppressionRecord.findMany({
      where: { organizationId }
    });

    const candidates: SuppressionRecordCandidate[] = records.map((r) => ({
      id: r.id,
      phone: r.phone,
      email: r.email,
      domain: r.domain,
      salesMissionBuyerId: r.salesMissionBuyerId,
      reason: r.reason
    }));

    return checkSuppression(buyer, candidates);
  }

  /**
   * Creates an organization-scoped suppression record.
   */
  async createSuppression(
    input: CreateSuppressionInput,
    context: SuppressionRequestContext
  ) {
    if (!input.phone && !input.email && !input.domain && !input.salesMissionBuyerId) {
      throw new BadRequestError('At least one suppression key (phone, email, domain, or salesMissionBuyerId) must be provided.');
    }

    // Write-through: the sales-mission record AND the canonical SuppressionList rows are
    // written atomically. Both outreach send gates (API Gate A, worker Gate B) read
    // SuppressionList, so an opt-out recorded here blocks every later send.
    const listEntries = buildSuppressionListEntries({
      phone: input.phone,
      email: input.email,
      domain: input.domain
    });
    const listReason = toSuppressionListReason(input.reason);
    const addedBy = context.userId || `system:${input.source}`;

    const created = await prisma.$transaction(async (tx) => {
      const record = await tx.suppressionRecord.create({
        data: {
          organizationId: context.organizationId,
          reason: input.reason,
          source: input.source,
          phone: input.phone || null,
          email: input.email ? input.email.trim().toLowerCase() : null,
          domain: input.domain ? input.domain.trim().toLowerCase() : null,
          salesMissionBuyerId: input.salesMissionBuyerId || null,
          metadata: {
            createdByUserId: context.userId,
            createdAt: new Date().toISOString()
          }
        }
      });

      for (const entry of listEntries) {
        await tx.suppressionList.upsert({
          where: {
            organizationId_type_normalizedValue_channelScope: {
              organizationId: context.organizationId,
              type: entry.type as SuppressionType,
              normalizedValue: entry.normalizedValue,
              channelScope: ChannelScope.ALL
            }
          },
          // Re-suppressing an existing entry clears any expiry: the newest opt-out wins.
          update: { expiresAt: null },
          create: {
            organizationId: context.organizationId,
            type: entry.type as SuppressionType,
            normalizedValue: entry.normalizedValue,
            channelScope: ChannelScope.ALL,
            reason: listReason,
            sourceNote: `${input.source}:${input.reason}:suppression_record:${record.id}`,
            addedBy
          }
        });
      }

      await tx.auditLog.create({
        data: {
          organizationId: context.organizationId,
          userId: context.userId ?? null,
          action: 'suppression.added',
          entityType: 'SuppressionRecord',
          entityId: record.id,
          after: {
            reason: input.reason,
            source: input.source,
            salesMissionBuyerId: input.salesMissionBuyerId || null,
            suppressionListTypes: listEntries.map((e) => e.type)
          }
        }
      });

      return record;
    });

    return created;
  }

  /**
   * Idempotently copies existing SuppressionRecord rows into SuppressionList.
   * Needed once for opt-outs recorded before the write-through existed, which the
   * outreach send gates could not see. Never deletes or loosens anything.
   */
  async backfillSuppressionList(options: { organizationId?: string } = {}): Promise<{
    recordsScanned: number;
    entriesCreated: number;
  }> {
    const records = await prisma.suppressionRecord.findMany({
      where: options.organizationId ? { organizationId: options.organizationId } : {},
      orderBy: { createdAt: 'asc' }
    });

    let entriesCreated = 0;
    for (const record of records) {
      const entries = buildSuppressionListEntries({
        phone: record.phone,
        email: record.email,
        domain: record.domain
      });
      for (const entry of entries) {
        const key = {
          organizationId: record.organizationId,
          type: entry.type as SuppressionType,
          normalizedValue: entry.normalizedValue,
          channelScope: ChannelScope.ALL
        };
        const existing = await prisma.suppressionList.findUnique({
          where: { organizationId_type_normalizedValue_channelScope: key }
        });
        if (existing) continue;
        const metadata = (record.metadata ?? {}) as { createdByUserId?: string };
        await prisma.suppressionList.create({
          data: {
            ...key,
            reason: toSuppressionListReason(record.reason as CreateSuppressionInput['reason']),
            sourceNote: `backfill:${record.source}:${record.reason}:suppression_record:${record.id}`,
            addedBy: metadata.createdByUserId || `system:${record.source}`,
            addedAt: record.createdAt
          }
        });
        entriesCreated += 1;
      }
    }

    return { recordsScanned: records.length, entriesCreated };
  }

  /**
   * Lists all suppression records for an organization.
   */
  async listSuppressionRecords(organizationId: string) {
    return prisma.suppressionRecord.findMany({
      where: { organizationId },
      orderBy: { createdAt: 'desc' }
    });
  }
}

export const suppressionService = new SuppressionService();

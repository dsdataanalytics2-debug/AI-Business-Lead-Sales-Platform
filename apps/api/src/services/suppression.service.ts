import prisma, { SuppressionType, SuppressionReason, ChannelScope } from '@leadmate/db';
import {
  buildSuppressionListEntries,
  checkSuppression,
  type SuppressionMatchResult,
  type SuppressionRecordCandidate
} from '@leadmate/core';
import { AppError, BadRequestError, NotFoundError } from '../lib/errors.js';
import { ErrorCodes, type CreateSuppressionInput } from '@leadmate/shared';

export interface SuppressionRequestContext {
  organizationId: string;
  userId?: string;
  correlationId?: string;
}

/** Maps sales-mission suppression reasons onto the canonical SuppressionList reasons. */
export function toSuppressionListReason(reason: CreateSuppressionInput['reason']): SuppressionReason {
  return reason === 'DO_NOT_CONTACT' ? SuppressionReason.DO_NOT_CONTACT : SuppressionReason.OPT_OUT;
}

/** Minimal Prisma surface used by lead suppression lookups (works with tx clients). */
type SuppressionLookupClient = Pick<typeof prisma, 'lead' | 'suppressionList'>;

export interface LeadSuppressionHit {
  type: string;
  reason: string;
}

export class SuppressionService {
  /**
   * Finds a canonical SuppressionList entry matching any contact of a lead:
   * primary phone/email, website domain, and every stored LeadContact.
   * Expired entries are ignored. Returns null when the lead is not suppressed.
   */
  async findLeadSuppression(
    leadId: string,
    organizationId: string,
    db: SuppressionLookupClient = prisma
  ): Promise<LeadSuppressionHit | null> {
    const lead = await db.lead.findFirst({
      where: { id: leadId, organizationId },
      select: {
        primaryPhone: true,
        primaryEmail: true,
        website: true,
        contacts: { select: { type: true, normalizedValue: true } }
      }
    });
    if (!lead) return null;

    const entries = [
      ...buildSuppressionListEntries({ phone: lead.primaryPhone, email: lead.primaryEmail, domain: lead.website }),
      ...lead.contacts.flatMap((c) =>
        c.type === 'EMAIL'
          ? buildSuppressionListEntries({ email: c.normalizedValue })
          : c.type === 'PHONE' || c.type === 'WHATSAPP'
            ? buildSuppressionListEntries({ phone: c.normalizedValue })
            : []
      )
    ];
    if (entries.length === 0) return null;

    const hit = await db.suppressionList.findFirst({
      where: {
        organizationId,
        OR: entries.map((e) => ({ type: e.type as SuppressionType, normalizedValue: e.normalizedValue })),
        AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }]
      },
      select: { type: true, reason: true }
    });

    return hit ? { type: hit.type, reason: hit.reason } : null;
  }

  /**
   * Batch form of findLeadSuppression for campaigns: returns the ids of leads with
   * any matching, unexpired SuppressionList entry (any channel scope, like the
   * single-lead check). Runs a few queries per 500 leads instead of two per lead.
   */
  async findSuppressedLeadIds(
    leadIds: readonly string[],
    organizationId: string,
    db: SuppressionLookupClient = prisma
  ): Promise<Set<string>> {
    const suppressed = new Set<string>();
    const CHUNK = 500;
    for (let i = 0; i < leadIds.length; i += CHUNK) {
      const leads = await db.lead.findMany({
        where: { id: { in: leadIds.slice(i, i + CHUNK) as string[] }, organizationId },
        select: {
          id: true,
          primaryPhone: true,
          primaryEmail: true,
          website: true,
          contacts: { select: { type: true, normalizedValue: true } }
        }
      });

      const leadsByKey = new Map<string, string[]>();
      for (const lead of leads) {
        const entries = [
          ...buildSuppressionListEntries({ phone: lead.primaryPhone, email: lead.primaryEmail, domain: lead.website }),
          ...lead.contacts.flatMap((c) =>
            c.type === 'EMAIL'
              ? buildSuppressionListEntries({ email: c.normalizedValue })
              : c.type === 'PHONE' || c.type === 'WHATSAPP'
                ? buildSuppressionListEntries({ phone: c.normalizedValue })
                : []
          )
        ];
        for (const e of entries) {
          const key = `${e.type}:${e.normalizedValue}`;
          const list = leadsByKey.get(key) ?? [];
          list.push(lead.id);
          leadsByKey.set(key, list);
        }
      }
      if (leadsByKey.size === 0) continue;

      const pairs = Array.from(leadsByKey.keys()).map((key) => {
        const at = key.indexOf(':');
        return { type: key.slice(0, at) as SuppressionType, normalizedValue: key.slice(at + 1) };
      });
      for (let j = 0; j < pairs.length; j += CHUNK) {
        const hits = await db.suppressionList.findMany({
          where: {
            organizationId,
            OR: pairs.slice(j, j + CHUNK),
            AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }]
          },
          select: { type: true, normalizedValue: true }
        });
        for (const hit of hits) {
          for (const leadId of leadsByKey.get(`${hit.type}:${hit.normalizedValue}`) ?? []) suppressed.add(leadId);
        }
      }
    }
    return suppressed;
  }

  /**
   * Hard rule 2.1.2: blocks draft generation, demo generation and CRM moves
   * into outreach stages for suppressed contacts with 409 SUPPRESSED_CONTACT.
   * The matched contact value is never put in the error.
   */
  async assertLeadNotSuppressed(
    leadId: string,
    organizationId: string,
    action: string,
    db: SuppressionLookupClient = prisma
  ): Promise<void> {
    const hit = await this.findLeadSuppression(leadId, organizationId, db);
    if (hit) {
      throw new AppError(
        ErrorCodes.SUPPRESSED_CONTACT,
        `This lead's contact is on the suppression list; ${action} is blocked.`,
        409,
        { matchType: hit.type, reason: hit.reason }
      );
    }
  }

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

    const recordMatch = checkSuppression(buyer, candidates);
    if (recordMatch.isSuppressed) {
      return recordMatch;
    }

    // Also honour the canonical SuppressionList (opt-outs added outside sales
    // missions, e.g. unsubscribe links or lead-level suppression).
    const entries = buildSuppressionListEntries({ phone: buyer.phone, email: buyer.email, domain: buyer.website });
    if (entries.length > 0) {
      const listHit = await prisma.suppressionList.findFirst({
        where: {
          organizationId,
          OR: entries.map((e) => ({ type: e.type as SuppressionType, normalizedValue: e.normalizedValue })),
          AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }]
        },
        select: { type: true, reason: true }
      });
      if (listHit) {
        return {
          isSuppressed: true,
          matchedKey: listHit.type as 'PHONE' | 'EMAIL' | 'DOMAIN',
          matchedValue: null,
          reason: listHit.reason,
          reviewStatus: 'HARD_SUPPRESSED'
        };
      }
    }

    return recordMatch;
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

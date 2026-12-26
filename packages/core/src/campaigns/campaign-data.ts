/**
 * M10 helpers shared by the API (builder, preview, approval) and the worker
 * (send-time checks): template values for a lead, batch suppression lookup,
 * adding an address to the SuppressionList, and pausing a campaign.
 */
import { SuppressionType, type PrismaClient, type Prisma } from '@leadmate/db';
import { buildSuppressionListEntries } from '../outreach/suppression-list-entries.js';
import type { CampaignTemplateValues } from './campaign-template.js';

type Db = PrismaClient | Prisma.TransactionClient;

const countryNames = new Intl.DisplayNames(['en'], { type: 'region' });

/** "DE" → "Germany"; the code itself when unknown. */
export function countryDisplayName(code: string | null | undefined): string | null {
  if (!code) return null;
  try {
    return countryNames.of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

export interface CampaignTemplateContext {
  readonly organizationName: string;
  readonly demo: { readonly title: string; readonly demoUrl: string; readonly status: string } | null;
  readonly file?: { readonly fileName: string } | null;
}

export function buildCampaignTemplateValues(
  campaign: CampaignTemplateContext,
  lead: { name: string; city: string; country: string; category: string }
): CampaignTemplateValues {
  const demoActive = campaign.demo?.status === 'ACTIVE';
  return {
    business_name: lead.name,
    city: lead.city,
    country: countryDisplayName(lead.country),
    category: lead.category,
    demo_link: demoActive ? campaign.demo?.demoUrl : null,
    demo_title: demoActive ? campaign.demo?.title : null,
    // Each contact gets an own link when the email is sent; previews show the file name.
    pdf_link: campaign.file ? `[PDF: ${campaign.file.fileName}]` : null,
    sender_name: campaign.organizationName
  };
}

/**
 * Ids of leads with any matching, unexpired SuppressionList entry (any channel
 * scope): primary phone/email, website domain, every stored contact, and the
 * extra email given per lead (the address a campaign approved). Batched per
 * 500 leads.
 */
export async function findSuppressedCampaignLeadIds(
  db: Pick<Db, 'lead' | 'suppressionList'>,
  leadIds: readonly string[],
  organizationId: string,
  extraEmails: ReadonlyMap<string, string | null | undefined> = new Map(),
  now: Date = new Date()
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
      const extra = extraEmails.get(lead.id);
      const entries = [
        ...buildSuppressionListEntries({ phone: lead.primaryPhone, email: lead.primaryEmail, domain: lead.website }),
        ...(extra ? buildSuppressionListEntries({ email: extra }) : []),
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
        if (!list.includes(lead.id)) list.push(lead.id);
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
          AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }]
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
 * Puts an email address on the SuppressionList (EMAIL scope) unless an
 * unexpired entry exists. Returns true when a row was created or renewed.
 */
export async function suppressEmailAddress(
  db: Pick<Db, 'suppressionList'>,
  input: {
    organizationId: string;
    email: string;
    reason: 'INVALID' | 'COMPLAINT' | 'OPT_OUT';
    sourceNote: string;
    addedBy: string;
  }
): Promise<boolean> {
  const value = input.email.trim().toLowerCase();
  if (!value.includes('@')) return false;
  const where = {
    organizationId_type_normalizedValue_channelScope: {
      organizationId: input.organizationId,
      type: 'EMAIL' as const,
      normalizedValue: value,
      channelScope: 'EMAIL' as const
    }
  };
  const existing = await db.suppressionList.findUnique({ where, select: { id: true, expiresAt: true } });
  if (existing && existing.expiresAt === null) return false;
  if (existing) {
    await db.suppressionList.update({ where, data: { expiresAt: null, reason: input.reason, sourceNote: input.sourceNote } });
    return true;
  }
  await db.suppressionList.create({
    data: {
      organizationId: input.organizationId,
      type: 'EMAIL',
      normalizedValue: value,
      channelScope: 'EMAIL',
      reason: input.reason,
      sourceNote: input.sourceNote,
      addedBy: input.addedBy
    }
  });
  return true;
}

/**
 * Pauses a RUNNING campaign with a reason and writes an AuditLog row.
 * `userId` null means the system paused it. Returns false when it was not running.
 */
export async function pauseEmailCampaign(
  db: Pick<Db, 'emailCampaign' | 'auditLog'>,
  input: { campaignId: string; organizationId: string; reason: string; userId?: string | null; now?: Date }
): Promise<boolean> {
  const updated = await db.emailCampaign.updateMany({
    where: { id: input.campaignId, organizationId: input.organizationId, status: 'RUNNING' },
    data: { status: 'PAUSED', pausedAt: input.now ?? new Date(), pauseReason: input.reason.slice(0, 500) }
  });
  if (updated.count === 0) return false;
  await db.auditLog.create({
    data: {
      organizationId: input.organizationId,
      userId: input.userId ?? null,
      action: input.userId ? 'email_campaign.paused' : 'email_campaign.auto_paused',
      entityType: 'EmailCampaign',
      entityId: input.campaignId,
      after: { reason: input.reason.slice(0, 500) }
    }
  });
  return true;
}

/**
 * Saved Excel/CSV lists. The rows are written by the importer; who bounced or
 * opted out is looked up in the SuppressionList each time, so an address found
 * bad by any campaign leaves every list at once.
 */
import prisma, { Prisma } from '@leadmate/db';
import { contactListRowState, csvRow, findSuppressedCampaignLeadIds } from '@leadmate/core';
import type {
  ContactListDetailDto,
  ContactListSendableDto,
  ContactListState,
  ContactListSummaryDto,
  CreateContactListInput,
  LawfulBasis,
  ListContactListEntriesQuery
} from '@leadmate/shared';
import { NotFoundError } from '../lib/errors.js';

export interface ContactListContext {
  organizationId: string;
  userId: string;
}

interface Row {
  id: string;
  rowNumber: number;
  email: string | null;
  lead: { id: string; name: string; country: string } | null;
  state: ContactListState;
  reason: string | null;
  detail: string | null;
}

const CHUNK = 1000;

export class ContactListService {
  private async load(id: string, organizationId: string) {
    const list = await prisma.contactList.findFirst({ where: { id, organizationId } });
    if (!list) throw new NotFoundError('Saved list not found');
    return list;
  }

  private audit(db: Prisma.TransactionClient, ctx: ContactListContext, action: string, id: string, after: Prisma.InputJsonValue) {
    return db.auditLog.create({
      data: { organizationId: ctx.organizationId, userId: ctx.userId, action, entityType: 'ContactList', entityId: id, after }
    });
  }

  /** Every row with its state of today, in file order (cells are loaded separately). */
  private async rows(listId: string, organizationId: string): Promise<Row[]> {
    const entries = await prisma.contactListEntry.findMany({
      where: { listId, organizationId },
      orderBy: { rowNumber: 'asc' },
      select: {
        id: true,
        rowNumber: true,
        email: true,
        skipReason: true,
        lead: { select: { id: true, name: true, country: true, primaryEmail: true } }
      }
    });
    // Email goes to the address of the contact, which can differ from the file (same company, saved before).
    const emailOf = (e: (typeof entries)[number]) => (e.lead?.primaryEmail ?? e.email)?.trim().toLowerCase() ?? null;
    const emails = [...new Set(entries.map(emailOf).filter((v): v is string => !!v))];
    const leadIds = [...new Set(entries.flatMap((e) => (e.lead ? [e.lead.id] : [])))];
    const suppressedLeads = await findSuppressedCampaignLeadIds(prisma, leadIds, organizationId);
    const suppression = new Map<string, { reason: string; note: string | null }>();
    for (let i = 0; i < emails.length; i += CHUNK) {
      const hits = await prisma.suppressionList.findMany({
        where: {
          organizationId,
          type: 'EMAIL',
          normalizedValue: { in: emails.slice(i, i + CHUNK) },
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }]
        },
        select: { normalizedValue: true, reason: true, sourceNote: true }
      });
      for (const hit of hits) {
        // Someone who asked for no email stays "stopped", even if the address also bounced.
        const known = suppression.get(hit.normalizedValue);
        if (!known || known.reason === 'INVALID') suppression.set(hit.normalizedValue, { reason: hit.reason, note: hit.sourceNote });
      }
    }
    return entries.map((e) => {
      const email = emailOf(e);
      const hit = email ? suppression.get(email) : undefined;
      const { state, reason } = contactListRowState({
        skipReason: e.skipReason,
        hasContact: e.lead !== null,
        emailSuppression: hit?.reason ?? null,
        isSuppressed: e.lead ? suppressedLeads.has(e.lead.id) : false
      });
      return { id: e.id, rowNumber: e.rowNumber, email, lead: e.lead, state, reason, detail: state === 'BOUNCED' ? (hit?.note ?? null) : null };
    });
  }

  private count(rows: readonly Row[]): Record<ContactListState, number> {
    const counts = { ACTIVE: 0, BOUNCED: 0, STOPPED: 0, SKIPPED: 0 };
    for (const r of rows) counts[r.state]++;
    return counts;
  }

  async create(input: CreateContactListInput, ctx: ContactListContext): Promise<{ id: string }> {
    return prisma.$transaction(async (tx) => {
      const list = await tx.contactList.create({
        data: { ...input, organizationId: ctx.organizationId, createdByUserId: ctx.userId },
        select: { id: true }
      });
      await this.audit(tx, ctx, 'contact_list.created', list.id, { name: input.name, fileName: input.fileName });
      return list;
    });
  }

  async list(ctx: ContactListContext): Promise<ContactListSummaryDto[]> {
    const lists = await prisma.contactList.findMany({
      where: { organizationId: ctx.organizationId },
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: { createdByUser: { select: { name: true } }, _count: { select: { entries: true } } }
    });
    const bounced = await prisma.$queryRaw<{ list_id: string; n: number }[]>`
      SELECT e.list_id, COUNT(DISTINCT e.id)::int AS n
      FROM contact_list_entries e
      LEFT JOIN leads l ON l.id = e.lead_id
      JOIN suppression_lists s
        ON s.organization_id = e.organization_id
       AND s.type = 'EMAIL'
       AND s.reason = 'INVALID'
       AND s.normalized_value = LOWER(TRIM(COALESCE(l.primary_email, e.email)))
       AND (s.expires_at IS NULL OR s.expires_at > NOW())
      WHERE e.organization_id = ${ctx.organizationId}
        AND (e.skip_reason IS NULL OR e.skip_reason = 'SUPPRESSED')
        -- Someone who also asked for no email counts as stopped, not bounced.
        AND NOT EXISTS (
          SELECT 1 FROM suppression_lists o
          WHERE o.organization_id = s.organization_id AND o.type = 'EMAIL' AND o.normalized_value = s.normalized_value
            AND o.reason <> 'INVALID' AND (o.expires_at IS NULL OR o.expires_at > NOW())
        )
      GROUP BY e.list_id`;
    const byList = new Map(bounced.map((b) => [b.list_id, b.n]));
    return lists.map((l) => ({
      id: l.id,
      name: l.name,
      fileName: l.fileName,
      createdAt: l.createdAt,
      createdByName: l.createdByUser?.name ?? null,
      rows: l._count.entries,
      bounced: byList.get(l.id) ?? 0
    }));
  }

  async get(id: string, query: ListContactListEntriesQuery, ctx: ContactListContext): Promise<ContactListDetailDto> {
    const list = await this.load(id, ctx.organizationId);
    const all = await this.rows(id, ctx.organizationId);
    const wanted = query.state === 'ALL' ? all : all.filter((r) => r.state === query.state);
    const page = wanted.slice((query.page - 1) * query.limit, query.page * query.limit);
    const [cells, emails] = await Promise.all([
      prisma.contactListEntry.findMany({ where: { id: { in: page.map((r) => r.id) } }, select: { id: true, cells: true } }),
      prisma.emailCampaignRecipient.findMany({
        where: { organizationId: ctx.organizationId, leadId: { in: page.flatMap((r) => (r.lead ? [r.lead.id] : [])) }, lastSentAt: { not: null } },
        orderBy: { lastSentAt: 'desc' },
        distinct: ['leadId'],
        select: { leadId: true, status: true, lastSentAt: true, repliedAt: true }
      })
    ]);
    const cellsOf = new Map(cells.map((c) => [c.id, c.cells]));
    const emailOf = new Map(emails.map((e) => [e.leadId, e]));
    return {
      id: list.id,
      name: list.name,
      fileName: list.fileName,
      columns: list.columns,
      createdAt: list.createdAt,
      counts: this.count(all),
      entries: page.map((r) => {
        const last = r.lead ? emailOf.get(r.lead.id) : undefined;
        return {
          rowNumber: r.rowNumber,
          cells: cellsOf.get(r.id) ?? [],
          email: r.email,
          state: r.state,
          reason: r.reason,
          detail: r.detail,
          lastEmail: last ? { status: last.status, sentAt: last.lastSentAt!, repliedAt: last.repliedAt } : null
        };
      }),
      total: wanted.length,
      page: query.page,
      totalPages: Math.max(1, Math.ceil(wanted.length / query.limit))
    };
  }

  /** The contacts of a list who may get email today. The campaign checks each one again. */
  async sendable(id: string, ctx: ContactListContext): Promise<ContactListSendableDto> {
    const list = await this.load(id, ctx.organizationId);
    const rows = await this.rows(id, ctx.organizationId);
    const contacts = new Map(rows.filter((r) => r.state === 'ACTIVE' && r.lead).map((r) => [r.lead!.id, r]));
    const countries = new Map<string, number>();
    let withoutName = 0;
    for (const { lead, email } of contacts.values()) {
      countries.set(lead!.country, (countries.get(lead!.country) ?? 0) + 1);
      // The importer lists a nameless contact under its email address or domain.
      const name = lead!.name.toLowerCase();
      if (email && (name === email || email.endsWith(`@${name}`))) withoutName++;
    }
    return {
      id: list.id,
      name: list.name,
      lawfulBasis: list.lawfulBasis as LawfulBasis,
      rows: rows.length,
      leadIds: [...contacts.keys()],
      countries: [...countries].map(([country, n]) => ({ country, contacts: n })).sort((a, b) => b.contacts - a.contacts),
      withoutName,
      counts: this.count(rows)
    };
  }

  async rename(id: string, name: string, ctx: ContactListContext): Promise<void> {
    await prisma.$transaction(async (tx) => {
      const updated = await tx.contactList.updateMany({ where: { id, organizationId: ctx.organizationId }, data: { name } });
      if (updated.count === 0) throw new NotFoundError('Saved list not found');
      await this.audit(tx, ctx, 'contact_list.renamed', id, { name });
    });
  }

  /** Deletes the saved list only: its contacts and sent campaigns stay. */
  async remove(id: string, ctx: ContactListContext): Promise<void> {
    await prisma.$transaction(async (tx) => {
      const removed = await tx.contactList.deleteMany({ where: { id, organizationId: ctx.organizationId } });
      if (removed.count === 0) throw new NotFoundError('Saved list not found');
      await this.audit(tx, ctx, 'contact_list.deleted', id, {});
    });
  }

  /** The list without bounced, opted-out and unusable rows, as CSV that opens in Excel. */
  async exportCsv(id: string, ctx: ContactListContext): Promise<string> {
    const list = await this.load(id, ctx.organizationId);
    const keep = new Set((await this.rows(id, ctx.organizationId)).filter((r) => r.state === 'ACTIVE').map((r) => r.id));
    const entries = await prisma.contactListEntry.findMany({
      where: { listId: id, organizationId: ctx.organizationId },
      orderBy: { rowNumber: 'asc' },
      select: { id: true, cells: true }
    });
    const kept = entries.filter((e) => keep.has(e.id));
    await this.audit(prisma, ctx, 'contact_list.exported', id, { rows: kept.length });
    // The BOM makes Excel read the file as UTF-8.
    return `\uFEFF${csvRow(list.columns)}${kept.map((e) => csvRow(e.cells)).join('')}`;
  }
}

export const contactListService = new ContactListService();

/**
 * Own contact lists: manual lead create and CSV import.
 *
 * - Parsing / validation / normalization lives in @leadmate/core (pure).
 * - Every lead records where it came from (sourceNote) and the lawful basis
 *   the owner states for contacting it (EU/UK rules). Nothing is guessed.
 * - Duplicates (same email or same website domain in the organization) are
 *   reported, never merged or overwritten.
 * - Contacts on the suppression list are not imported again.
 * - Optional MX check skips emails whose domain cannot receive mail.
 * - Sales executives get the leads they create assigned to themselves, so
 *   they can see them (they only see assigned leads).
 * - Nothing is sent: import only creates CRM records.
 */
import { promises as dnsPromises } from 'node:dns';
import prisma, { ContactType, PhoneType, ContactStatus, EvidenceType, SuppressionType } from '@leadmate/db';
import {
  parseCsv,
  csvRowsToRecords,
  normalizeImportRow,
  domainAcceptsMail,
  buildSuppressionListEntries,
  LEAD_IMPORT_MAX_ROWS,
  type NormalizedImportRow,
  type MxResolver
} from '@leadmate/core';
import {
  CONTACT_LIST_LIMITS,
  Permissions,
  hasPermission,
  Role,
  ErrorCodes,
  type LeadCreateRequest,
  type LeadImportRequest,
  type LeadImportReport,
  type LeadImportRowIssue
} from '@leadmate/shared';
import { AppError, BadRequestError, ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../lib/errors.js';
import type { LeadRequestContext } from './lead.service.js';

/** Most distinct email domains one import may MX-check (keeps the request short). */
export const MX_CHECK_MAX_DOMAINS = 100;
const MX_TIMEOUT_MS = 2000;
const MX_CONCURRENCY = 10;
/** Most issue rows returned in a report (the counts stay exact). */
const REPORT_ISSUE_LIMIT = 200;

interface ProvenanceInput {
  sourceName: 'MANUAL_ENTRY' | 'CSV_IMPORT';
  sourceNote: string;
  lawfulBasis: LeadCreateRequest['lawfulBasis'];
  consentNote?: string;
}

/** Cells are kept as they were, without control characters (PostgreSQL refuses a NUL). */
// eslint-disable-next-line no-control-regex
const cleanCell = (cell: string) => cell.replace(/[\u0000-\u001F\u007F]+/g, ' ').trim().slice(0, CONTACT_LIST_LIMITS.CELL_MAX);

type DuplicateIndex = { byEmail: Map<string, string>; byDomain: Map<string, string> };

const defaultMxResolver: MxResolver = (domain) =>
  Promise.race([
    dnsPromises.resolveMx(domain),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(Object.assign(new Error('MX lookup timed out'), { code: 'ETIMEOUT' })), MX_TIMEOUT_MS)
    )
  ]);

export class LeadImportService {
  constructor(private readonly resolveMx: MxResolver = defaultMxResolver) {}

  /** POST /api/v1/leads */
  async createLead(input: LeadCreateRequest, context: LeadRequestContext): Promise<{ leadId: string }> {
    const result = normalizeImportRow(
      {
        name: input.name,
        category: input.category,
        email: input.email,
        phone: input.phone,
        website: input.website,
        city: input.city,
        address: input.address,
        country: input.country
      },
      {}
    );
    if (!result.ok) {
      throw new ValidationError('Lead could not be created', { reason: result.reason });
    }
    const row = result.row;

    const duplicates = await this.loadDuplicateIndex([row], context.organizationId);
    const existing = this.findDuplicate(row, duplicates);
    if (existing) {
      throw new ConflictError('A lead with this email or website already exists', { existingLeadId: existing });
    }
    const suppressed = await this.loadSuppressedValues([row], context.organizationId);
    if (this.isSuppressed(row, suppressed)) {
      throw new AppError(ErrorCodes.SUPPRESSED_CONTACT, 'This contact is on the suppression list and cannot be added.', 409);
    }

    const leadId = await this.persistLead(row, { sourceName: 'MANUAL_ENTRY', ...input }, context, 'lead.created');
    return { leadId };
  }

  /** POST /api/v1/leads/import */
  async importLeads(input: LeadImportRequest, context: LeadRequestContext): Promise<LeadImportReport> {
    const rows = parseCsv(input.csv);
    if (rows.length < 2) throw new BadRequestError('The CSV needs a header row and at least one data row');
    const { records, mapping } = csvRowsToRecords(rows);
    if (mapping.name === undefined && !(input.simpleList && mapping.email !== undefined)) {
      throw new BadRequestError('The CSV needs a name column (name, business, company)');
    }
    if (mapping.email === undefined && mapping.phone === undefined && mapping.website === undefined) {
      throw new BadRequestError('The CSV needs an email, phone or website column');
    }
    if (records.length > LEAD_IMPORT_MAX_ROWS) {
      throw new BadRequestError(`The CSV has ${records.length} rows; the limit is ${LEAD_IMPORT_MAX_ROWS} per import`);
    }

    if (input.savedList) {
      if (!context.role || !hasPermission(context.role as Role, Permissions.CAMPAIGNS_MANAGE)) throw new ForbiddenError('You cannot save contact lists');
      const list = await prisma.contactList.findFirst({
        where: { id: input.savedList.id, organizationId: context.organizationId },
        select: { id: true }
      });
      if (!list) throw new NotFoundError('The saved list was not found');
    }

    const rejected: LeadImportRowIssue[] = [];
    const duplicatesOut: LeadImportRowIssue[] = [];
    const valid: Array<{ rowNumber: number; row: NormalizedImportRow }> = [];

    records.forEach((record, i) => {
      const res = normalizeImportRow(record, {
        country: input.defaultCountry,
        category: input.defaultCategory,
        simpleList: input.simpleList
      });
      if (res.ok) valid.push({ rowNumber: i + 1, row: res.row });
      else rejected.push({ row: i + 1, reason: res.reason });
    });

    // MX check (optional): domains that publish no mail server are skipped.
    let deadDomains = new Set<string>();
    if (input.checkMx) {
      const domains = [...new Set(valid.map((v) => v.row.emailDomain).filter((d): d is string => !!d))];
      if (domains.length > MX_CHECK_MAX_DOMAINS) {
        throw new BadRequestError(
          `MX check covers at most ${MX_CHECK_MAX_DOMAINS} email domains per import (this file has ${domains.length}). Split the file or turn the check off.`
        );
      }
      deadDomains = await this.findDomainsWithoutMail(domains);
    }

    const duplicateIndex = await this.loadDuplicateIndex(valid.map((v) => v.row), context.organizationId);
    const suppressed = await this.loadSuppressedValues(valid.map((v) => v.row), context.organizationId);
    const seenInFile = { emails: new Set<string>(), domains: new Set<string>() };
    const toCreate: Array<{ rowNumber: number; row: NormalizedImportRow }> = [];

    for (const item of valid) {
      const { row, rowNumber } = item;
      if (row.emailDomain && deadDomains.has(row.emailDomain)) {
        rejected.push({ row: rowNumber, reason: 'NO_MAIL_SERVER' });
        continue;
      }
      if (this.isSuppressed(row, suppressed)) {
        rejected.push({ row: rowNumber, reason: 'SUPPRESSED' });
        continue;
      }
      const existingLeadId = this.findDuplicate(row, duplicateIndex);
      if (existingLeadId) {
        duplicatesOut.push({ row: rowNumber, reason: 'ALREADY_IN_CRM', existingLeadId });
        continue;
      }
      if ((row.email && seenInFile.emails.has(row.email)) || (row.normalizedWebsite && seenInFile.domains.has(row.normalizedWebsite))) {
        duplicatesOut.push({ row: rowNumber, reason: 'DUPLICATE_IN_FILE' });
        continue;
      }
      if (row.email) seenInFile.emails.add(row.email);
      if (row.normalizedWebsite) seenInFile.domains.add(row.normalizedWebsite);
      toCreate.push(item);
    }

    const existingLeadIds = [...new Set(duplicatesOut.map((d) => d.existingLeadId).filter((id): id is string => !!id))];
    const countries = await this.countCountries(toCreate.map((c) => c.row.country), existingLeadIds, context.organizationId);
    const withoutName = toCreate.filter((c) => !records[c.rowNumber - 1].name?.trim()).length;

    const createdLeadIds: string[] = [];
    if (!input.dryRun) {
      const provenance: ProvenanceInput = {
        sourceName: 'CSV_IMPORT',
        sourceNote: input.sourceNote,
        lawfulBasis: input.lawfulBasis,
        consentNote: input.consentNote
      };
      for (const { row } of toCreate) {
        createdLeadIds.push(await this.persistLead(row, provenance, context, null));
      }
      if (input.savedList) {
        const leadOfRow = new Map(toCreate.map((c, i) => [c.rowNumber, createdLeadIds[i]]));
        const issueOfRow = new Map([...rejected, ...duplicatesOut].map((issue) => [issue.row, issue]));
        await prisma.contactListEntry.createMany({
          data: records.map((record, i) => {
            const issue = issueOfRow.get(i + 1);
            const leadId = leadOfRow.get(i + 1) ?? issue?.existingLeadId ?? null;
            return {
              organizationId: context.organizationId,
              listId: input.savedList!.id,
              rowNumber: input.savedList!.firstRow + i,
              cells: rows[i + 1].slice(0, CONTACT_LIST_LIMITS.COLUMNS_MAX).map(cleanCell),
              email: cleanCell(record.email ?? '').toLowerCase().slice(0, 320) || null,
              leadId,
              skipReason: leadId ? null : (issue?.reason ?? null)
            };
          }),
          // The same part sent again (after a lost connection) changes nothing.
          skipDuplicates: true
        });
      }
      await prisma.auditLog.create({
        data: {
          organizationId: context.organizationId,
          userId: context.userId,
          action: 'lead.imported',
          entityType: 'Lead',
          entityId: null,
          after: {
            sourceNote: input.sourceNote,
            lawfulBasis: input.lawfulBasis,
            totalRows: records.length,
            created: createdLeadIds.length,
            duplicates: duplicatesOut.length,
            rejected: rejected.length,
            checkMx: input.checkMx
          }
        }
      });
    }

    rejected.sort((a, b) => a.row - b.row);
    return {
      dryRun: input.dryRun,
      totalRows: records.length,
      created: input.dryRun ? toCreate.length : createdLeadIds.length,
      createdLeadIds,
      existingLeadIds,
      countries,
      withoutName,
      duplicates: duplicatesOut.slice(0, REPORT_ISSUE_LIMIT),
      rejected: rejected.slice(0, REPORT_ISSUE_LIMIT),
      columns: mapping as Record<string, number>
    };
  }

  private async countCountries(
    newCountries: string[],
    existingLeadIds: string[],
    organizationId: string
  ): Promise<{ country: string; contacts: number }[]> {
    const counts = new Map<string, number>();
    for (const country of newCountries) counts.set(country, (counts.get(country) ?? 0) + 1);
    if (existingLeadIds.length > 0) {
      const groups = await prisma.lead.groupBy({
        by: ['country'],
        where: { organizationId, id: { in: existingLeadIds } },
        _count: { _all: true }
      });
      for (const g of groups) counts.set(g.country, (counts.get(g.country) ?? 0) + g._count._all);
    }
    return [...counts].map(([country, contacts]) => ({ country, contacts })).sort((a, b) => b.contacts - a.contacts);
  }

  private async findDomainsWithoutMail(domains: string[]): Promise<Set<string>> {
    const dead = new Set<string>();
    let next = 0;
    const worker = async () => {
      while (next < domains.length) {
        const domain = domains[next++];
        if (!(await domainAcceptsMail(domain, this.resolveMx))) dead.add(domain);
      }
    };
    await Promise.all(Array.from({ length: Math.min(MX_CONCURRENCY, domains.length) }, worker));
    return dead;
  }

  private async loadDuplicateIndex(rows: NormalizedImportRow[], organizationId: string): Promise<DuplicateIndex> {
    const emails = [...new Set(rows.map((r) => r.email).filter((e): e is string => !!e))];
    const domains = [...new Set(rows.map((r) => r.normalizedWebsite).filter((d): d is string => !!d))];
    const index: DuplicateIndex = { byEmail: new Map(), byDomain: new Map() };
    if (emails.length === 0 && domains.length === 0) return index;

    const [leads, contacts] = await Promise.all([
      prisma.lead.findMany({
        where: {
          organizationId,
          OR: [
            ...(emails.length ? [{ primaryEmail: { in: emails } }] : []),
            ...(domains.length ? [{ normalizedWebsite: { in: domains } }] : [])
          ]
        },
        select: { id: true, primaryEmail: true, normalizedWebsite: true }
      }),
      emails.length
        ? prisma.leadContact.findMany({
            where: { type: ContactType.EMAIL, normalizedValue: { in: emails }, lead: { organizationId } },
            select: { leadId: true, normalizedValue: true }
          })
        : Promise.resolve([])
    ]);
    for (const lead of leads) {
      if (lead.primaryEmail) index.byEmail.set(lead.primaryEmail.toLowerCase(), lead.id);
      if (lead.normalizedWebsite) index.byDomain.set(lead.normalizedWebsite, lead.id);
    }
    for (const c of contacts) index.byEmail.set(c.normalizedValue.toLowerCase(), c.leadId);
    return index;
  }

  private findDuplicate(row: NormalizedImportRow, index: DuplicateIndex): string | null {
    if (row.email && index.byEmail.has(row.email)) return index.byEmail.get(row.email)!;
    if (row.normalizedWebsite && index.byDomain.has(row.normalizedWebsite)) return index.byDomain.get(row.normalizedWebsite)!;
    return null;
  }

  private suppressionEntries(row: NormalizedImportRow) {
    const entries = buildSuppressionListEntries({ email: row.email, phone: row.phone, domain: row.normalizedWebsite });
    // Non-BD numbers are kept as +E.164 by the importer; check that form too.
    if (row.phone && !entries.some((e) => e.type === 'PHONE')) entries.push({ type: 'PHONE', normalizedValue: row.phone });
    return entries;
  }

  private async loadSuppressedValues(rows: NormalizedImportRow[], organizationId: string): Promise<Set<string>> {
    const entries = rows.flatMap((r) => this.suppressionEntries(r));
    if (entries.length === 0) return new Set();
    const hits = await prisma.suppressionList.findMany({
      where: {
        organizationId,
        OR: entries.map((e) => ({ type: e.type as SuppressionType, normalizedValue: e.normalizedValue })),
        AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }]
      },
      select: { type: true, normalizedValue: true }
    });
    return new Set(hits.map((h) => `${h.type}:${h.normalizedValue}`));
  }

  private isSuppressed(row: NormalizedImportRow, suppressed: Set<string>): boolean {
    return this.suppressionEntries(row).some((e) => suppressed.has(`${e.type}:${e.normalizedValue}`));
  }

  private async persistLead(
    row: NormalizedImportRow,
    provenance: ProvenanceInput,
    context: LeadRequestContext,
    auditAction: 'lead.created' | null
  ): Promise<string> {
    const { organizationId, userId } = context;
    const assignToSelf = context.role === Role.SALES_EXECUTIVE;
    const now = new Date();

    return prisma.$transaction(async (tx) => {
      const lead = await tx.lead.create({
        data: {
          organizationId,
          name: row.name,
          normalizedName: row.normalizedName,
          category: row.category,
          address: row.address,
          // No silent "Dhaka" default for imported businesses.
          city: row.city ?? '',
          region: null,
          country: row.country,
          primaryEmail: row.email,
          primaryPhone: row.phone,
          website: row.website,
          normalizedWebsite: row.normalizedWebsite,
          primarySource: provenance.sourceName,
          sourceNote: provenance.sourceNote,
          lawfulBasis: provenance.lawfulBasis,
          consentNote: provenance.consentNote ?? null,
          consentRecordedAt: provenance.lawfulBasis === 'CONSENT' ? now : null,
          assignedUserId: assignToSelf ? userId : null,
          assignedAt: assignToSelf ? now : null
        },
        select: { id: true }
      });

      await tx.leadSource.create({
        data: {
          leadId: lead.id,
          organizationId,
          sourceName: provenance.sourceName,
          rawData: { sourceNote: provenance.sourceNote, notes: row.notes, importedBy: userId }
        }
      });

      const evidence = {
        sourceName: provenance.sourceName,
        evidenceType: EvidenceType.MANUAL_CONFIRMED,
        snippet: provenance.sourceNote.slice(0, 300)
      };
      if (row.email) {
        await tx.leadContact.create({
          data: {
            leadId: lead.id,
            type: ContactType.EMAIL,
            rawValue: row.email,
            normalizedValue: row.email,
            phoneType: PhoneType.UNKNOWN,
            status: ContactStatus.FOUND,
            isPrimary: true,
            evidence: { create: evidence }
          }
        });
      }
      if (row.phone) {
        await tx.leadContact.create({
          data: {
            leadId: lead.id,
            type: ContactType.PHONE,
            rawValue: row.phone,
            normalizedValue: row.phone,
            phoneType: PhoneType.UNKNOWN,
            status: ContactStatus.FOUND,
            isPrimary: true,
            evidence: { create: evidence }
          }
        });
      }

      if (auditAction) {
        await tx.auditLog.create({
          data: {
            organizationId,
            userId,
            action: auditAction,
            entityType: 'Lead',
            entityId: lead.id,
            after: { source: provenance.sourceName, sourceNote: provenance.sourceNote, lawfulBasis: provenance.lawfulBasis, country: row.country }
          }
        });
      }
      return lead.id;
    });
  }
}

export const leadImportService = new LeadImportService();

import { z } from 'zod';
import {
  ContactType,
  PhoneType,
  ContactStatus,
  WhatsAppStatus,
  EvidenceType,
  WebsiteStatus,
  OnlinePresenceType,
  SuppressionReason,
  DuplicateMatchLevel,
  DuplicateAction,
  CrmStage
} from '../enums.js';
import { cursorPaginationSchema } from './pagination.js';
import { assigneeSummarySchema } from './crm.js';

// Helper for parsing boolean query parameters correctly ("true" -> true, "false" -> false)
const booleanQueryParamSchema = z
  .union([z.boolean(), z.string()])
  .optional()
  .transform((val) => {
    if (val === undefined || val === null || val === '') return undefined;
    if (typeof val === 'boolean') return val;
    const lower = val.toLowerCase().trim();
    if (lower === 'true' || lower === '1') return true;
    if (lower === 'false' || lower === '0') return false;
    return undefined;
  });

/* =========================================================
 * Contact & Evidence Schemas
 * ========================================================= */

export const contactEvidenceSchema = z.object({
  id: z.string().uuid(),
  contactId: z.string().uuid(),
  sourceName: z.string().min(1).max(100),
  sourceUrl: z.string().nullable().optional(),
  evidenceType: z.nativeEnum(EvidenceType),
  snippet: z.string().nullable().optional(),
  discoveredAt: z.union([z.date(), z.string()])
});

export type ContactEvidence = z.infer<typeof contactEvidenceSchema>;

export const leadContactSchema = z.object({
  id: z.string().uuid(),
  leadId: z.string().uuid(),
  type: z.nativeEnum(ContactType),
  rawValue: z.string().min(1).max(255),
  normalizedValue: z.string().min(1).max(255),
  phoneType: z.nativeEnum(PhoneType).nullable().optional(),
  status: z.nativeEnum(ContactStatus),
  whatsappStatus: z.nativeEnum(WhatsAppStatus),
  isPrimary: z.boolean(),
  isSuppressed: z.boolean().default(false),
  suppressionReason: z.nativeEnum(SuppressionReason).nullable().optional(),
  evidence: z.array(contactEvidenceSchema).optional().default([]),
  createdAt: z.union([z.date(), z.string()]),
  updatedAt: z.union([z.date(), z.string()])
});

export type LeadContact = z.infer<typeof leadContactSchema>;

/* =========================================================
 * Lead Source Summary Schema
 * ========================================================= */

export const leadSourceSummarySchema = z.object({
  id: z.string().uuid(),
  leadId: z.string().uuid(),
  sourceName: z.string().min(1).max(100),
  sourceExternalId: z.string().nullable().optional(),
  sourceUrl: z.string().nullable().optional(),
  fetchedAt: z.union([z.date(), z.string()])
});

export type LeadSourceSummary = z.infer<typeof leadSourceSummarySchema>;

/* =========================================================
 * Lead Summary & Detail Schemas (M1 Business Identity)
 * ========================================================= */

export const leadSummarySchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(255),
  normalizedName: z.string().min(1).max(255),
  category: z.string().min(1).max(100),
  locality: z.string().nullable().optional(),
  city: z.string().min(1).max(100),
  region: z.string().nullable().optional(),
  country: z.string().min(1).max(50),
  primaryPhone: z.string().nullable().optional(),
  primaryEmail: z.string().nullable().optional(),
  website: z.string().nullable().optional(),
  websiteStatus: z.nativeEnum(WebsiteStatus),
  onlinePresenceType: z.nativeEnum(OnlinePresenceType),
  rating: z.number().nullable().optional(),
  reviewCount: z.number().int().nullable().optional(),
  primarySource: z.string().min(1).max(100),
  crmStage: z.nativeEnum(CrmStage).optional(),
  assignedUserId: z.string().uuid().nullable().optional(),
  createdAt: z.union([z.date(), z.string()]),
  updatedAt: z.union([z.date(), z.string()])
});

export type LeadSummary = z.infer<typeof leadSummarySchema>;

export const leadDetailSchema = leadSummarySchema.extend({
  description: z.string().nullable().optional(),
  address: z.string().nullable().optional(),
  latitude: z.number().nullable().optional(),
  longitude: z.number().nullable().optional(),
  normalizedWebsite: z.string().nullable().optional(),
  contacts: z.array(leadContactSchema).default([]),
  sources: z.array(leadSourceSummarySchema).default([]),
  crmStage: z.nativeEnum(CrmStage).optional(),
  assignedUserId: z.string().uuid().nullable().optional(),
  assignedAt: z.union([z.date(), z.string()]).nullable().optional(),
  assignedUser: assigneeSummarySchema.nullable().optional()
});

export type LeadDetail = z.infer<typeof leadDetailSchema>;

/* =========================================================
 * Query & Mutation Schemas
 * ========================================================= */

export const leadListQuerySchema = cursorPaginationSchema.extend({
  search: z.string().trim().optional(),
  city: z.string().trim().optional(),
  category: z.string().trim().optional(),
  crmStage: z.nativeEnum(CrmStage).optional(),
  websiteStatus: z.nativeEnum(WebsiteStatus).optional(),
  onlinePresence: z.nativeEnum(OnlinePresenceType).optional(),
  hasPhone: booleanQueryParamSchema,
  hasEmail: booleanQueryParamSchema,
  hasWhatsApp: booleanQueryParamSchema
});

export type LeadListQuery = z.infer<typeof leadListQuerySchema>;


const isoCountrySchema = z
  .string()
  .trim()
  .transform((v) => v.toUpperCase())
  .pipe(z.string().regex(/^[A-Z]{2}$/, 'Country must be a 2-letter ISO code (e.g. DE, FR, GB)'));

/**
 * LeadUpdateRequest
 * Strict schema rejecting organizationId, primarySource, CRM fields, and credentials.
 */
export const leadUpdateRequestSchema = z
  .object({
    name: z.string().trim().min(1, 'Name cannot be empty').max(255).optional(),
    category: z.string().trim().min(1, 'Category cannot be empty').max(100).optional(),
    description: z.string().trim().max(1000).nullable().optional(),
    address: z.string().trim().max(500).nullable().optional(),
    locality: z.string().trim().max(100).nullable().optional(),
    city: z.string().trim().min(1, 'City cannot be empty').max(100).optional(),
    country: isoCountrySchema.optional(),
    website: z.string().trim().max(255).nullable().optional()
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided for update'
  });

export type LeadUpdateRequest = z.infer<typeof leadUpdateRequestSchema>;

/**
 * ManualContactRequest
 * Request contract for adding a manual contact to an existing lead.
 * Security: Client CANNOT set ContactStatus.VERIFIED or modify internal status flags.
 */
export const manualContactRequestSchema = z
  .object({
    type: z.nativeEnum(ContactType),
    rawValue: z.string().trim().min(1, 'Contact value is required').max(255),
    isPrimary: z.boolean().optional().default(false),
    whatsappStatus: z.nativeEnum(WhatsAppStatus).optional().default(WhatsAppStatus.UNKNOWN),
    sourceName: z.string().trim().max(100).optional().default('MANUAL'),
    sourceUrl: z.string().trim().max(500).optional()
  })
  .strict();

export type ManualContactRequest = z.infer<typeof manualContactRequestSchema>;

/* =========================================================
 * Duplicate Result Contract
 * ========================================================= */

export const duplicateResultSchema = z.object({
  matchLevel: z.nativeEnum(DuplicateMatchLevel),
  action: z.nativeEnum(DuplicateAction),
  reason: z.string().optional(),
  existingLeadId: z.string().uuid().optional(),
  lead: leadDetailSchema.optional()
});

export type DuplicateResult = z.infer<typeof duplicateResultSchema>;

/* =========================================================
 * Own contact lists: manual create & CSV import
 * ========================================================= */

/** Lawful basis recorded for contacting a lead (mirrors Prisma enum LawfulBasis). */
export const LAWFUL_BASIS_VALUES = ['UNKNOWN', 'CONSENT', 'LEGITIMATE_INTEREST', 'EXISTING_CUSTOMER'] as const;
export const lawfulBasisSchema = z.enum(LAWFUL_BASIS_VALUES);
export type LawfulBasis = z.infer<typeof lawfulBasisSchema>;

/** POST /api/v1/leads — add one business the owner already knows. */
export const leadCreateRequestSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(200),
    category: z.string().trim().max(120).optional(),
    email: z.string().trim().max(320).optional(),
    phone: z.string().trim().max(40).optional(),
    website: z.string().trim().max(500).optional(),
    city: z.string().trim().max(120).optional(),
    address: z.string().trim().max(300).optional(),
    country: isoCountrySchema,
    sourceNote: z.string().trim().min(1, 'Say where this contact came from').max(300),
    lawfulBasis: lawfulBasisSchema.default('UNKNOWN'),
    consentNote: z.string().trim().max(500).optional()
  })
  .strict();
export type LeadCreateRequest = z.infer<typeof leadCreateRequestSchema>;

export const LEAD_IMPORT_MAX_CSV_CHARS = 1024 * 1024;

/** POST /api/v1/leads/import — import the owner's own CSV list. */
export const leadImportRequestSchema = z
  .object({
    csv: z.string().min(1, 'CSV is empty').max(LEAD_IMPORT_MAX_CSV_CHARS, 'CSV is larger than 1 MB'),
    defaultCountry: isoCountrySchema.optional(),
    defaultCategory: z.string().trim().max(120).optional(),
    sourceNote: z.string().trim().min(1, 'Say where this list came from').max(300),
    lawfulBasis: lawfulBasisSchema.default('UNKNOWN'),
    consentNote: z.string().trim().max(500).optional(),
    /** Look up MX records and skip emails whose domain cannot receive mail. */
    checkMx: z.boolean().default(false),
    /** Simple email list: no name column needed, country names ("Germany") are understood. */
    simpleList: z.boolean().optional(),
    /** Also keep the rows in this saved list; `firstRow` is the row number of the first data row of this part. */
    savedList: z.object({ id: z.string().uuid(), firstRow: z.number().int().min(1).max(100_000) }).strict().optional(),
    /** Validate and report only; create nothing. */
    dryRun: z.boolean().default(false)
  })
  .strict();
export type LeadImportRequest = z.infer<typeof leadImportRequestSchema>;

export interface LeadImportRowIssue {
  /** 1-based data row number (header is row 0). */
  row: number;
  reason: string;
  existingLeadId?: string;
}

export interface LeadImportReport {
  dryRun: boolean;
  totalRows: number;
  created: number;
  createdLeadIds: string[];
  /** Contacts of this list that were in the CRM before (all of them; `duplicates` is capped). */
  existingLeadIds: string[];
  /** Countries of the new and the existing contacts together. */
  countries: { country: string; contacts: number }[];
  /** Rows listed under their email address or domain because they have no business name. */
  withoutName: number;
  duplicates: LeadImportRowIssue[];
  rejected: LeadImportRowIssue[];
  /** Columns recognised in the header, e.g. { name: 0, email: 1 }. */
  columns: Record<string, number>;
}

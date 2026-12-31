/** Saved Excel/CSV lists: look inside, see who bounced, send to them again. */
import { z } from 'zod';
import { lawfulBasisSchema, type LawfulBasis } from './lead.js';

export const CONTACT_LIST_LIMITS = { NAME_MAX: 120, COLUMNS_MAX: 60, CELL_MAX: 1000 } as const;

const clean = (max: number) =>
  z
    .string()
    .transform((v) => v.replace(/[\u0000-\u001F\u007F]+/g, ' ').trim().slice(0, max));
const name = clean(CONTACT_LIST_LIMITS.NAME_MAX).pipe(z.string().min(1, 'Give the list a name'));

export const createContactListSchema = z
  .object({
    name,
    fileName: clean(200).nullish().transform((v) => v || null),
    columns: z.array(clean(200)).min(1).max(CONTACT_LIST_LIMITS.COLUMNS_MAX, 'The file has too many columns'),
    lawfulBasis: lawfulBasisSchema.refine((v) => v !== 'UNKNOWN', 'Say where this list came from')
  })
  .strict();
export type CreateContactListInput = z.infer<typeof createContactListSchema>;

export const renameContactListSchema = z.object({ name }).strict();

/** ACTIVE can get email; BOUNCED no longer exists; STOPPED asked for no email; SKIPPED was never usable. */
export const CONTACT_LIST_STATES = ['ACTIVE', 'BOUNCED', 'STOPPED', 'SKIPPED'] as const;
export type ContactListState = (typeof CONTACT_LIST_STATES)[number];

export const listContactListEntriesQuerySchema = z
  .object({
    state: z.enum([...CONTACT_LIST_STATES, 'ALL']).default('ALL'),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(200).default(50)
  })
  .strict();
export type ListContactListEntriesQuery = z.infer<typeof listContactListEntriesQuerySchema>;

export interface ContactListSummaryDto {
  id: string;
  name: string;
  fileName: string | null;
  createdAt: string | Date;
  createdByName: string | null;
  rows: number;
  bounced: number;
}

export interface ContactListEntryDto {
  rowNumber: number;
  cells: string[];
  email: string | null;
  state: ContactListState;
  reason: string | null;
  /** What the mail server said about a bounced address. */
  detail: string | null;
  /** The newest campaign email to this contact, from any campaign. */
  lastEmail: { status: string; sentAt: string | Date; repliedAt: string | Date | null } | null;
}

export interface ContactListDetailDto {
  id: string;
  name: string;
  fileName: string | null;
  columns: string[];
  createdAt: string | Date;
  counts: Record<ContactListState, number>;
  entries: ContactListEntryDto[];
  total: number;
  page: number;
  totalPages: number;
}

/** Everyone in a saved list who may get email today. */
export interface ContactListSendableDto {
  id: string;
  name: string;
  lawfulBasis: LawfulBasis;
  rows: number;
  leadIds: string[];
  countries: { country: string; contacts: number }[];
  withoutName: number;
  counts: Record<ContactListState, number>;
}

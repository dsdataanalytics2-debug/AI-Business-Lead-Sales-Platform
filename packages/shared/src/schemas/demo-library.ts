import { z } from 'zod';

/* =========================================================
 * Demo Library: ready-made demo links per product
 * (StoreMate CRM and the company's own products).
 * Links are only shown and copied into drafts that still
 * need human approval: nothing is sent automatically.
 * ========================================================= */

export const DemoLibraryStatus = {
  ACTIVE: 'ACTIVE',
  ARCHIVED: 'ARCHIVED'
} as const;
export type DemoLibraryStatus = (typeof DemoLibraryStatus)[keyof typeof DemoLibraryStatus];

/** Languages offered in the picker (ISO 639-1). Others are accepted if they are two letters. */
export const DEMO_LIBRARY_LANGUAGES = ['en', 'de', 'fr', 'bn', 'es', 'it', 'nl'] as const;

export const DEMO_LIBRARY_LIMITS = {
  TITLE_MAX: 120,
  DESCRIPTION_MAX: 2000,
  URL_MAX: 2000,
  TAG_MAX: 40,
  TAGS_MAX: 20,
  SORT_ORDER_MAX: 10000
} as const;

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

const httpsUrl = z
  .string()
  .trim()
  .max(DEMO_LIBRARY_LIMITS.URL_MAX, 'Link is too long')
  .url('Enter a full link, for example https://demo.example.com')
  .refine((value) => /^https:\/\//i.test(value), 'Use an https:// link');

const optionalHttpsUrl = z
  .union([httpsUrl, z.literal(''), z.null()])
  .optional()
  .transform((value) => (value ? value : null));

const cleanText = (max: number) =>
  z
    .string()
    .transform((value) => value.replace(CONTROL_CHARS, '').trim())
    .pipe(z.string().max(max));

const industryTags = z
  .array(z.string().transform((value) => value.replace(CONTROL_CHARS, '').trim().toLowerCase()))
  .max(DEMO_LIBRARY_LIMITS.TAGS_MAX, `At most ${DEMO_LIBRARY_LIMITS.TAGS_MAX} tags`)
  .transform((tags) => Array.from(new Set(tags.filter((tag) => tag.length > 0))))
  .pipe(z.array(z.string().max(DEMO_LIBRARY_LIMITS.TAG_MAX, `A tag can be at most ${DEMO_LIBRARY_LIMITS.TAG_MAX} characters`)));

const language = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z]{2}$/, 'Use a two-letter language code such as en, de or fr');

export const createDemoLibraryItemSchema = z
  .object({
    title: cleanText(DEMO_LIBRARY_LIMITS.TITLE_MAX).pipe(z.string().min(1, 'Title is required')),
    description: cleanText(DEMO_LIBRARY_LIMITS.DESCRIPTION_MAX)
      .nullable()
      .optional()
      .transform((value) => (value ? value : null)),
    demoUrl: httpsUrl,
    mediaUrl: optionalHttpsUrl,
    productId: z.string().uuid('Invalid product').nullable().optional().transform((value) => value ?? null),
    industries: industryTags.default([]),
    language: language.default('en'),
    sortOrder: z.coerce.number().int().min(0).max(DEMO_LIBRARY_LIMITS.SORT_ORDER_MAX).default(0)
  })
  .strict();
export type CreateDemoLibraryItemInput = z.infer<typeof createDemoLibraryItemSchema>;

export const updateDemoLibraryItemSchema = z
  .object({
    title: cleanText(DEMO_LIBRARY_LIMITS.TITLE_MAX).pipe(z.string().min(1, 'Title is required')).optional(),
    description: cleanText(DEMO_LIBRARY_LIMITS.DESCRIPTION_MAX)
      .nullable()
      .optional()
      .transform((value) => (value === undefined ? undefined : value ? value : null)),
    demoUrl: httpsUrl.optional(),
    mediaUrl: z
      .union([httpsUrl, z.literal(''), z.null()])
      .optional()
      .transform((value) => (value === undefined ? undefined : value ? value : null)),
    productId: z.string().uuid('Invalid product').nullable().optional(),
    industries: industryTags.optional(),
    language: language.optional(),
    sortOrder: z.coerce.number().int().min(0).max(DEMO_LIBRARY_LIMITS.SORT_ORDER_MAX).optional(),
    status: z.enum([DemoLibraryStatus.ACTIVE, DemoLibraryStatus.ARCHIVED]).optional()
  })
  .strict()
  .refine((value) => Object.values(value).some((v) => v !== undefined), 'Nothing to update');
export type UpdateDemoLibraryItemInput = z.infer<typeof updateDemoLibraryItemSchema>;

export const listDemoLibraryQuerySchema = z
  .object({
    productId: z.string().uuid().optional(),
    industry: z.string().trim().toLowerCase().max(DEMO_LIBRARY_LIMITS.TAG_MAX).optional(),
    language: language.optional(),
    status: z.enum([DemoLibraryStatus.ACTIVE, DemoLibraryStatus.ARCHIVED, 'ALL']).default(DemoLibraryStatus.ACTIVE),
    q: z.string().trim().max(100).optional()
  })
  .strict();
export type ListDemoLibraryQuery = z.infer<typeof listDemoLibraryQuerySchema>;

export interface DemoLibraryItemDto {
  id: string;
  organizationId: string;
  productId: string | null;
  productName: string | null;
  title: string;
  description: string | null;
  demoUrl: string;
  mediaUrl: string | null;
  industries: string[];
  language: string;
  status: DemoLibraryStatus;
  sortOrder: number;
  createdAt: string | Date;
  updatedAt: string | Date;
}

export interface DemoLibraryMatchDto extends DemoLibraryItemDto {
  /** Why this demo fits the lead, e.g. "Industry: restaurant", "Language: de". */
  matchReasons: string[];
}

export interface DemoLibraryMatchResponse {
  leadId: string;
  preferredLanguage: string;
  matches: DemoLibraryMatchDto[];
}

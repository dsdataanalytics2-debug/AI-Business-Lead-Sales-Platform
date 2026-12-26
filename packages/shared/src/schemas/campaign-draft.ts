import { z } from 'zod';

/* =========================================================
 * AI draft of a campaign email. The result is only text for a
 * person to edit; the campaign is still approved as a whole
 * before anything is sent (rule 2.1.7).
 * ========================================================= */

/** Languages a draft can be written in: code → English name (used in the prompt). */
export const DRAFT_LANGUAGES = {
  en: 'English',
  bn: 'Bangla',
  de: 'German',
  fr: 'French',
  es: 'Spanish',
  it: 'Italian',
  nl: 'Dutch',
  pt: 'Portuguese',
  sv: 'Swedish',
  da: 'Danish',
  no: 'Norwegian',
  fi: 'Finnish',
  pl: 'Polish',
  cs: 'Czech',
  el: 'Greek',
  ro: 'Romanian',
  hu: 'Hungarian'
} as const;
export type DraftLanguage = keyof typeof DRAFT_LANGUAGES;

/** Countries with one clear business language; everything else gets English. */
const COUNTRY_LANGUAGE: Record<string, DraftLanguage> = {
  DE: 'de', AT: 'de', FR: 'fr', ES: 'es', MX: 'es', AR: 'es', CO: 'es', CL: 'es', PE: 'es', IT: 'it', NL: 'nl',
  PT: 'pt', BR: 'pt', SE: 'sv', DK: 'da', NO: 'no', FI: 'fi', PL: 'pl', CZ: 'cs', GR: 'el', RO: 'ro', HU: 'hu'
};

/** One email text goes to everyone, so countries with different languages get English. */
export function suggestDraftLanguage(countries: readonly string[]): DraftLanguage {
  const languages = new Set(countries.map((c) => COUNTRY_LANGUAGE[c.toUpperCase()] ?? 'en'));
  return languages.size === 1 ? [...languages][0]! : 'en';
}

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => v || null);

export const campaignEmailDraftSchema = z
  .object({
    productId: z.string().uuid('Invalid product').nullable().optional().transform((v) => v ?? null),
    /** A demo from the Demo Library, used instead of a product. */
    demoLibraryItemId: z.string().uuid('Invalid demo').nullable().optional().transform((v) => v ?? null),
    /** For something that is in neither list. */
    productName: optionalText(200),
    /** What the person wants the email to say, in any language. */
    details: optionalText(2000),
    /** The only link the email may contain. */
    link: optionalText(500).refine((v) => v === null || (/^https?:\/\/[^\s<>"']+$/i.test(v) && URL.canParse(v)), 'The link must start with http:// or https://'),
    countries: z
      .array(z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, 'Use two-letter country codes'))
      .min(1, 'Choose at least one country')
      .max(60)
      .transform((list) => [...new Set(list)]),
    language: z.enum(Object.keys(DRAFT_LANGUAGES) as [DraftLanguage, ...DraftLanguage[]]),
    /** False when some contacts have no name: the draft then greets nobody by name. */
    useContactName: z.boolean().default(false)
  })
  .strict()
  .refine((v) => v.productId || v.demoLibraryItemId || v.productName, { path: ['productName'], message: 'Choose a demo or product, or write its name' });
export type CampaignEmailDraftInput = z.infer<typeof campaignEmailDraftSchema>;

export type CampaignDraftWarning = { code: 'UNKNOWN_AMOUNT' | 'UNKNOWN_LINK'; value: string };

export interface CampaignEmailDraftDto {
  subject: string;
  body: string;
  reminder: string;
  /** What the email says, in simple Bangla, for the person who approves it. */
  meaningBn: string;
  warnings: CampaignDraftWarning[];
}

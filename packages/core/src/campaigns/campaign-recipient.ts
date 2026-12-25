/**
 * M10 recipient checks: decide, before approval and again before each send,
 * whether one lead may receive a campaign email. Pure: the caller loads the
 * data (suppression hit, lawful basis, email) and this function decides.
 * Which countries are allowed is the owner's choice per campaign; no legal
 * country list lives in code.
 */
import { normalizeEmail } from '../normalization/email.js';
import {
  renderCampaignTemplate,
  toSubjectLine,
  type CampaignTemplateValues
} from './campaign-template.js';

export const CampaignBlockReason = {
  NO_EMAIL: 'NO_EMAIL',
  INVALID_EMAIL: 'INVALID_EMAIL',
  SUPPRESSED: 'SUPPRESSED',
  LAWFUL_BASIS_UNKNOWN: 'LAWFUL_BASIS_UNKNOWN',
  COUNTRY_NOT_ALLOWED: 'COUNTRY_NOT_ALLOWED',
  DUPLICATE_EMAIL: 'DUPLICATE_EMAIL',
  MISSING_FIELD: 'MISSING_FIELD'
} as const;
export type CampaignBlockReason = (typeof CampaignBlockReason)[keyof typeof CampaignBlockReason];

export type UnknownBasisPolicy = 'BLOCK' | 'TREAT_AS_LEGITIMATE_INTEREST';

export interface LeadEmailSource {
  primaryEmail: string | null | undefined;
  contacts: { type: string; normalizedValue: string; status?: string | null; isPrimary?: boolean | null }[];
}

/**
 * The address a campaign uses for a lead: the primary email, else a verified
 * email contact, else any other email contact that is not marked invalid.
 */
export function pickRecipientEmail(lead: LeadEmailSource): string | null {
  const candidates: string[] = [];
  if (lead.primaryEmail) candidates.push(lead.primaryEmail);
  const emailContacts = lead.contacts.filter((c) => c.type === 'EMAIL' && c.status !== 'INVALID_FORMAT');
  const rank = (c: (typeof emailContacts)[number]) => (c.status === 'VERIFIED' ? 0 : c.isPrimary ? 1 : 2);
  for (const c of [...emailContacts].sort((a, b) => rank(a) - rank(b))) candidates.push(c.normalizedValue);

  for (const candidate of candidates) {
    const normalized = normalizeEmail(candidate.trim().toLowerCase());
    if (normalized.isValid && normalized.normalizedValue) return normalized.normalizedValue;
  }
  return candidates.length > 0 ? candidates[0].trim().toLowerCase() : null;
}

export interface RecipientCheckInput {
  email: string | null;
  country: string | null | undefined;
  lawfulBasis: string | null | undefined;
  isSuppressed: boolean;
  /** True when an earlier recipient of the same campaign already uses this email. */
  isDuplicateEmail?: boolean;
  allowedCountries: readonly string[];
  unknownBasisPolicy: UnknownBasisPolicy;
  templateValues: CampaignTemplateValues;
  templates: readonly { subjectTemplate: string; bodyTemplate: string }[];
}

export interface RecipientCheckResult {
  status: 'READY' | 'BLOCKED';
  reason: CampaignBlockReason | null;
  detail: string | null;
}

const blocked = (reason: CampaignBlockReason, detail: string | null = null): RecipientCheckResult => ({
  status: 'BLOCKED',
  reason,
  detail
});

/** Order matters: the most important reason is reported (suppression before everything else). */
export function checkCampaignRecipient(input: RecipientCheckInput): RecipientCheckResult {
  if (input.isSuppressed) return blocked(CampaignBlockReason.SUPPRESSED);
  if (!input.email) return blocked(CampaignBlockReason.NO_EMAIL);
  const normalized = normalizeEmail(input.email);
  if (!normalized.isValid) return blocked(CampaignBlockReason.INVALID_EMAIL);
  if (input.isDuplicateEmail) return blocked(CampaignBlockReason.DUPLICATE_EMAIL);

  const country = (input.country ?? '').trim().toUpperCase();
  const allowed = new Set(input.allowedCountries.map((c) => c.trim().toUpperCase()));
  if (!country || !allowed.has(country)) return blocked(CampaignBlockReason.COUNTRY_NOT_ALLOWED, country || null);

  const basis = input.lawfulBasis ?? 'UNKNOWN';
  if (basis === 'UNKNOWN' && input.unknownBasisPolicy !== 'TREAT_AS_LEGITIMATE_INTEREST') {
    return blocked(CampaignBlockReason.LAWFUL_BASIS_UNKNOWN);
  }

  const missing = new Set<string>();
  for (const t of input.templates) {
    for (const m of renderCampaignTemplate(t.subjectTemplate, input.templateValues).missing) missing.add(m);
    for (const m of renderCampaignTemplate(t.bodyTemplate, input.templateValues).missing) missing.add(m);
  }
  if (missing.size > 0) return blocked(CampaignBlockReason.MISSING_FIELD, Array.from(missing).join(', '));

  return { status: 'READY', reason: null, detail: null };
}

export interface RenderedCampaignEmail {
  stepNumber: number;
  subject: string;
  body: string;
}

export function renderCampaignEmails(
  steps: readonly { stepNumber: number; subjectTemplate: string; bodyTemplate: string }[],
  values: CampaignTemplateValues
): RenderedCampaignEmail[] {
  return [...steps]
    .sort((a, b) => a.stepNumber - b.stepNumber)
    .map((step) => ({
      stepNumber: step.stepNumber,
      subject: toSubjectLine(renderCampaignTemplate(step.subjectTemplate, values).text),
      body: renderCampaignTemplate(step.bodyTemplate, values).text.trim()
    }));
}

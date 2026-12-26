/**
 * M10 campaign email templates: `{{variable}}` or `{{variable|default text}}`.
 * Pure and deterministic. The footer and unsubscribe link are added by the
 * sender, never by the template.
 */

export const CAMPAIGN_TEMPLATE_VARIABLES = [
  'business_name',
  'city',
  'country',
  'category',
  'demo_link',
  'demo_title',
  'pdf_link',
  'sender_name'
] as const;

export type CampaignTemplateVariable = (typeof CAMPAIGN_TEMPLATE_VARIABLES)[number];

export type CampaignTemplateValues = Partial<Record<CampaignTemplateVariable, string | null | undefined>>;

const PLACEHOLDER = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:\|([^{}]*))?\}\}/g;

export interface TemplatePlaceholder {
  name: string;
  defaultValue: string | null;
}

export function findTemplatePlaceholders(template: string): TemplatePlaceholder[] {
  const found: TemplatePlaceholder[] = [];
  for (const match of template.matchAll(PLACEHOLDER)) {
    const defaultValue = match[2] !== undefined ? match[2].trim() : null;
    found.push({ name: match[1].toLowerCase(), defaultValue: defaultValue === '' ? null : defaultValue });
  }
  return found;
}

/** Names used in the template that are not supported variables (each listed once). */
export function findUnknownTemplateVariables(template: string): string[] {
  const known = new Set<string>(CAMPAIGN_TEMPLATE_VARIABLES);
  return Array.from(new Set(findTemplatePlaceholders(template).map((p) => p.name).filter((n) => !known.has(n))));
}

/** Braces that do not form a valid placeholder, e.g. "{{city" or "{{ }}". */
export function hasBrokenPlaceholder(template: string): boolean {
  const withoutValid = template.replace(PLACEHOLDER, '');
  return /\{\{|\}\}/.test(withoutValid);
}

export interface RenderedTemplate {
  text: string;
  /** Variables with no value and no default, each listed once. */
  missing: string[];
}

export function renderCampaignTemplate(template: string, values: CampaignTemplateValues): RenderedTemplate {
  const missing = new Set<string>();
  const text = template.replace(PLACEHOLDER, (_whole, rawName: string, rawDefault: string | undefined) => {
    const name = rawName.toLowerCase() as CampaignTemplateVariable;
    const value = values[name];
    const cleaned = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    if (cleaned) return cleaned;
    const fallback = rawDefault?.trim();
    if (fallback) return fallback;
    missing.add(name);
    return '';
  });
  return { text, missing: Array.from(missing) };
}

/** Subjects are one line: line breaks would let a value inject headers. */
export function toSubjectLine(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
}

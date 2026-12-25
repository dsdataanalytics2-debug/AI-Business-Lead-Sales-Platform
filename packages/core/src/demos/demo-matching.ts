/**
 * Demo Library matching: pick the ready-made demos that fit a lead.
 *
 * Pure and deterministic. A demo fits when one of its industry tags
 * matches the lead's category, or when it has no tags (a general demo),
 * and it is in the lead's likely language or in English (the fallback).
 */

export interface DemoCandidate {
  id: string;
  industries: string[];
  language: string;
  sortOrder: number;
  title: string;
}

export interface DemoMatchLead {
  category: string | null | undefined;
  country: string | null | undefined;
}

export interface RankedDemo<T extends DemoCandidate> {
  demo: T;
  score: number;
  matchReasons: string[];
}

/** Countries with one clear business language. Everything else falls back to English. */
const COUNTRY_LANGUAGE: Record<string, string> = {
  DE: 'de',
  AT: 'de',
  LI: 'de',
  FR: 'fr',
  MC: 'fr',
  NL: 'nl',
  ES: 'es',
  IT: 'it',
  BD: 'bn'
};

export const DEMO_MATCH_DEFAULT_LIMIT = 5;

export function preferredLanguageForCountry(country: string | null | undefined): string {
  if (!country) return 'en';
  return COUNTRY_LANGUAGE[country.trim().toUpperCase()] ?? 'en';
}

function words(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * True when the tag names the category: every word of the tag appears in the
 * category ("beauty salon" fits "Beauty Salon & Spa"), or the category is a
 * single word found in the tag ("cafe" fits the tag "restaurant cafe").
 * Words match on a shared stem of at least 4 letters, so "restaurants" fits "restaurant".
 */
export function tagMatchesCategory(tag: string, category: string): boolean {
  const tagWords = words(tag);
  const categoryWords = words(category);
  if (tagWords.length === 0 || categoryWords.length === 0) return false;

  const same = (a: string, b: string) => {
    if (a === b) return true;
    const shorter = a.length <= b.length ? a : b;
    const longer = a.length <= b.length ? b : a;
    return shorter.length >= 4 && longer.startsWith(shorter);
  };
  const inCategory = (w: string) => categoryWords.some((c) => same(w, c));
  if (tagWords.every(inCategory)) return true;
  return categoryWords.length === 1 && tagWords.some((w) => same(w, categoryWords[0]));
}

export function rankDemosForLead<T extends DemoCandidate>(
  demos: readonly T[],
  lead: DemoMatchLead,
  limit: number = DEMO_MATCH_DEFAULT_LIMIT
): RankedDemo<T>[] {
  const preferredLanguage = preferredLanguageForCountry(lead.country);
  const category = lead.category?.trim() ?? '';

  const ranked: RankedDemo<T>[] = [];
  for (const demo of demos) {
    const matchReasons: string[] = [];
    let score = 0;

    const matchedTag = category ? demo.industries.find((tag) => tagMatchesCategory(tag, category)) : undefined;
    if (matchedTag) {
      score += 3;
      matchReasons.push(`Industry: ${matchedTag}`);
    } else if (demo.industries.length === 0) {
      score += 1;
      matchReasons.push('General demo');
    } else {
      continue; // Tagged for other industries.
    }

    const demoLanguage = demo.language.toLowerCase();
    if (demoLanguage === preferredLanguage) {
      score += 2;
      matchReasons.push(`Language: ${demoLanguage}`);
    } else if (demoLanguage === 'en') {
      score += 0.5;
      matchReasons.push('Language: en (fallback)');
    } else {
      continue; // In a language the lead is unlikely to read.
    }

    ranked.push({ demo, score, matchReasons });
  }

  ranked.sort(
    (a, b) =>
      b.score - a.score ||
      a.demo.sortOrder - b.demo.sortOrder ||
      a.demo.title.localeCompare(b.demo.title) ||
      a.demo.id.localeCompare(b.demo.id)
  );
  return ranked.slice(0, Math.max(0, limit));
}

/**
 * SSRF-Safe Company Website Contact Extractor
 *
 * Safely inspects public business websites to extract legitimate public contact details:
 * - Public business phones
 * - Official business emails
 * - Explicit WhatsApp (wa.me / whatsapp.com links ONLY)
 * - Public Facebook & Instagram business page links
 * - Official contact page URLs
 * - Business physical addresses
 *
 * SAFETY INVARIANTS:
 * - SSRF Protection: Target URLs MUST pass strict pre-flight SSRF guard.
 *   Private IPs, loopback, cloud metadata endpoints (169.254.169.254), and internal hosts are blocked.
 * - PHONE != WHATSAPP: General phones are NEVER marked as WhatsApp.
 *   WhatsApp requires explicit wa.me / whatsapp.com links or labeled WhatsApp action.
 * - Provenance: Every extracted contact retains source URL, observed timestamp, and confidence rating.
 * - Resource Caps: 256 KB per page, homepage plus at most 2 same-site contact /
 *   imprint pages, max 3 redirects and a wall-clock timeout per page.
 * - Zero Scraping of Private Profiles, zero CAPTCHA bypass, zero login bypass.
 */

import {
  type EnrichedContact,
  type SourceEvidence
} from '@leadmate/shared';
import {
  validateTargetUrl,
  resolveAndValidateHost,
  type DnsLookupFn
} from './ssrf-guard.js';
import {
  WebsiteAnalyzer,
  websiteAnalyzer,
  type RequestTransportFn
} from './website-analyzer.js';
import { normalizePhone } from '../normalization/phone.js';
import { normalizeEmail } from '../normalization/email.js';

export interface WebsiteContactExtractionOptions {
  dnsLookup?: DnsLookupFn;
  httpRequest?: RequestTransportFn;
  httpsRequest?: RequestTransportFn;
  customFetcher?: (url: string) => Promise<{ html: string; status: number } | null>;
  now?: () => Date;
  /** Same-site contact / imprint pages to read after the homepage (default 2, max 3). */
  maxContactPages?: number;
}

export interface WebsiteContactExtractionResult {
  url: string | null;
  isSsrfBlocked: boolean;
  ssrfReason?: string | null;
  contacts: EnrichedContact[];
  evidences: SourceEvidence[];
  hasExplicitWhatsApp: boolean;
  error?: string | null;
}

// Regex patterns for contact extraction
const EMAIL_REGEX = /[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+/g;
const WA_LINK_REGEX = /https?:\/\/(?:wa\.me\/(?:\+?(\d+))|api\.whatsapp\.com\/send\/?\?(?:[^"'\s]*&)?phone=(\d+)|web\.whatsapp\.com\/send\/?\?(?:[^"'\s]*&)?phone=(\d+))/gi;
const TEL_LINK_REGEX = /href\s*=\s*["']tel:([^"']+)["']/gi;
const MAILTO_LINK_REGEX = /href\s*=\s*["']mailto:([^"'\?]+)[^"']*["']/gi;
const BD_PHONE_REGEX = /(?:\+?880\s?1[3-9]\d{2}[-\s]?\d{6}|01[3-9]\d{2}[-\s]?\d{6})\b/g;
const FB_LINK_REGEX = /href\s*=\s*["'](https?:\/\/(?:www\.)?(?:facebook\.com|fb\.com)\/[a-zA-Z0-9_.\-]+(?:\/)?)(?:\?[^"']*)?["']/gi;
const IG_LINK_REGEX = /href\s*=\s*["'](https?:\/\/(?:www\.)?instagram\.com\/[a-zA-Z0-9_.\-]+(?:\/)?)(?:\?[^"']*)?["']/gi;
const CONTACT_PAGE_REGEX = /href\s*=\s*["']([^"']*(?:contact|about|reach-us|get-in-touch)[^"']*)["']/gi;

// Asset filter for emails
const ASSET_EXTENSIONS = /\.(png|jpg|jpeg|gif|svg|webp|css|js|woff|woff2|ttf|eot|ico|pdf|zip)$/i;

/** Domains that appear in site code or templates, never a real business inbox. */
const PLACEHOLDER_EMAIL_DOMAINS = new Set([
  'example.com',
  'example.org',
  'example.net',
  'domain.com',
  'email.com',
  'yourdomain.com',
  'yoursite.com',
  'mysite.com',
  'sentry.io',
  'sentry-next.wixpress.com',
  'wixpress.com',
  'sentry.wixpress.com'
]);

function isPlaceholderEmail(email: string): boolean {
  const domain = email.split('@')[1] ?? '';
  const isPlaceholderDomain = [...PLACEHOLDER_EMAIL_DOMAINS].some((d) => domain === d || domain.endsWith(`.${d}`));
  return isPlaceholderDomain || /^(?:name|user|your|yourname|you)@/.test(email);
}

/** Strips punctuation the body regex tends to swallow (`info@x.com.`). */
function trimEmailCandidate(raw: string): string {
  return raw.trim().replace(/^[.\-]+|[.\-]+$/g, '').toLowerCase();
}

/** Decodes a Cloudflare email-protection hex string (first byte is the XOR key). */
export function decodeCloudflareEmail(hex: string): string | null {
  if (!/^[0-9a-f]{4,}$/i.test(hex) || hex.length % 2 !== 0) return null;
  const key = parseInt(hex.slice(0, 2), 16);
  let out = '';
  for (let i = 2; i < hex.length; i += 2) {
    out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
  }
  return out.includes('@') ? out : null;
}

/**
 * Reverses common, publicly visible email obfuscation so the regexes can see
 * the address: HTML entities for @ and ., Cloudflare data-cfemail, and
 * `name [at] domain [dot] com` style text. It never guesses addresses.
 */
export function deobfuscateEmailText(html: string): string {
  let text = html.replace(/data-cfemail\s*=\s*["']([0-9a-fA-F]+)["']/g, (match, hex: string) => {
    const decoded = decodeCloudflareEmail(hex);
    return decoded ? `${match} ${decoded} ` : match;
  });
  text = text
    .replace(/&#0*64;|&#x0*40;|&commat;/gi, '@')
    .replace(/&#0*46;|&#x0*2e;|&period;/gi, '.');
  text = text
    .replace(/\s*[\[\(\{]\s*(?:at|AT|@)\s*[\]\)\}]\s*/g, '@')
    .replace(/\s*[\[\(\{]\s*(?:dot|DOT|\.)\s*[\]\)\}]\s*/g, '.');
  return text;
}

/** Path words that mark contact / imprint pages, most useful first. */
const CONTACT_PAGE_KEYWORDS: readonly string[] = [
  'impressum',
  'imprint',
  'mentions-legales',
  'legal-notice',
  'kontakt',
  'contact',
  'contacto',
  'contatti',
  'contato',
  'reach-us',
  'get-in-touch',
  'ueber-uns',
  'uber-uns',
  'about',
  'chi-siamo',
  'qui-sommes-nous'
];

function sameSite(a: URL, b: URL): boolean {
  const strip = (h: string) => h.toLowerCase().replace(/^www\./, '');
  return strip(a.hostname) === strip(b.hostname);
}

/**
 * Finds same-site contact / imprint page links in a page, ranked by
 * CONTACT_PAGE_KEYWORDS order. Off-site links are ignored.
 */
export function findContactPageLinks(html: string, baseUrl: string, max = 2): string[] {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return [];
  }

  const ranked: Array<{ url: string; rank: number }> = [];
  // Dedupe ignoring a leading www. so https://www.x/kontakt and https://x/kontakt count once.
  const pageKey = (u: URL) => `${u.hostname.toLowerCase().replace(/^www\./, '')}${u.pathname.replace(/\/+$/, '')}${u.search}`;
  const seen = new Set<string>([pageKey(base)]);
  const hrefRegex = /href\s*=\s*["']([^"']+)["']/gi;
  let match: RegExpExecArray | null;
  while ((match = hrefRegex.exec(html)) !== null) {
    let target: URL;
    try {
      target = new URL(match[1].trim(), base);
    } catch {
      continue;
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') continue;
    if (!sameSite(base, target)) continue;
    let path = target.pathname.toLowerCase();
    try {
      path = decodeURIComponent(path);
    } catch {
      // keep the encoded path
    }
    const rank = CONTACT_PAGE_KEYWORDS.findIndex((k) => path.includes(k));
    if (rank < 0) continue;
    target.hash = '';
    if (seen.has(pageKey(target))) continue;
    seen.add(pageKey(target));
    ranked.push({ url: target.href, rank });
  }

  return ranked
    .sort((x, y) => x.rank - y.rank)
    .slice(0, Math.max(0, max))
    .map((r) => r.url);
}

/**
 * Extracts public contact information from raw HTML content.
 */
export function extractContactsFromHtml(
  html: string,
  sourceUrl: string,
  now: Date = new Date()
): { contacts: EnrichedContact[]; evidences: SourceEvidence[]; hasExplicitWhatsApp: boolean } {
  const contacts: EnrichedContact[] = [];
  const evidences: SourceEvidence[] = [];
  const seenValues = new Set<string>();

  const observedAt = now.toISOString();

  // Shared /g regexes keep lastIndex between calls (a `break` leaves it mid-string).
  for (const re of [WA_LINK_REGEX, TEL_LINK_REGEX, MAILTO_LINK_REGEX, FB_LINK_REGEX, IG_LINK_REGEX, CONTACT_PAGE_REGEX]) {
    re.lastIndex = 0;
  }
  html = deobfuscateEmailText(html);

  // 1. Explicit WhatsApp Links (wa.me / whatsapp.com)
  let hasExplicitWhatsApp = false;
  let waMatch: RegExpExecArray | null;
  while ((waMatch = WA_LINK_REGEX.exec(html)) !== null) {
    const rawWaNumber = waMatch[1] || waMatch[2] || waMatch[3];
    const waUrl = waMatch[0];
    const normalized = normalizePhone(rawWaNumber || '');
    const value = normalized.isValid && normalized.normalizedValue ? normalized.normalizedValue : (rawWaNumber || waUrl);

    if (!seenValues.has(`whatsapp:${value}`)) {
      seenValues.add(`whatsapp:${value}`);
      hasExplicitWhatsApp = true;
      contacts.push({
        value,
        type: 'WHATSAPP',
        source: 'COMPANY_WEBSITE',
        sourceUrl,
        verifiedAt: observedAt,
        confidence: 'VERY_HIGH'
      });
      evidences.push({
        sourceType: 'COMPANY_WEBSITE',
        sourceName: 'Official Website WhatsApp Link',
        sourceUrl: waUrl,
        observedAt,
        evidenceType: 'EXPLICIT_WA_ME_LINK',
        snippet: `Verified wa.me / WhatsApp action link detected on ${sourceUrl}`,
        confidence: 'VERY_HIGH'
      });
    }
  }

  // 2. Explicit mailto: links
  let mailtoMatch: RegExpExecArray | null;
  while ((mailtoMatch = MAILTO_LINK_REGEX.exec(html)) !== null) {
    let mailtoValue = mailtoMatch[1];
    try {
      mailtoValue = decodeURIComponent(mailtoValue);
    } catch {
      // keep the raw value when it is not valid percent-encoding
    }
    const email = trimEmailCandidate(mailtoValue);
    if (isPlaceholderEmail(email)) continue;
    const norm = normalizeEmail(email);
    if (norm.isValid && norm.normalizedValue && !seenValues.has(`email:${norm.normalizedValue}`)) {
      seenValues.add(`email:${norm.normalizedValue}`);
      contacts.push({
        value: norm.normalizedValue,
        type: 'EMAIL',
        source: 'COMPANY_WEBSITE',
        sourceUrl,
        verifiedAt: observedAt,
        confidence: 'HIGH'
      });
    }
  }

  // 3. Explicit tel: links (STRICTLY marked as PHONE, NEVER WHATSAPP)
  let telMatch: RegExpExecArray | null;
  while ((telMatch = TEL_LINK_REGEX.exec(html)) !== null) {
    const rawTel = telMatch[1].trim();
    const norm = normalizePhone(rawTel);
    const phoneVal = norm.isValid && norm.normalizedValue ? norm.normalizedValue : rawTel;
    if (phoneVal && !seenValues.has(`phone:${phoneVal}`)) {
      seenValues.add(`phone:${phoneVal}`);
      contacts.push({
        value: phoneVal,
        type: 'PHONE',
        source: 'COMPANY_WEBSITE',
        sourceUrl,
        verifiedAt: observedAt,
        confidence: 'HIGH'
      });
    }
  }

  // 4. Body Email Regex (fallback if not in mailto)
  const bodyEmails = html.match(EMAIL_REGEX) || [];
  for (const rawEmail of bodyEmails) {
    const email = trimEmailCandidate(rawEmail);
    if (ASSET_EXTENSIONS.test(email) || isPlaceholderEmail(email)) continue;
    const norm = normalizeEmail(email);
    if (norm.isValid && norm.normalizedValue && !seenValues.has(`email:${norm.normalizedValue}`)) {
      seenValues.add(`email:${norm.normalizedValue}`);
      contacts.push({
        value: norm.normalizedValue,
        type: 'EMAIL',
        source: 'COMPANY_WEBSITE',
        sourceUrl,
        verifiedAt: observedAt,
        confidence: 'MEDIUM'
      });
    }
  }

  // 4b. Body Phone Regex (fallback if not in tel: link, STRICTLY marked as PHONE, NEVER WHATSAPP)
  const bodyPhones = html.match(BD_PHONE_REGEX) || [];
  for (const rawPhone of bodyPhones) {
    const norm = normalizePhone(rawPhone);
    const phoneVal = norm.isValid && norm.normalizedValue ? norm.normalizedValue : null;
    if (phoneVal && !seenValues.has(`phone:${phoneVal}`)) {
      seenValues.add(`phone:${phoneVal}`);
      contacts.push({
        value: phoneVal,
        type: 'PHONE',
        source: 'COMPANY_WEBSITE',
        sourceUrl,
        verifiedAt: observedAt,
        confidence: 'MEDIUM'
      });
    }
  }

  // 5. Public Facebook Business Page Links
  let fbMatch: RegExpExecArray | null;
  while ((fbMatch = FB_LINK_REGEX.exec(html)) !== null) {
    const fbUrl = fbMatch[1];
    // Exclude sharer or generic dialogs
    if (!fbUrl.includes('sharer') && !fbUrl.includes('share.php') && !seenValues.has(`fb:${fbUrl}`)) {
      seenValues.add(`fb:${fbUrl}`);
      contacts.push({
        value: fbUrl,
        type: 'FACEBOOK_PAGE',
        source: 'COMPANY_WEBSITE',
        sourceUrl,
        verifiedAt: observedAt,
        confidence: 'HIGH'
      });
      evidences.push({
        sourceType: 'COMPANY_WEBSITE',
        sourceName: 'Official Website Facebook Link',
        sourceUrl: fbUrl,
        observedAt,
        evidenceType: 'SOCIAL_PROFILE_LINK',
        snippet: `Public Facebook page linked from official website`,
        confidence: 'HIGH'
      });
    }
  }

  // 6. Public Instagram Page Links
  let igMatch: RegExpExecArray | null;
  while ((igMatch = IG_LINK_REGEX.exec(html)) !== null) {
    const igUrl = igMatch[1];
    if (!seenValues.has(`ig:${igUrl}`)) {
      seenValues.add(`ig:${igUrl}`);
      contacts.push({
        value: igUrl,
        type: 'INSTAGRAM_PAGE',
        source: 'COMPANY_WEBSITE',
        sourceUrl,
        verifiedAt: observedAt,
        confidence: 'HIGH'
      });
    }
  }

  // 7. Contact Page Link
  let contactPageMatch: RegExpExecArray | null;
  while ((contactPageMatch = CONTACT_PAGE_REGEX.exec(html)) !== null) {
    const href = contactPageMatch[1].trim();
    if (!seenValues.has(`contact_page:${href}`) && href.length > 3) {
      seenValues.add(`contact_page:${href}`);
      let fullUrl = href;
      try {
        fullUrl = new URL(href, sourceUrl).toString();
      } catch {
        // keep relative if parsing fails
      }
      contacts.push({
        value: fullUrl,
        type: 'CONTACT_PAGE',
        source: 'COMPANY_WEBSITE',
        sourceUrl,
        verifiedAt: observedAt,
        confidence: 'HIGH'
      });
      break; // Only capture primary contact page
    }
  }

  // Record overall website evidence if any contacts were found
  if (contacts.length > 0) {
    evidences.push({
      sourceType: 'COMPANY_WEBSITE',
      sourceName: 'Official Website Inspection',
      sourceUrl,
      observedAt,
      evidenceType: 'WEBSITE_CONTACT_EXTRACT',
      snippet: `Extracted ${contacts.length} verified public contact point(s) from official website`,
      confidence: hasExplicitWhatsApp ? 'VERY_HIGH' : 'HIGH'
    });
  }

  return { contacts, evidences, hasExplicitWhatsApp };
}

/**
 * Safely inspects a business website and extracts contact details with strict SSRF protection.
 */
export async function inspectWebsiteContacts(
  rawUrl: string,
  options: WebsiteContactExtractionOptions = {}
): Promise<WebsiteContactExtractionResult> {
  const now = options.now ? options.now() : new Date();

  // 1. Pre-flight SSRF Validation on URL
  const urlValidation = validateTargetUrl(rawUrl);
  if (!urlValidation.isValid || !urlValidation.url) {
    return {
      url: null,
      isSsrfBlocked: urlValidation.error === 'BLOCKED_SSRF',
      ssrfReason: urlValidation.reason || 'Invalid URL',
      contacts: [],
      evidences: [],
      hasExplicitWhatsApp: false,
      error: urlValidation.reason || 'Invalid URL'
    };
  }

  const targetUrlObj = urlValidation.url;

  // 2. Pre-flight Host DNS / IP Validation
  if (options.dnsLookup) {
    const hostValidation = await resolveAndValidateHost(targetUrlObj.hostname, options.dnsLookup);
    if (!hostValidation.success) {
      return {
        url: targetUrlObj.toString(),
        isSsrfBlocked: true,
        ssrfReason: hostValidation.reason,
        contacts: [],
        evidences: [],
        hasExplicitWhatsApp: false,
        error: hostValidation.reason || 'SSRF check failed: Host is not globally routable'
      };
    }
  }

  // 3. Fetch the homepage, then up to N same-site contact / imprint pages.
  const homeUrl = targetUrlObj.toString();
  const maxContactPages = Math.min(Math.max(options.maxContactPages ?? 2, 0), 3);
  const analyzer = options.customFetcher
    ? null
    : new WebsiteAnalyzer({
        dnsLookup: options.dnsLookup,
        httpRequest: options.httpRequest,
        httpsRequest: options.httpsRequest
      });

  const fetchPage = async (url: string): Promise<{ html: string; finalUrl: string; ssrfBlocked: boolean }> => {
    if (options.customFetcher) {
      const res = await options.customFetcher(url);
      return { html: res?.html ?? '', finalUrl: url, ssrfBlocked: false };
    }
    const analysis = await analyzer!.analyze(url, { includeHtml: true });
    if (analysis.websiteStatus === 'BLOCKED_SSRF') {
      return { html: '', finalUrl: url, ssrfBlocked: true };
    }
    return { html: analysis.html ?? '', finalUrl: analysis.finalUrl ?? url, ssrfBlocked: false };
  };

  let home: { html: string; finalUrl: string; ssrfBlocked: boolean };
  try {
    home = await fetchPage(homeUrl);
  } catch (err: any) {
    return {
      url: homeUrl,
      isSsrfBlocked: false,
      contacts: [],
      evidences: [],
      hasExplicitWhatsApp: false,
      error: err?.message || 'Failed to fetch website'
    };
  }

  if (home.ssrfBlocked) {
    return {
      url: homeUrl,
      isSsrfBlocked: true,
      ssrfReason: 'Host resolved to private/restricted address',
      contacts: [],
      evidences: [],
      hasExplicitWhatsApp: false,
      error: 'SSRF blocked: Private or restricted IP'
    };
  }

  // 4. Extract from each page; every contact keeps the URL of the page it was on.
  const contacts: EnrichedContact[] = [];
  const evidences: SourceEvidence[] = [];
  const seen = new Set<string>();
  let hasExplicitWhatsApp = false;

  const absorb = (html: string, pageUrl: string) => {
    if (!html) return;
    const extracted = extractContactsFromHtml(html, pageUrl, now);
    hasExplicitWhatsApp = hasExplicitWhatsApp || extracted.hasExplicitWhatsApp;
    for (const contact of extracted.contacts) {
      const key = `${contact.type}:${contact.value}`;
      if (seen.has(key)) continue;
      seen.add(key);
      contacts.push(contact);
    }
    evidences.push(...extracted.evidences);
  };

  absorb(home.html, homeUrl);

  const contactPages = findContactPageLinks(home.html, home.finalUrl, maxContactPages);
  for (const pageUrl of contactPages) {
    try {
      const page = await fetchPage(pageUrl);
      if (!page.ssrfBlocked) absorb(page.html, pageUrl);
    } catch {
      // A failing contact page never fails the whole inspection.
    }
  }

  return {
    url: homeUrl,
    isSsrfBlocked: false,
    contacts,
    evidences,
    hasExplicitWhatsApp
  };
}

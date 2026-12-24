/**
 * Suppression List Entry Builder (pure)
 *
 * Converts a do-not-contact request (phone / email / domain) into the canonical
 * `SuppressionList` rows that both outreach send gates (API Gate A and worker
 * Gate B) query. Values are normalized exactly the way the gates normalize the
 * recipient, so an opt-out recorded here always matches at send time.
 *
 * INVARIANTS:
 * - Phone  -> one PHONE row with the normalized phone value (blocks WhatsApp and calls).
 * - Email  -> one EMAIL row with the trimmed, lowercased address.
 * - Domain -> one DOMAIN row, EXCEPT for shared platform domains (social networks,
 *   marketplaces, link-in-bio hosts, free mailbox providers). Blocking those would
 *   suppress every unrelated business that uses the same platform.
 * - Invalid values are skipped, never guessed.
 */

import { normalizePhone } from '../normalization/phone.js';
import { normalizeWebsite } from '../normalization/website.js';

export type SuppressionListEntryType = 'PHONE' | 'EMAIL' | 'DOMAIN';

export interface SuppressionListEntry {
  type: SuppressionListEntryType;
  normalizedValue: string;
}

export interface SuppressionListEntryInput {
  phone?: string | null;
  email?: string | null;
  domain?: string | null;
}

/** Domains shared by many unrelated businesses; never suppressed as a whole. */
export const SHARED_PLATFORM_DOMAINS: readonly string[] = [
  // Social networks & messaging
  'facebook.com',
  'fb.com',
  'fb.me',
  'm.me',
  'messenger.com',
  'instagram.com',
  'whatsapp.com',
  'wa.me',
  'tiktok.com',
  'youtube.com',
  'youtu.be',
  'twitter.com',
  'x.com',
  'linkedin.com',
  'pinterest.com',
  'threads.net',
  'telegram.org',
  't.me',
  // Link-in-bio, site builders, maps
  'linktr.ee',
  'google.com',
  'goo.gl',
  'business.site',
  'sites.google.com',
  'blogspot.com',
  'wordpress.com',
  'wixsite.com',
  // Marketplaces & directories
  'daraz.com.bd',
  'bikroy.com',
  'bdtradeinfo.com',
  'chaldal.com',
  'alibaba.com',
  'amazon.com',
  // Free mailbox providers (an email-domain block would hit every user)
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'hotmail.com',
  'outlook.com',
  'live.com',
  'icloud.com',
  'proton.me',
  'protonmail.com'
];

export function isSharedPlatformDomain(domain: string): boolean {
  const host = domain.trim().toLowerCase().replace(/^www\./, '');
  return SHARED_PLATFORM_DOMAINS.some((shared) => host === shared || host.endsWith('.' + shared));
}

export function buildSuppressionListEntries(input: SuppressionListEntryInput): SuppressionListEntry[] {
  const entries: SuppressionListEntry[] = [];

  if (input.phone && input.phone.trim()) {
    const phone = normalizePhone(input.phone);
    if (phone.isValid && phone.normalizedValue) {
      entries.push({ type: 'PHONE', normalizedValue: phone.normalizedValue });
    }
  }

  if (input.email && input.email.trim()) {
    const email = input.email.trim().toLowerCase();
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      entries.push({ type: 'EMAIL', normalizedValue: email });
    }
  }

  if (input.domain && input.domain.trim()) {
    const website = normalizeWebsite(input.domain);
    if (website.isValid && website.normalizedDomain && !isSharedPlatformDomain(website.normalizedDomain)) {
      entries.push({ type: 'DOMAIN', normalizedValue: website.normalizedDomain });
    }
  }

  return entries;
}

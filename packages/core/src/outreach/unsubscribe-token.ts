/**
 * Signed unsubscribe tokens for outreach email.
 *
 * Every outbound email carries a link (and a List-Unsubscribe header) with a
 * token naming the organization and recipient. The public unsubscribe
 * endpoint verifies the HMAC and adds the address to the SuppressionList.
 * Tokens carry no expiry: an unsubscribe link must keep working.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface UnsubscribeTokenPayload {
  /** Organization that sent the email. */
  readonly o: string;
  /** Normalized recipient email. */
  readonly e: string;
  /** Delivery id the link was sent with (for the audit trail). */
  readonly d?: string;
}

export const UNSUBSCRIBE_SECRET_MIN_LENGTH = 32;

function sign(data: string, secret: string): string {
  return createHmac('sha256', secret).update(data).digest('base64url');
}

function assertSecret(secret: string): void {
  if (typeof secret !== 'string' || secret.length < UNSUBSCRIBE_SECRET_MIN_LENGTH) {
    throw new Error(`Unsubscribe token secret must be at least ${UNSUBSCRIBE_SECRET_MIN_LENGTH} characters`);
  }
}

export function createUnsubscribeToken(payload: UnsubscribeTokenPayload, secret: string): string {
  assertSecret(secret);
  const data = Buffer.from(
    JSON.stringify({ o: payload.o, e: payload.e.trim().toLowerCase(), ...(payload.d ? { d: payload.d } : {}) }),
    'utf8'
  ).toString('base64url');
  return `${data}.${sign(data, secret)}`;
}

/** Returns the payload when the token is authentic, otherwise null. */
export function verifyUnsubscribeToken(token: string, secret: string): UnsubscribeTokenPayload | null {
  assertSecret(secret);
  if (typeof token !== 'string' || token.length > 2048) return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.')) return null;
  const data = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1));
  const expected = Buffer.from(sign(data, secret));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (typeof parsed?.o !== 'string' || typeof parsed?.e !== 'string' || !parsed.e.includes('@')) return null;
    return { o: parsed.o, e: parsed.e, ...(typeof parsed.d === 'string' ? { d: parsed.d } : {}) };
  } catch {
    return null;
  }
}

/** `${baseUrl}/api/v1/unsubscribe?t=<token>` */
export function buildUnsubscribeUrl(publicApiBaseUrl: string, token: string): string {
  return `${publicApiBaseUrl.replace(/\/+$/, '')}/api/v1/unsubscribe?t=${encodeURIComponent(token)}`;
}

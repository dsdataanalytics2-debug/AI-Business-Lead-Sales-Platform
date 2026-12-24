/**
 * Reads bounce reports (DSN, RFC 3464) that mail servers send back to the
 * sending mailbox, and turns permanent failures into the normalized
 * outreach webhook event the delivery state machine already understands.
 *
 * Pure text parsing on the raw RFC 822 source; no mailbox access here.
 * Only permanent failures (Status 5.x.x / Action: failed) count. Delays
 * (4.x.x / Action: delayed) are ignored: the server keeps retrying.
 */
import { OutreachErrorCode } from '@leadmate/shared';
import type { NormalizedOutreachWebhookEvent } from './webhook-event-processor.js';
import { SMTP_EMAIL_PROVIDER_NAME } from './smtp-email-provider.js';

export interface ParsedBounce {
  /** Message-ID of the bounce report itself (dedupe key). */
  readonly bounceMessageId: string;
  /** Message-ID of the email we sent, e.g. "<delivery-uuid@our-domain>". */
  readonly originalMessageId: string | null;
  /** Our delivery id, when the returned headers include X-LeadMate-Delivery-Id. */
  readonly deliveryId: string | null;
  /** Address that failed (Final-Recipient), lowercased. */
  readonly recipient: string | null;
  /** Enhanced status code, e.g. "5.1.1". */
  readonly status: string | null;
  readonly permanent: boolean;
}

const MAX_SOURCE_CHARS = 512 * 1024;

function headerValue(block: string, name: string): string | null {
  const re = new RegExp(`^${name}:[ \\t]*((?:.*)(?:\\r?\\n[ \\t].*)*)`, 'im');
  const m = block.match(re);
  return m ? m[1].replace(/\r?\n[ \t]+/g, ' ').trim() : null;
}

function topHeaders(source: string): string {
  const end = source.search(/\r?\n\r?\n/);
  return end === -1 ? source : source.slice(0, end);
}

/** True when the message looks like a delivery status notification. */
export function looksLikeBounce(source: string): boolean {
  const head = topHeaders(source);
  const contentType = (headerValue(head, 'Content-Type') ?? '').toLowerCase();
  if (contentType.includes('multipart/report') && contentType.includes('delivery-status')) return true;
  const from = (headerValue(head, 'From') ?? '').toLowerCase();
  const subject = (headerValue(head, 'Subject') ?? '').toLowerCase();
  const fromDaemon = /mailer-daemon|postmaster/.test(from);
  const bounceSubject = /undeliver|delivery status notification|delivery failure|failure notice|returned mail|mail delivery failed/.test(subject);
  return fromDaemon && bounceSubject;
}

/**
 * Parses a bounce report. Returns null when the message is not a bounce.
 * `ownDomain` limits Message-ID matching to ids we generated.
 */
export function parseBounceMessage(rawSource: string, ownDomain: string): ParsedBounce | null {
  const source = rawSource.length > MAX_SOURCE_CHARS ? rawSource.slice(0, MAX_SOURCE_CHARS) : rawSource;
  if (!looksLikeBounce(source)) return null;
  const head = topHeaders(source);
  const bounceMessageId = headerValue(head, 'Message-ID') ?? headerValue(head, 'Message-Id');
  if (!bounceMessageId) return null;

  const body = source.slice(head.length);
  const statusMatch = body.match(/^Status:[ \t]*([245]\.\d{1,3}\.\d{1,3})/im);
  const actionMatch = body.match(/^Action:[ \t]*(\w+)/im);
  const status = statusMatch ? statusMatch[1] : null;
  const action = actionMatch ? actionMatch[1].toLowerCase() : null;
  const permanent = action === 'failed' || (action === null && status?.startsWith('5.') === true);

  const recipientMatch = body.match(/^Final-Recipient:[ \t]*rfc822;[ \t]*<?([^\s<>]+@[^\s<>]+)>?/im);
  const recipient = recipientMatch ? recipientMatch[1].toLowerCase() : null;

  const deliveryMatch = body.match(/^X-LeadMate-Delivery-Id:[ \t]*([A-Za-z0-9-]{8,64})/im);
  const deliveryId = deliveryMatch ? deliveryMatch[1] : null;

  const domain = ownDomain.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const idRe = new RegExp(`^(?:Message-ID|Original-Message-ID):[ \\t]*(<[A-Za-z0-9-]+@${domain}>)`, 'gim');
  let originalMessageId: string | null = null;
  for (const m of body.matchAll(idRe)) {
    if (m[1] !== bounceMessageId) {
      originalMessageId = m[1];
      break;
    }
  }
  if (!originalMessageId && deliveryId) originalMessageId = `<${deliveryId}@${ownDomain.toLowerCase()}>`;

  return { bounceMessageId, originalMessageId, deliveryId, recipient, status, permanent };
}

/** Converts a permanent bounce into a FAILED event; null when not actionable. */
export function bounceToOutreachEvent(bounce: ParsedBounce): NormalizedOutreachWebhookEvent | null {
  if (!bounce.permanent || !bounce.originalMessageId) return null;
  return {
    providerName: SMTP_EMAIL_PROVIDER_NAME,
    eventId: `bounce:${bounce.bounceMessageId}`.slice(0, 255),
    providerMessageId: bounce.originalMessageId,
    eventType: 'FAILED',
    safeErrorCode: OutreachErrorCode.OUTREACH_RECIPIENT_REJECTED,
    safeErrorMessage: `Email bounced${bounce.status ? ` (status ${bounce.status})` : ''}`
  };
}

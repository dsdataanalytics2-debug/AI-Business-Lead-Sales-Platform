/**
 * M10 step D: click tracking. Each http(s) link in a campaign email is replaced
 * by `${baseUrl}/api/v1/c/<token>`, where the token names the message and the
 * link's position and is signed (HMAC-SHA256). The redirect target comes from
 * the database row written when the email was sent, never from the request,
 * so the endpoint cannot be used as an open redirect.
 *
 * The unsubscribe link is added by the provider after this step, so it is
 * never rewritten.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import defaultPrisma, { type PrismaClient } from '@leadmate/db';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const TOKEN_RE = new RegExp(`^(${UUID})\\.(\\d{1,3})\\.([A-Za-z0-9_-]{22})$`, 'i');
/** A URL in plain text: up to whitespace or a character that cannot end it. */
const URL_RE = /https?:\/\/[^\s<>"'`]+/gi;
const TRAILING = /[.,;:!?)\]}'"]+$/;
export const MAX_TRACKED_LINKS = 50;
const MAX_URL_LENGTH = 2000;

/** A key only for click tokens, derived from the unsubscribe secret (never the same key twice). */
export function deriveCampaignClickSecret(unsubscribeSecret: string): string {
  if (!unsubscribeSecret || unsubscribeSecret.length < 32) throw new Error('A secret of at least 32 characters is required');
  return createHmac('sha256', unsubscribeSecret).update('leadmate-campaign-click-v1').digest('base64url');
}

function sign(messageId: string, position: number, secret: string): string {
  return createHmac('sha256', secret).update(`${messageId.toLowerCase()}.${position}`).digest('base64url').slice(0, 22);
}

export function createCampaignClickToken(messageId: string, position: number, secret: string): string {
  return `${messageId.toLowerCase()}.${position}.${sign(messageId, position, secret)}`;
}

export function verifyCampaignClickToken(token: string, secret: string): { messageId: string; position: number } | null {
  if (typeof token !== 'string' || token.length > 100) return null;
  const m = TOKEN_RE.exec(token);
  if (!m) return null;
  const messageId = m[1].toLowerCase();
  const position = Number(m[2]);
  const expected = Buffer.from(sign(messageId, position, secret));
  const given = Buffer.from(m[3]);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  return { messageId, position };
}

export interface RewrittenLinks {
  readonly body: string;
  readonly links: readonly { position: number; url: string }[];
}

/** Replaces each http(s) URL in a plain-text body with a tracked link. */
export function rewriteCampaignLinks(
  body: string,
  options: { baseUrl: string; secret: string; messageId: string; /** Our own PDF link: counted by itself. */ keepUrl?: string }
): RewrittenLinks {
  const base = options.baseUrl.replace(/\/+$/, '');
  const links: { position: number; url: string }[] = [];
  const rewritten = body.replace(URL_RE, (raw) => {
    const trailing = raw.match(TRAILING)?.[0] ?? '';
    const url = trailing ? raw.slice(0, -trailing.length) : raw;
    if (url === options.keepUrl || links.length >= MAX_TRACKED_LINKS || url.length > MAX_URL_LENGTH) return raw;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return raw;
    } catch {
      return raw;
    }
    const position = links.length;
    links.push({ position, url });
    return `${base}/api/v1/c/${createCampaignClickToken(options.messageId, position, options.secret)}${trailing}`;
  });
  return { body: rewritten, links };
}

/**
 * Records a click and returns the original URL, or null when the link is
 * unknown. Counts on the link, the message and the recipient.
 */
export async function recordCampaignClick(
  click: { messageId: string; position: number; at?: Date },
  prisma: PrismaClient = defaultPrisma
): Promise<string | null> {
  const link = await prisma.emailCampaignLink.findUnique({
    where: { messageId_position: { messageId: click.messageId, position: click.position } },
    select: { id: true, url: true, organizationId: true, messageId: true }
  });
  if (!link) return null;
  const at = click.at ?? new Date();
  const message = await prisma.emailCampaignMessage.findUnique({
    where: { id: link.messageId },
    select: { recipientId: true, firstClickedAt: true }
  });
  await prisma.$transaction([
    prisma.emailCampaignLink.update({
      where: { id: link.id },
      data: { clickCount: { increment: 1 }, lastClickedAt: at }
    }),
    prisma.emailCampaignLink.updateMany({ where: { id: link.id, firstClickedAt: null }, data: { firstClickedAt: at } }),
    prisma.emailCampaignMessage.update({ where: { id: link.messageId }, data: { clickCount: { increment: 1 } } }),
    prisma.emailCampaignMessage.updateMany({ where: { id: link.messageId, firstClickedAt: null }, data: { firstClickedAt: at } }),
    ...(message
      ? [
          prisma.emailCampaignRecipient.update({ where: { id: message.recipientId }, data: { clickCount: { increment: 1 } } }),
          prisma.emailCampaignRecipient.updateMany({
            where: { id: message.recipientId, firstClickedAt: null },
            data: { firstClickedAt: at }
          })
        ]
      : [])
  ]);
  return link.url;
}

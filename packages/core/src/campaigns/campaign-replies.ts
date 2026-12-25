/**
 * M10 step D: replies to campaign emails. The reply mailbox is read over IMAP
 * (read-only); each message that answers a campaign email is stored once and
 * stops the follow-ups for that contact. Automatic answers (out of office) are
 * stored but do not stop anything.
 *
 * Matching, in order:
 * 1. HEADER: In-Reply-To / References name `<message-id@our-sending-domain>`, or
 *    the id Amazon SES put on the email instead (stored when it was sent).
 * 2. SENDER: the reply comes from an address we emailed in the last 30 days
 *    (some mail programs drop the reply headers).
 */
import { createHash } from 'node:crypto';
import defaultPrisma, { type PrismaClient } from '@leadmate/db';
import { stripQuotedReply, type ParsedMailMessage } from '../outreach/mail-message-parser.js';
import { SES_MESSAGE_ID_RE } from '../outreach/smtp-email-provider.js';
import { campaignMessageIdFromHeader } from './campaign-events.js';

const SENDER_MATCH_DAYS = 30;
const LEFT_MAILBOX = ['SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED'];
/** States a reply does not overwrite: the contact asked to stop or cannot be reached. */
const KEEP_STATUS = ['UNSUBSCRIBED', 'COMPLAINED', 'BOUNCED', 'CANCELLED', 'REPLIED'];

export interface CampaignReplyResult {
  readonly matched: boolean;
  readonly created: boolean;
  /** True when the follow-ups for the contact were stopped by this reply. */
  readonly stopped: boolean;
}

/** Our message ids among In-Reply-To and References (only ids on our sending domain). */
export function referencedCampaignMessageIds(mail: Pick<ParsedMailMessage, 'inReplyTo' | 'references'>, ownDomain: string): string[] {
  const domain = ownDomain.trim().toLowerCase();
  const ids: string[] = [];
  for (const ref of [...mail.inReplyTo, ...[...mail.references].reverse()]) {
    const at = ref.lastIndexOf('@');
    if (at < 0 || ref.slice(at + 1, -1).toLowerCase() !== domain) continue;
    const id = campaignMessageIdFromHeader(ref);
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * Ids in the form Amazon SES uses, from In-Reply-To and References. SES replaces
 * our Message-ID, so replies name its id. The domain is not checked (AWS does not
 * document it); the long random id must equal one stored for an email we sent.
 */
export function referencedSesMessageIds(mail: Pick<ParsedMailMessage, 'inReplyTo' | 'references'>): string[] {
  const ids: string[] = [];
  for (const ref of [...mail.inReplyTo, ...[...mail.references].reverse()]) {
    const local = ref.slice(1, ref.lastIndexOf('@'));
    if (local.length <= 100 && SES_MESSAGE_ID_RE.test(local) && !ids.includes(local)) ids.push(local);
  }
  return ids.slice(0, 50);
}

function fallbackMessageId(mail: ParsedMailMessage): string {
  const digest = createHash('sha256')
    .update([mail.fromEmail ?? '', mail.date?.toISOString() ?? '', mail.subject ?? '', mail.text.slice(0, 500)].join('\n'))
    .digest('hex')
    .slice(0, 32);
  return `<${digest}@no-message-id.local>`;
}

export async function recordCampaignReply(
  mail: ParsedMailMessage,
  options: { ownDomain: string; now?: Date },
  prisma: PrismaClient = defaultPrisma
): Promise<CampaignReplyResult> {
  const none: CampaignReplyResult = { matched: false, created: false, stopped: false };
  const ownDomain = options.ownDomain.trim().toLowerCase();
  const from = mail.fromEmail;
  if (!from || !ownDomain || from.endsWith(`@${ownDomain}`)) return none;
  const now = options.now ?? new Date();

  let matchedBy: 'HEADER' | 'SENDER' = 'HEADER';
  const ids = referencedCampaignMessageIds(mail, ownDomain);
  const sesIds = referencedSesMessageIds(mail);
  let message = ids.length || sesIds.length
    ? await prisma.emailCampaignMessage.findFirst({
        where: {
          OR: [{ id: { in: ids } }, { providerMessageId: { in: sesIds } }],
          status: { in: LEFT_MAILBOX }
        },
        orderBy: { sentAt: 'desc' },
        select: { id: true, organizationId: true, campaignId: true, recipientId: true }
      })
    : null;
  if (!message) {
    matchedBy = 'SENDER';
    message = await prisma.emailCampaignMessage.findFirst({
      where: {
        toEmail: from,
        status: { in: LEFT_MAILBOX },
        sentAt: { gte: new Date(now.getTime() - SENDER_MATCH_DAYS * 24 * 3600 * 1000) }
      },
      orderBy: { sentAt: 'desc' },
      select: { id: true, organizationId: true, campaignId: true, recipientId: true }
    });
  }
  if (!message) return none;

  const receivedAt = mail.date && mail.date.getTime() <= now.getTime() ? mail.date : now;
  const created = await prisma.emailCampaignReply.createMany({
    data: [
      {
        organizationId: message.organizationId,
        campaignId: message.campaignId,
        recipientId: message.recipientId,
        messageId: message.id,
        mailMessageId: (mail.messageId ?? fallbackMessageId(mail)).slice(0, 500),
        fromEmail: from,
        subject: mail.subject,
        bodyText: (stripQuotedReply(mail.text) || mail.text).slice(0, 20_000) || null,
        isAutoReply: mail.isAutoReply,
        matchedBy,
        receivedAt
      }
    ],
    skipDuplicates: true
  });
  if (created.count === 0) return { matched: true, created: false, stopped: false };
  if (mail.isAutoReply) return { matched: true, created: true, stopped: false };

  const [, recipient] = await prisma.$transaction([
    prisma.emailCampaignMessage.updateMany({
      where: { id: message.id, organizationId: message.organizationId, repliedAt: null },
      data: { repliedAt: receivedAt }
    }),
    prisma.emailCampaignRecipient.updateMany({
      where: { id: message.recipientId, organizationId: message.organizationId, status: { notIn: KEEP_STATUS } },
      data: { status: 'REPLIED', repliedAt: receivedAt, nextSendAt: null, finishedAt: now }
    }),
    // Follow-ups already queued for this contact are dropped.
    prisma.emailCampaignMessage.updateMany({
      where: { recipientId: message.recipientId, organizationId: message.organizationId, status: { in: ['QUEUED', 'RETRY'] } },
      data: { status: 'SKIPPED', errorCode: 'REPLIED', safeError: 'The contact replied', retryAt: null }
    })
  ]);
  return { matched: true, created: true, stopped: recipient.count > 0 };
}

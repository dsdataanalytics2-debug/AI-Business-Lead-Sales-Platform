/**
 * Opens and PDF views of campaign emails. Both use signed links that name only
 * the message: `/api/v1/o/<token>` (invisible image) and `/api/v1/f/<token>` (PDF).
 * Opens are approximate: some mail programs load images by themselves, others block them.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import defaultPrisma, { type PrismaClient } from '@leadmate/db';

export type CampaignTrackKind = 'open' | 'file';

const PATHS: Record<CampaignTrackKind, string> = { open: 'o', file: 'f' };
const TOKEN_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([A-Za-z0-9_-]{22})$/i;

function sign(kind: CampaignTrackKind, messageId: string, secret: string): string {
  return createHmac('sha256', secret).update(`${kind}:${messageId.toLowerCase()}`).digest('base64url').slice(0, 22);
}

export function campaignTrackUrl(kind: CampaignTrackKind, messageId: string, options: { baseUrl: string; secret: string }): string {
  return `${options.baseUrl.replace(/\/+$/, '')}/api/v1/${PATHS[kind]}/${messageId.toLowerCase()}.${sign(kind, messageId, options.secret)}`;
}

/** The message id, or null when the token is not ours or belongs to the other kind of link. */
export function verifyCampaignTrackToken(kind: CampaignTrackKind, token: string, secret: string): string | null {
  const m = TOKEN_RE.exec(token);
  if (!m) return null;
  const messageId = m[1].toLowerCase();
  return timingSafeEqual(Buffer.from(sign(kind, messageId, secret)), Buffer.from(m[2])) ? messageId : null;
}

/** Counts an open on the email and the contact. False when this email carried no image. */
export async function recordCampaignOpen(messageId: string, at: Date = new Date(), prisma: PrismaClient = defaultPrisma): Promise<boolean> {
  const message = await prisma.emailCampaignMessage.findFirst({ where: { id: messageId, opensTracked: true }, select: { recipientId: true } });
  if (!message) return false;
  const recipient = { id: message.recipientId };
  await prisma.$transaction([
    prisma.emailCampaignMessage.update({ where: { id: messageId }, data: { openCount: { increment: 1 } } }),
    prisma.emailCampaignMessage.updateMany({ where: { id: messageId, firstOpenedAt: null }, data: { firstOpenedAt: at } }),
    prisma.emailCampaignRecipient.update({ where: recipient, data: { openCount: { increment: 1 } } }),
    prisma.emailCampaignRecipient.updateMany({ where: { ...recipient, firstOpenedAt: null }, data: { firstOpenedAt: at } })
  ]);
  return true;
}

/** The PDF of the campaign this email belongs to; null when the email carried no PDF link. */
export async function findCampaignFile(
  messageId: string,
  prisma: PrismaClient = defaultPrisma
): Promise<{ fileName: string; content: Uint8Array; recipientId: string } | null> {
  const message = await prisma.emailCampaignMessage.findFirst({
    where: { id: messageId, fileLinked: true },
    select: { recipientId: true, campaign: { select: { file: { select: { fileName: true, content: true } } } } }
  });
  return message?.campaign.file ? { ...message.campaign.file, recipientId: message.recipientId } : null;
}

/** Counts a PDF view on the email and the contact. */
export async function recordCampaignFileView(
  view: { messageId: string; recipientId: string; at?: Date },
  prisma: PrismaClient = defaultPrisma
): Promise<void> {
  const at = view.at ?? new Date();
  await prisma.$transaction([
    prisma.emailCampaignMessage.update({ where: { id: view.messageId }, data: { fileViewCount: { increment: 1 } } }),
    prisma.emailCampaignMessage.updateMany({ where: { id: view.messageId, firstFileViewedAt: null }, data: { firstFileViewedAt: at } }),
    prisma.emailCampaignRecipient.update({ where: { id: view.recipientId }, data: { fileViewCount: { increment: 1 } } }),
    prisma.emailCampaignRecipient.updateMany({ where: { id: view.recipientId, firstFileViewedAt: null }, data: { firstFileViewedAt: at } })
  ]);
}

/** A file name safe for a header and a plain-text email. */
export function cleanPdfName(name: string): string {
  const base = (name.split(/[\\/]/).pop() ?? '')
    .replace(/\.pdf$/i, '')
    .replace(/[^\p{L}\p{M}\p{N} ._()&+-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[ .]+|[ .]+$/g, '');
  return `${Array.from(base).slice(0, 100).join('').trim() || 'document'}.pdf`;
}

/** Looks inside the file: the name and the browser's file type can be wrong. */
export function isPdf(content: Uint8Array): boolean {
  if (content.length < 100 || Buffer.from(content.subarray(0, 5)).toString('latin1') !== '%PDF-') return false;
  return Buffer.from(content.subarray(-2048)).toString('latin1').includes('%%EOF');
}

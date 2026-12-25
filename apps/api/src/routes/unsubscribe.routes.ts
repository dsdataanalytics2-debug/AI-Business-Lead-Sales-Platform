/**
 * Public email unsubscribe (no login).
 *
 * GET  /api/v1/unsubscribe?t=<token>  -> confirmation page (link scanners must not unsubscribe)
 * POST /api/v1/unsubscribe?t=<token>  -> adds the address to the SuppressionList
 *                                        (RFC 8058 one-click: mail providers POST
 *                                        "List-Unsubscribe=One-Click")
 *
 * The signed token (see @leadmate/core unsubscribe-token) is the only authority.
 * Responses are small HTML pages; the address is shown masked.
 */
import { Router, type Request, type Response, type NextFunction } from 'express';
import prisma, { Prisma } from '@leadmate/db';
import { markCampaignRecipientUnsubscribed, verifyUnsubscribeToken, type UnsubscribeTokenPayload } from '@leadmate/core';
import { env } from '../config/env.js';
import { unsubscribeRateLimiter } from '../middleware/rate-limiter.js';

export const unsubscribeRouter = Router();

const UNSUBSCRIBE_ADDED_BY = 'unsubscribe-link';

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  const shown = local.length <= 2 ? local[0] ?? '' : local.slice(0, 2);
  return `${shown}${'*'.repeat(Math.max(1, local.length - shown.length))}@${domain}`;
}

function page(res: Response, status: number, title: string, bodyHtml: string): void {
  res
    .status(status)
    .set({
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'"
    })
    .send(
      `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
        `<title>${escapeHtml(title)}</title><style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;color:#1f2937}` +
        `button{background:#4f46e5;color:#fff;border:0;border-radius:.5rem;padding:.6rem 1.2rem;font-size:1rem;cursor:pointer}</style></head>` +
        `<body><h1 style="font-size:1.3rem">${escapeHtml(title)}</h1>${bodyHtml}</body></html>`
    );
}

function readToken(req: Request): UnsubscribeTokenPayload | null | 'NOT_CONFIGURED' {
  const secret = env.UNSUBSCRIBE_TOKEN_SECRET;
  if (!secret || secret.length < 32) return 'NOT_CONFIGURED';
  const raw = typeof req.query.t === 'string' ? req.query.t : typeof req.body?.t === 'string' ? req.body.t : '';
  return raw ? verifyUnsubscribeToken(raw, secret) : null;
}

unsubscribeRouter.get('/', unsubscribeRateLimiter, (req: Request, res: Response) => {
  const payload = readToken(req);
  if (payload === 'NOT_CONFIGURED') return page(res, 503, 'Unsubscribe is not available', '<p>Please reply to the email and ask to be removed.</p>');
  if (!payload) return page(res, 400, 'This link is not valid', '<p>Please reply to the email and ask to be removed.</p>');
  const token = escapeHtml(String(req.query.t));
  page(
    res,
    200,
    'Unsubscribe',
    `<p>Stop emails to <strong>${escapeHtml(maskEmail(payload.e))}</strong>?</p>` +
      `<form method="post" action="?t=${token}"><button type="submit">Unsubscribe</button></form>`
  );
});

unsubscribeRouter.post('/', unsubscribeRateLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const payload = readToken(req);
    if (payload === 'NOT_CONFIGURED') return page(res, 503, 'Unsubscribe is not available', '<p>Please reply to the email and ask to be removed.</p>');
    if (!payload) return page(res, 400, 'This link is not valid', '<p>Please reply to the email and ask to be removed.</p>');

    const org = await prisma.organization.findUnique({ where: { id: payload.o }, select: { id: true } });
    if (!org) return page(res, 400, 'This link is not valid', '<p>Please reply to the email and ask to be removed.</p>');

    const where = {
      organizationId_type_normalizedValue_channelScope: {
        organizationId: payload.o,
        type: 'EMAIL' as const,
        normalizedValue: payload.e,
        channelScope: 'EMAIL' as const
      }
    };
    await prisma.$transaction(async (tx) => {
      const existing = await tx.suppressionList.findUnique({ where, select: { id: true, expiresAt: true } });
      if (existing && existing.expiresAt === null) return; // already unsubscribed: nothing to do
      const entry = existing
        ? await tx.suppressionList.update({ where, data: { expiresAt: null, reason: 'OPT_OUT' } })
        : await tx.suppressionList.create({
            data: {
              organizationId: payload.o,
              type: 'EMAIL',
              normalizedValue: payload.e,
              channelScope: 'EMAIL',
              reason: 'OPT_OUT',
              sourceNote: 'Recipient used the unsubscribe link',
              addedBy: UNSUBSCRIBE_ADDED_BY
            }
          });
      await tx.auditLog.create({
        data: {
          organizationId: payload.o,
          userId: null,
          action: 'suppression.unsubscribed',
          entityType: 'SuppressionList',
          entityId: entry.id,
          after: { channel: 'EMAIL', deliveryId: payload.d ?? null, recipient: maskEmail(payload.e) } as Prisma.InputJsonValue
        }
      });
    });

    // A campaign email's token carries its message id: stop that campaign's follow-ups for the contact.
    // The SuppressionList entry above already blocks every future email; this only labels the contact.
    if (payload.d) {
      await markCampaignRecipientUnsubscribed(payload.d, payload.o).catch(() => false);
    }

    page(res, 200, 'You are unsubscribed', '<p>You will not receive further emails from us at this address.</p>');
  } catch (err) {
    next(err);
  }
});

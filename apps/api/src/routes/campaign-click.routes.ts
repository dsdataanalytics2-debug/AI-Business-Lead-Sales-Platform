/**
 * GET /api/v1/c/:token — the tracked link in a campaign email (M10 step D).
 *
 * The token is signed (key derived from UNSUBSCRIBE_TOKEN_SECRET) and names the
 * message and the link position; the target URL is read from the database row
 * written when the email was sent, so this is not an open redirect. A HEAD
 * request (link scanners) is answered with the redirect but not counted.
 */
import { Router, type Request, type Response, type NextFunction } from 'express';
import { deriveCampaignClickSecret, recordCampaignClick, verifyCampaignClickToken } from '@leadmate/core';
import prisma from '@leadmate/db';
import { env } from '../config/env.js';
import { campaignClickRateLimiter } from '../middleware/rate-limiter.js';

export const campaignClickRouter = Router();

function notFound(res: Response): void {
  res
    .status(404)
    .set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' })
    .send('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Link not found</title></head><body><p>This link is not valid.</p></body></html>');
}

const handler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const secret = env.UNSUBSCRIBE_TOKEN_SECRET;
    if (!secret || secret.length < 32) return notFound(res);
    const parsed = verifyCampaignClickToken(String(req.params.token ?? ''), deriveCampaignClickSecret(secret));
    if (!parsed) return notFound(res);

    let url: string | null;
    if (req.method === 'HEAD') {
      const link = await prisma.emailCampaignLink.findUnique({
        where: { messageId_position: parsed },
        select: { url: true }
      });
      url = link?.url ?? null;
    } else {
      url = await recordCampaignClick(parsed);
    }
    if (!url || !/^https?:\/\//i.test(url)) return notFound(res);
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' }).redirect(302, url);
  } catch (err) {
    next(err);
  }
};

campaignClickRouter.get('/:token', campaignClickRateLimiter, handler);
campaignClickRouter.head('/:token', campaignClickRateLimiter, handler);

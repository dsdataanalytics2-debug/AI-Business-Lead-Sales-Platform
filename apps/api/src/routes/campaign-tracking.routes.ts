/**
 * Public links in campaign emails: the invisible image that counts opens
 * (/api/v1/o/:token) and the campaign PDF (/api/v1/f/:token).
 * The token is signed and names only the message; HEAD requests are not counted.
 */
import { Router, type Request, type Response } from 'express';
import { findCampaignFile, recordCampaignFileView, recordCampaignOpen, verifyCampaignTrackToken } from '@leadmate/core';
import { campaignFileRateLimiter, campaignOpenRateLimiter } from '../middleware/rate-limiter.js';
import { logger } from '../middleware/logger.js';
import { trackingSecret } from '../services/campaign-tracking-config.js';

const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

export const campaignOpenRouter = Router();
// Always answers with the image, so an email never shows a broken picture.
campaignOpenRouter.get('/:token', campaignOpenRateLimiter, async (req: Request, res: Response) => {
  try {
    const secret = trackingSecret();
    const messageId = secret && verifyCampaignTrackToken('open', String(req.params.token), secret);
    if (messageId && req.method === 'GET') await recordCampaignOpen(messageId);
  } catch (err) {
    logger.error({ error: (err as Error).message }, 'Could not count an email open');
  }
  res.set({ 'Content-Type': 'image/gif', 'Cache-Control': 'no-store, private', 'X-Robots-Tag': 'noindex' }).send(GIF);
});

export const campaignFileRouter = Router();
campaignFileRouter.get('/:token', campaignFileRateLimiter, async (req: Request, res: Response, next) => {
  try {
    const secret = trackingSecret();
    const messageId = secret && verifyCampaignTrackToken('file', String(req.params.token), secret);
    const file = messageId ? await findCampaignFile(messageId) : null;
    if (!messageId || !file) {
      res
        .status(404)
        .set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' })
        .send('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>File not found</title></head><body><p>This link is not valid.</p></body></html>');
      return;
    }
    if (req.method === 'GET') {
      // The customer gets the PDF even when counting fails.
      await recordCampaignFileView({ messageId, recipientId: file.recipientId }).catch((err: Error) =>
        logger.error({ error: err.message }, 'Could not count a PDF view')
      );
    }
    sendPdf(res, file);
  } catch (err) {
    next(err);
  }
});

export function sendPdf(res: Response, file: { fileName: string; content: Uint8Array }): void {
  const ascii = file.fileName.replace(/[^\x20-\x7e]|["\\]/g, '_');
  res
    .set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.fileName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
      'Cache-Control': 'no-store, private',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex'
    })
    .send(Buffer.from(file.content));
}

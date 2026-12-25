/**
 * POST /api/v1/webhooks/ses — Amazon SES events over Amazon SNS (HTTPS subscription).
 *
 * 1. The body is read raw (SNS posts JSON as text/plain), at most 256 kB.
 * 2. The SNS signature is checked with Amazon's signing certificate
 *    (HTTPS on sns.<region>.amazonaws.com only, SSRF-guarded fetch), and the
 *    topic must be SES_SNS_TOPIC_ARN. Anything else gets 403 and changes nothing.
 * 3. A subscription confirmation for that topic is confirmed (GET SubscribeURL,
 *    same host rules).
 * 4. A notification is applied, then recorded by its SNS MessageId (a repeat is skipped):
 *    campaign emails (tag lm_id = message id) or single outreach deliveries
 *    (tag lm_id = delivery id). Permanent bounces and complaints also put the
 *    address on the SuppressionList.
 */
import express, { Router, type Request, type Response, type NextFunction } from 'express';
import prisma from '@leadmate/db';
import {
  OutreachWebhookEventProcessor,
  SMTP_EMAIL_PROVIDER_NAME,
  SnsMessageVerifier,
  applyCampaignEmailEvent,
  campaignMessageIdFromHeader,
  parseSesEvent,
  parseSnsEnvelope,
  snsHttpsGet,
  suppressEmailAddress,
  type ParsedSesEvent
} from '@leadmate/core';
import { env } from '../config/env.js';
import { logger } from '../middleware/logger.js';
import { sesWebhookRateLimiter } from '../middleware/rate-limiter.js';

export const SES_WEBHOOK_BODY_LIMIT = '256kb';
export const SES_WEBHOOK_PROVIDER = 'SES_SNS';

export interface SesWebhookRouterOptions {
  topicArn?: string;
  verifier?: Pick<SnsMessageVerifier, 'verify'>;
  /** Confirms a subscription (GET SubscribeURL). */
  confirmSubscription?: (subscribeUrl: string) => Promise<void>;
  processor?: OutreachWebhookEventProcessor;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function applyToDelivery(
  deliveryId: string,
  event: ParsedSesEvent,
  snsMessageId: string,
  processor: OutreachWebhookEventProcessor
): Promise<boolean> {
  const delivery = await prisma.outreachDelivery.findUnique({
    where: { id: deliveryId },
    select: { id: true, organizationId: true, providerMessageId: true, recipientNormalized: true, channel: true }
  });
  if (!delivery || delivery.channel !== 'EMAIL' || !delivery.providerMessageId) return false;
  const failed = event.kind === 'REJECT' || (event.kind === 'BOUNCE' && event.permanentBounce);
  if (event.kind === 'DELIVERY' || failed) {
    await processor.processEvent({
      providerName: SMTP_EMAIL_PROVIDER_NAME,
      eventId: `ses:${snsMessageId}`.slice(0, 255),
      providerMessageId: delivery.providerMessageId,
      eventType: failed ? 'FAILED' : 'DELIVERED',
      ...(event.occurredAt ? { timestamp: event.occurredAt } : {}),
      ...(failed ? { safeErrorMessage: `Email ${event.kind === 'REJECT' ? 'rejected' : 'bounced'}${event.status ? ` (status ${event.status})` : ''}` } : {})
    });
  }
  if ((event.kind === 'BOUNCE' && event.permanentBounce) || event.kind === 'COMPLAINT') {
    await suppressEmailAddress(prisma, {
      organizationId: delivery.organizationId,
      email: delivery.recipientNormalized,
      reason: event.kind === 'COMPLAINT' ? 'COMPLAINT' : 'INVALID',
      sourceNote: event.kind === 'COMPLAINT' ? 'Recipient marked the email as spam (SES)' : `Email bounced (SES${event.status ? `, status ${event.status}` : ''})`,
      addedBy: 'ses'
    });
  }
  return true;
}

export function createSesWebhookRouter(options: SesWebhookRouterOptions = {}): Router {
  const router = Router();
  const verifier = options.verifier ?? new SnsMessageVerifier();
  const processor = options.processor ?? new OutreachWebhookEventProcessor();
  const confirmSubscription = options.confirmSubscription ?? (async (url: string) => void (await snsHttpsGet(url, { maxBytes: 64 * 1024 })));

  router.post(
    '/',
    sesWebhookRateLimiter,
    express.text({ type: () => true, limit: SES_WEBHOOK_BODY_LIMIT }),
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const topicArn = options.topicArn ?? env.SES_SNS_TOPIC_ARN;
        if (!topicArn) {
          res.status(503).json({ error: { code: 'NOT_CONFIGURED', message: 'SES events are not configured' } });
          return;
        }
        const envelope = typeof req.body === 'string' ? parseSnsEnvelope(req.body) : null;
        if (!envelope) {
          res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Not an Amazon SNS message' } });
          return;
        }
        if (envelope.TopicArn !== topicArn || !(await verifier.verify(envelope))) {
          logger.warn({ type: envelope.Type }, 'SES webhook: rejected SNS message (signature or topic)');
          res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Invalid SNS message' } });
          return;
        }

        if (envelope.Type === 'SubscriptionConfirmation') {
          await confirmSubscription(envelope.SubscribeURL!);
          logger.info('SES webhook: SNS subscription confirmed');
          res.status(200).json({ data: { confirmed: true } });
          return;
        }
        if (envelope.Type !== 'Notification') {
          res.status(200).json({ data: { ignored: true } });
          return;
        }

        const event = parseSesEvent(envelope.Message);
        if (!event || event.kind === 'OTHER') {
          res.status(200).json({ data: { ignored: true } });
          return;
        }
        const targetId = (event.leadmateId && UUID_RE.test(event.leadmateId) ? event.leadmateId : null) ?? campaignMessageIdFromHeader(event.messageIdHeader);

        // Once per SNS message (SNS retries until it gets a 2xx). The record is written after
        // processing, so a failure is retried; applying an event twice changes nothing.
        const eventKey = { providerName: SES_WEBHOOK_PROVIDER, eventId: envelope.MessageId.slice(0, 255) };
        if (await prisma.outreachWebhookEvent.findUnique({ where: { providerName_eventId: eventKey }, select: { id: true } })) {
          res.status(200).json({ data: { duplicate: true } });
          return;
        }

        let matched = false;
        if (targetId) {
          const isTransientBounce = event.kind === 'BOUNCE' && !event.permanentBounce;
          if (!isTransientBounce) {
            const result = await applyCampaignEmailEvent({
              messageId: targetId,
              type: event.kind,
              occurredAt: event.occurredAt ?? undefined,
              suppressAddress: event.kind === 'BOUNCE' && event.permanentBounce,
              detail: event.status ? `status ${event.status}` : null,
              source: 'ses'
            });
            matched = result.matched;
          }
          if (!matched) matched = await applyToDelivery(targetId, event, envelope.MessageId, processor);
        }
        await prisma.outreachWebhookEvent.createMany({
          data: [
            {
              ...eventKey,
              providerMessageId: (targetId ?? 'unknown').slice(0, 255),
              eventType: event.kind,
              processingStatus: matched ? 'PROCESSED' : 'UNMATCHED',
              processedAt: new Date()
            }
          ],
          skipDuplicates: true
        });
        res.status(200).json({ data: { matched } });
      } catch (err) {
        next(err);
      }
    }
  );
  return router;
}

export const sesWebhookRouter = createSesWebhookRouter();

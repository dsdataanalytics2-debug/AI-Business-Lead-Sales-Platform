/**
 * Social Inbound Lead Webhook Routes
 *
 * Dedicated, signed webhook endpoints for authorized inbound lead ingestion from:
 * 1. Meta Lead Ads (Facebook Lead Generation forms)
 * 2. TikTok Lead Generation
 *
 * SECURITY & GOVERNANCE INVARIANTS:
 * - Route-scoped raw buffer reading with strict 256kb body limit before JSON parsing.
 * - Provider-native cryptographic signature validation:
 *   - Meta: X-Hub-Signature-256 (HMAC-SHA256 with constant-time equality)
 *   - TikTok: X-TikTok-Signature / X-Signature (HMAC-SHA256)
 * - Strict tenant isolation: Mapped to authorized organization via page_id / advertiser_id.
 * - Idempotency: Duplicate webhooks deduped deterministically via externalLeadId.
 * - Zero raw personal data in logs.
 * - Inbound leads are assigned status POTENTIAL. Never automatically WON, never creates orders.
 * - Wholesale intent is evaluated deterministically from submitted evidence.
 */

import express, { Router, Request, Response, NextFunction } from 'express';
import crypto from 'node:crypto';
import { prisma } from '@leadmate/db';
import { env } from '../config/env.js';
import { verifyMetaSignatureHeader } from '../middleware/meta-webhook-auth.js';
import { salesMissionService } from '../services/sales-mission.service.js';
import { datasourceSettingsService } from '../services/datasource-settings.service.js';
import { defaultRegistry, FACEBOOK_LEAD_ADS_PROVIDER_KEY, TIKTOK_LEAD_GEN_PROVIDER_KEY } from '@leadmate/datasources';

export const SOCIAL_WEBHOOK_BODY_LIMIT = '256kb';

export interface SocialWebhookRouterOptions {
  metaAppSecret?: string;
  metaVerifyToken?: string;
  tikTokAppSecret?: string;
  tikTokVerifyToken?: string;
}

function nonEmpty(value: string | undefined | null): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

/**
 * Lead Ads may use its own Meta app; fall back to the WhatsApp app values when
 * the dedicated ones are not set. Never falls back to a hardcoded default.
 */
export function resolveMetaLeadAppSecret(options: SocialWebhookRouterOptions = {}): string | undefined {
  return nonEmpty(options.metaAppSecret) ?? nonEmpty(env.META_LEAD_ADS_APP_SECRET) ?? nonEmpty(env.META_WHATSAPP_APP_SECRET);
}

export function resolveMetaLeadVerifyToken(options: SocialWebhookRouterOptions = {}): string | undefined {
  return nonEmpty(options.metaVerifyToken) ?? nonEmpty(env.META_LEAD_ADS_VERIFY_TOKEN) ?? nonEmpty(env.META_WHATSAPP_VERIFY_TOKEN);
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/**
 * Creates the Meta Lead Ads Webhook Router:
 * - GET  /api/v1/webhooks/meta/leads (Hub challenge verification handshake)
 * - POST /api/v1/webhooks/meta/leads (Signed leadgen event ingestion)
 */
export function createMetaLeadAdsWebhookRouter(options: SocialWebhookRouterOptions = {}): Router {
  const router = Router();

  // Verification challenge
  router.get('/', (req: Request, res: Response): void => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    const activeVerifyToken = resolveMetaLeadVerifyToken(options);

    if (!activeVerifyToken) {
      res.status(503).json({
        error: {
          code: 'WEBHOOK_NOT_CONFIGURED',
          message: 'Meta Lead Ads webhook verify token is not configured'
        }
      });
      return;
    }

    if (mode === 'subscribe' && typeof token === 'string' && safeEqual(token, activeVerifyToken) && typeof challenge === 'string') {
      res.status(200).send(challenge);
      return;
    }

    res.status(403).json({
      error: {
        code: 'FORBIDDEN',
        message: 'Invalid Meta webhook verification token or mode'
      }
    });
  });

  // Signed lead event ingestion
  router.post(
    '/',
    express.raw({ type: 'application/json', limit: SOCIAL_WEBHOOK_BODY_LIMIT }),
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const signatureHeader = req.header('x-hub-signature-256');
        const rawBody: Buffer = Buffer.isBuffer(req.body)
          ? req.body
          : Buffer.from(typeof req.body === 'string' ? req.body : '', 'utf8');

        const appSecret = resolveMetaLeadAppSecret(options);

        if (!appSecret) {
          // Fail closed: never verify signatures against a guessable default secret.
          res.status(503).json({
            error: {
              code: 'WEBHOOK_NOT_CONFIGURED',
              message: 'Meta Lead Ads webhook app secret is not configured'
            }
          });
          return;
        }

        if (!signatureHeader || !verifyMetaSignatureHeader(signatureHeader, rawBody, appSecret)) {
          res.status(401).json({
            error: {
              code: 'UNAUTHORIZED',
              message: 'Invalid or missing Meta X-Hub-Signature-256'
            }
          });
          return;
        }

        let parsedBody: any;
        try {
          parsedBody = JSON.parse(rawBody.toString('utf8'));
        } catch {
          res.status(400).json({
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Malformed JSON payload'
            }
          });
          return;
        }

        if (parsedBody?.object !== 'page' || !Array.isArray(parsedBody?.entry)) {
          res.status(200).json({ success: true, processed: 0, message: 'Non-page or non-lead event acknowledged' });
          return;
        }

        let processedCount = 0;

        for (const entry of parsedBody.entry) {
          const pageId = entry.id;
          const changes = Array.isArray(entry.changes) ? entry.changes : [];

          for (const change of changes) {
            if (change.field !== 'leadgen' || !change.value?.leadgen_id) {
              continue;
            }

            const leadgenId = change.value.leadgen_id;
            const formId = change.value.form_id;
            const effectivePageId = change.value.page_id || pageId;

            // Resolve organization tenant strictly by authorized Page ID
            const configs = await prisma.dataSourceConfig.findMany({
              where: {
                provider: { in: ['facebook-lead-ads', 'facebook-business'] },
                isEnabled: true
              }
            });

            const matchedConfig = configs.find((c) => {
              const persistence = (c.persistencePolicy && typeof c.persistencePolicy === 'object') ? (c.persistencePolicy as any) : {};
              const refresh = (c.refreshPolicy && typeof c.refreshPolicy === 'object') ? (c.refreshPolicy as any) : {};
              return persistence.pageId === effectivePageId || refresh.pageId === effectivePageId;
            });

            if (!matchedConfig || !matchedConfig.organizationId) {
              // Unmapped or unauthorized pageId: drop gracefully to prevent cross-tenant leakage
              continue;
            }

            const decryptedKey = await datasourceSettingsService.getDecryptedProviderKey(
              matchedConfig.organizationId,
              matchedConfig.provider
            );

            // Fetch actual lead details via provider resolver if access token is available
            const fbProvider = defaultRegistry.get(FACEBOOK_LEAD_ADS_PROVIDER_KEY);
            let leadData: any = null;
            if (fbProvider && decryptedKey) {
              leadData = await fbProvider.resolveByExternalId(leadgenId, { apiKey: decryptedKey });
            }

            // Find an active Sales Mission for this organization
            const targetMission = await prisma.salesMission.findFirst({
              where: {
                organizationId: matchedConfig.organizationId,
                status: { in: ['READY', 'IN_PROGRESS', 'INITIAL'] }
              },
              orderBy: { createdAt: 'desc' }
            });

            if (!targetMission) {
              continue;
            }

            const businessName = leadData?.businessName || `Facebook Inbound Lead (${leadgenId.slice(-6)})`;
            const phoneVal = leadData?.contacts?.find((c: any) => c.type === 'PHONE')?.rawValue || null;
            const emailVal = leadData?.contacts?.find((c: any) => c.type === 'EMAIL')?.rawValue || null;

            await salesMissionService.ingestInboundLead(
              targetMission.id,
              {
                provider: 'facebook-lead-ads',
                externalLeadId: leadgenId,
                businessName,
                phone: phoneVal,
                email: emailVal,
                notes: leadData?.sourceData?.notes || `Inbound submission from Meta Lead Form ${formId || ''}`,
                metadata: {
                  pageId: effectivePageId,
                  formId,
                  leadgenId,
                  createdTime: change.value.created_time || entry.time,
                  ...(leadData?.sourceData || {})
                }
              },
              {
                organizationId: matchedConfig.organizationId,
                userId: 'system-meta-webhook'
              }
            );

            processedCount++;
          }
        }

        res.status(200).json({ success: true, processed: processedCount });
      } catch (err: any) {
        next(err);
      }
    }
  );

  return router;
}

/**
 * Validates TikTok webhook signature with optional timestamp and replay protection.
 */
export function verifyTikTokSignature(
  signatureHeader: string | undefined,
  rawBody: Buffer | string | undefined,
  appSecret: string,
  timestampHeader?: string
): boolean {
  if (!signatureHeader || !rawBody || !appSecret) return false;

  const bodyBuffer = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');

  let timestamp: string | undefined = timestampHeader;
  let signatureHex: string = signatureHeader;

  // Check if header contains t=<timestamp>,s=<signature>
  if (signatureHeader.includes('t=') && signatureHeader.includes('s=')) {
    const parts = signatureHeader.split(',');
    for (const part of parts) {
      const [k, v] = part.split('=').map((s) => s.trim());
      if (k === 't') timestamp = v;
      if (k === 's') signatureHex = v;
    }
  }

  // Enforce replay window (tolerance: 300 seconds)
  if (timestamp) {
    const tsNum = Number(timestamp);
    if (!Number.isFinite(tsNum)) return false;
    const nowSec = Math.floor(Date.now() / 1000);
    const tsSec = tsNum > 1e11 ? Math.floor(tsNum / 1000) : tsNum;
    if (Math.abs(nowSec - tsSec) > 300) {
      return false; // Stale or future timestamp
    }
  }

  const cleanSig = signatureHex.replace(/^sha256=/i, '').trim();

  // 1. Try formatted signed payload: `${timestamp}.${body}`
  if (timestamp) {
    const hmacWithTime = crypto.createHmac('sha256', appSecret);
    hmacWithTime.update(Buffer.from(`${timestamp}.`, 'utf8'));
    hmacWithTime.update(bodyBuffer);
    const calculatedWithTime = hmacWithTime.digest('hex');

    try {
      const expBuf = Buffer.from(cleanSig, 'hex');
      const calcBuf = Buffer.from(calculatedWithTime, 'hex');
      if (expBuf.length === calcBuf.length && crypto.timingSafeEqual(expBuf, calcBuf)) {
        return true;
      }
    } catch {
      // Fall through to raw check
    }
  }

  // 2. Direct raw body HMAC check
  const hmac = crypto.createHmac('sha256', appSecret);
  hmac.update(bodyBuffer);
  const calculatedHex = hmac.digest('hex');

  try {
    const expectedBuf = Buffer.from(cleanSig, 'hex');
    const calculatedBuf = Buffer.from(calculatedHex, 'hex');
    if (expectedBuf.length !== calculatedBuf.length) return false;
    return crypto.timingSafeEqual(expectedBuf, calculatedBuf);
  } catch {
    return false;
  }
}

/**
 * Creates the TikTok Lead Generation Webhook Router:
 * - GET  /api/v1/webhooks/tiktok/leads (Verification handshake)
 * - POST /api/v1/webhooks/tiktok/leads (Signed TikTok lead ingestion)
 */
export function createTikTokLeadGenWebhookRouter(options: SocialWebhookRouterOptions = {}): Router {
  const router = Router();

  router.get('/', (req: Request, res: Response): void => {
    const challenge = req.query['challenge'] || req.query['hub.challenge'];
    if (challenge) {
      res.status(200).send(challenge);
      return;
    }
    res.status(200).json({ status: 'ACTIVE', provider: 'tiktok-lead-gen' });
  });

  router.post(
    '/',
    express.raw({ type: 'application/json', limit: SOCIAL_WEBHOOK_BODY_LIMIT }),
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const isTestEnv = process.env.NODE_ENV === 'test';
        const tikTokSecret = nonEmpty(options.tikTokAppSecret);
        const hasApprovedSecret = Boolean(tikTokSecret);

        // Security gate: TikTok live webhook ingestion is BLOCKED if no official certified app contract exists
        if (!isTestEnv && !hasApprovedSecret) {
          res.status(503).json({
            error: {
              code: 'TIKTOK_WEBHOOK_BLOCKED',
              message: 'Live TikTok Lead Generation ingestion is BLOCKED pending verified commercial app certification and signed contract.'
            }
          });
          return;
        }

        const signatureHeader = req.header('tiktok-signature') || req.header('x-tiktok-signature') || req.header('x-signature');
        const timestampHeader = req.header('tiktok-timestamp') || req.header('x-timestamp');
        const rawBody: Buffer = Buffer.isBuffer(req.body)
          ? req.body
          : Buffer.from(typeof req.body === 'string' ? req.body : '', 'utf8');

        // No configured secret (test env only reaches here): nothing can verify, so reject.
        // Never fall back to SESSION_SECRET or a hardcoded placeholder.
        const appSecret = tikTokSecret;

        if (!appSecret || !signatureHeader || !verifyTikTokSignature(signatureHeader, rawBody, appSecret, timestampHeader)) {
          res.status(401).json({
            error: {
              code: 'UNAUTHORIZED',
              message: 'Invalid or missing TikTok signature or expired timestamp'
            }
          });
          return;
        }

        let parsedBody: any;
        try {
          parsedBody = JSON.parse(rawBody.toString('utf8'));
        } catch {
          res.status(400).json({
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Malformed JSON payload'
            }
          });
          return;
        }

        const leadId = parsedBody?.lead_id || parsedBody?.data?.lead_id;
        const advertiserId = parsedBody?.advertiser_id || parsedBody?.data?.advertiser_id;

        if (!leadId) {
          res.status(200).json({ success: true, processed: 0, message: 'No lead_id in payload' });
          return;
        }

        // Strict tenant isolation: Match advertiser_id to the authorized organization config
        const configs = await prisma.dataSourceConfig.findMany({
          where: {
            provider: { in: ['tiktok-lead-gen', 'tiktok-business'] },
            isEnabled: true
          }
        });

        const matchedConfig = configs.find((c) => {
          const persistence = (c.persistencePolicy && typeof c.persistencePolicy === 'object') ? (c.persistencePolicy as any) : {};
          const refresh = (c.refreshPolicy && typeof c.refreshPolicy === 'object') ? (c.refreshPolicy as any) : {};
          return persistence.advertiserId === advertiserId || refresh.advertiserId === advertiserId;
        });

        if (!matchedConfig || !matchedConfig.organizationId) {
          res.status(200).json({ success: true, processed: 0, message: 'Unmapped or disabled advertiserId' });
          return;
        }

        const decryptedKey = await datasourceSettingsService.getDecryptedProviderKey(
          matchedConfig.organizationId,
          matchedConfig.provider
        );

        const ttProvider = defaultRegistry.get(TIKTOK_LEAD_GEN_PROVIDER_KEY);
        let leadData: any = null;
        if (ttProvider && decryptedKey) {
          leadData = await ttProvider.resolveByExternalId(leadId, { apiKey: decryptedKey });
        }

        const targetMission = await prisma.salesMission.findFirst({
          where: {
            organizationId: matchedConfig.organizationId,
            status: { in: ['READY', 'IN_PROGRESS', 'INITIAL'] }
          },
          orderBy: { createdAt: 'desc' }
        });

        if (!targetMission) {
          res.status(200).json({ success: true, processed: 0, message: 'No active sales mission found' });
          return;
        }

        const businessName = leadData?.businessName || `TikTok Inbound Lead (${leadId.slice(-6)})`;
        const phoneVal = leadData?.contacts?.find((c: any) => c.type === 'PHONE')?.rawValue || null;
        const emailVal = leadData?.contacts?.find((c: any) => c.type === 'EMAIL')?.rawValue || null;

        await salesMissionService.ingestInboundLead(
          targetMission.id,
          {
            provider: 'tiktok-lead-gen',
            externalLeadId: leadId,
            businessName,
            phone: phoneVal,
            email: emailVal,
            notes: leadData?.sourceData?.notes || `Inbound submission from TikTok Lead Gen campaign`,
            metadata: {
              advertiserId,
              leadId,
              ...(leadData?.sourceData || {})
            }
          },
          {
            organizationId: matchedConfig.organizationId,
            userId: 'system-tiktok-webhook'
          }
        );

        res.status(200).json({ success: true, processed: 1 });
      } catch (err: any) {
        next(err);
      }
    }
  );

  return router;
}

export const metaLeadAdsWebhookRouter = createMetaLeadAdsWebhookRouter();
export const tiktokLeadGenWebhookRouter = createTikTokLeadGenWebhookRouter();

import express, { Express, Request, Response, NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { env } from './config/env.js';
import { requestIdMiddleware } from './middleware/request-id.js';
import { httpLogger } from './middleware/logger.js';
import { originGuard } from './middleware/origin-guard.js';
import { errorHandler } from './middleware/error-handler.js';
import { NotFoundError } from './lib/errors.js';
import { authRouter } from './routes/auth.routes.js';
import { userRouter } from './routes/user.routes.js';
import { healthRouter } from './routes/health.routes.js';
import { businessSearchRouter } from './routes/business-search.routes.js';
import { teamRouter } from './routes/team.routes.js';
import { dashboardRouter } from './routes/dashboard.routes.js';
import { leadRouter } from './routes/lead.routes.js';
import { demoRouter } from './routes/demo.routes.js';
import { demoLibraryRouter } from './routes/demo-library.routes.js';
import { emailCampaignRouter } from './routes/email-campaign.routes.js';
import { campaignRouter } from './routes/campaign.routes.js';
import { emailSenderRouter } from './routes/email-sender.routes.js';
import { contactListRouter } from './routes/contact-list.routes.js';
import { datasourceSettingsRouter } from './routes/datasource-settings.routes.js';
import { metaWhatsAppWebhookRouter } from './routes/meta-webhook.routes.js';
import { resendEmailWebhookRouter } from './routes/resend-webhook.routes.js';
import { metaLeadAdsWebhookRouter, tiktokLeadGenWebhookRouter } from './routes/social-lead-webhook.routes.js';
import { locationRouter } from './routes/location.routes.js';
import { aiSettingsRouter } from './routes/ai-settings.routes.js';
import { aiRouter } from './routes/ai.routes.js';
import { unsubscribeRouter } from './routes/unsubscribe.routes.js';
import { sesWebhookRouter } from './routes/ses-webhook.routes.js';
import { campaignClickRouter } from './routes/campaign-click.routes.js';
import { campaignFileRouter, campaignOpenRouter } from './routes/campaign-tracking.routes.js';
import { campaignReplyRouter } from './routes/campaign-reply.routes.js';
import { productRouter } from './routes/product.routes.js';
import { salesMissionRouter } from './routes/sales-mission.routes.js';

export function createApp(): Express {
  const app = express();

  // Reverse proxy awareness (nginx on the VPS). Without this, req.ip is the
  // proxy address for every visitor, which breaks per-IP rate limiting.
  if (env.TRUST_PROXY !== undefined) {
    app.set('trust proxy', env.TRUST_PROXY);
  }

  // 1. Production-safe security headers
  app.use(
    helmet({
      contentSecurityPolicy: false, // API responses are JSON; web application CSP managed by Next.js
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      hsts: env.NODE_ENV === 'production' ? { maxAge: 31536000, includeSubDomains: true } : false
    })
  );

  // 2. CORS & Cookie parsing
  app.use(
    cors({
      origin: env.APP_BASE_URL,
      credentials: true
    })
  );
  app.use(cookieParser());

  // 3. State-changing Origin / Referer Guard (protects cookie sessions; exempts webhooks)
  app.use(originGuard);

  // Request ID & Structured Logging
  app.use(requestIdMiddleware);
  app.use(httpLogger);

  // Dedicated Webhook routes (provider-specific routes with dedicated raw-body parsing)
  app.use('/api/v1/webhooks/meta/whatsapp', metaWhatsAppWebhookRouter);
  app.use('/api/v1/webhooks/resend/email', resendEmailWebhookRouter);
  app.use('/api/v1/webhooks/ses', sesWebhookRouter);
  app.use('/api/v1/webhooks/meta/leads', metaLeadAdsWebhookRouter);
  app.use('/api/v1/webhooks/tiktok/leads', tiktokLeadGenWebhookRouter);

  // Application body parsing (normal JSON parser for application routes, WITHOUT rawBody attachment)
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true }));

  // Health check routes
  app.use('/health', healthRouter);
  app.use('/api/v1/health', healthRouter);

  // API v1 module routes
  app.use('/api/v1/auth', authRouter);
  app.use('/api/v1/users', userRouter);
  app.use('/api/v1/team', teamRouter);
  app.use('/api/v1/dashboard', dashboardRouter);
  app.use('/api/v1/products', productRouter);
  app.use('/api/v1/sales-missions', salesMissionRouter);
  app.use('/api/v1/business-search', businessSearchRouter);
  app.use('/api/v1/leads', leadRouter);
  app.use('/api/v1/demos', demoRouter);
  app.use('/api/v1/demo-library', demoLibraryRouter);
  app.use('/api/v1/campaigns', campaignRouter);
  app.use('/api/v1/email-campaigns', emailCampaignRouter);
  app.use('/api/v1/email-senders', emailSenderRouter);
  app.use('/api/v1/contact-lists', contactListRouter);
  app.use('/api/v1/campaign-replies', campaignReplyRouter);
  app.use('/api/v1/settings/data-sources', datasourceSettingsRouter);
  app.use('/api/v1/settings/ai-models', aiSettingsRouter);
  app.use('/api/v1/locations', locationRouter);
  app.use('/api/v1/ai', aiRouter);
  app.use('/api/v1/unsubscribe', unsubscribeRouter);
  app.use('/api/v1/c', campaignClickRouter);
  app.use('/api/v1/o', campaignOpenRouter);
  app.use('/api/v1/f', campaignFileRouter);


  // 404 handler
  app.use((req: Request, _res: Response, next: NextFunction) => {
    next(new NotFoundError(`Route ${req.method} ${req.path} not found`));
  });

  // Centralized Error Handler
  app.use(errorHandler);

  return app;
}

export const app = createApp();

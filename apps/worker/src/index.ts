import Redis from 'ioredis';
import { REDIS_URL, REDIS_PREFIX } from './config/redis.js';
import { logger } from './config/logger.js';
import { maintenanceWorker, createMaintenanceWorker } from './workers/maintenance.worker.js';
import {
  maintenanceQueue,
  createMaintenanceQueue,
  MAINTENANCE_QUEUE_NAME,
  enqueueMaintenanceHealthJob
} from './queues/maintenance.queue.js';

import {
  outreachDeliveryQueue,
  createOutreachDeliveryQueue,
  OUTREACH_DELIVERY_QUEUE_NAME,
  enqueueOutreachDeliveryJob
} from './queues/outreach-delivery.queue.js';
import {
  outreachDeliveryWorker,
  createOutreachDeliveryWorker
} from './workers/outreach-delivery.worker.js';
import { startSmtpBouncePoller } from './workers/smtp-bounce-poller.js';
import {
  createCampaignEnqueue,
  createCampaignTick,
  createCampaignSendQueue,
  createCampaignSendWorker,
  resolveCampaignEmailProvider,
  startCampaignSchedulerLoop
} from './workers/campaign-send.worker.js';
import { CampaignAnswerSender, CampaignMessageSender, CampaignScheduler, EmailSenderTester, deriveCampaignClickSecret, isPublicUrl, sesMessageIdDomain } from '@leadmate/core';
import { startSenderHeartbeat, waitForRedis } from './config/sender-heartbeat.js';
import { workerEnv } from './config/env.js';
import { createRedisConnection } from './config/redis.js';

export {
  createMaintenanceQueue,
  createMaintenanceWorker,
  MAINTENANCE_QUEUE_NAME,
  maintenanceWorker,
  maintenanceQueue,
  enqueueMaintenanceHealthJob,
  outreachDeliveryQueue,
  createOutreachDeliveryQueue,
  OUTREACH_DELIVERY_QUEUE_NAME,
  enqueueOutreachDeliveryJob,
  outreachDeliveryWorker,
  createOutreachDeliveryWorker
};

async function startWorker() {
  logger.info({ prefix: REDIS_PREFIX }, 'Starting LeadMate Worker service...');

  // Nothing can be sent without Redis: say so clearly and start as soon as it answers.
  await waitForRedis({
    ping: async () => {
      const probe = new Redis(REDIS_URL, { maxRetriesPerRequest: null, connectTimeout: 5000, retryStrategy: () => null });
      probe.on('error', () => undefined); // ping() rejects with the reason.
      try {
        await probe.ping();
      } finally {
        probe.disconnect();
      }
    },
    onUnavailable: (err, attempt) => {
      if (attempt === 1 || attempt % 12 === 0) {
        logger.error({ error: err.message, attempt }, 'Redis is not reachable: NO EMAIL IS SENT until it is started. Trying again every 5 seconds.');
      }
    }
  });
  logger.info('Redis connectivity verified at startup');

  logger.info(
    { workerPid: process.pid, queues: ['maintenance', 'outreach-delivery'] },
    'LeadMate Worker is running and ready to process jobs'
  );

  let stopBouncePoller: (() => void) | null = null;
  if (workerEnv.OUTREACH_EMAIL_PROVIDER === 'smtp' && workerEnv.IMAP_HOST) {
    const fromDomain = (workerEnv.SMTP_FROM_EMAIL ?? '').split('@')[1] ?? '';
    stopBouncePoller = startSmtpBouncePoller({
      imap: {
        host: workerEnv.IMAP_HOST,
        port: workerEnv.IMAP_PORT,
        user: workerEnv.IMAP_USER || workerEnv.SMTP_USER || '',
        pass: workerEnv.IMAP_PASS || workerEnv.SMTP_PASS || '',
        mailbox: workerEnv.IMAP_MAILBOX
      },
      ownDomain: fromDomain,
      intervalMs: workerEnv.IMAP_POLL_INTERVAL_MS,
      redis: createRedisConnection({ name: 'smtp-bounce-poller' }),
      lockKey: `${REDIS_PREFIX}:smtp-bounce-poller:lock`
    });
    logger.info({ intervalMs: workerEnv.IMAP_POLL_INTERVAL_MS }, 'SMTP bounce poller started (read-only IMAP)');
  }

  let stopCampaignScheduler: (() => void) | null = null;
  let campaignSendWorker: ReturnType<typeof createCampaignSendWorker> | null = null;
  let campaignSendQueue: ReturnType<typeof createCampaignSendQueue> | null = null;
  if (workerEnv.CAMPAIGN_SENDING_ENABLED) {
    const fromEmail =
      (workerEnv.OUTREACH_EMAIL_PROVIDER === 'smtp' ? workerEnv.SMTP_FROM_EMAIL : undefined) ??
      (workerEnv.OUTREACH_EMAIL_PROVIDER === 'resend' ? workerEnv.RESEND_FROM_EMAIL : undefined) ??
      'mock-sender@leadmate.local';
    const emailProvider = resolveCampaignEmailProvider();
    const trackingUrl = isPublicUrl(workerEnv.PUBLIC_API_URL) ? workerEnv.PUBLIC_API_URL : null;
    if (!trackingUrl) logger.warn('PUBLIC_API_URL is not a public address: links are sent as written; clicks, opens and PDF views are not counted, and campaigns with a PDF link cannot be sent.');
    campaignSendQueue = createCampaignSendQueue();
    campaignSendWorker = createCampaignSendWorker({
      sender: new CampaignMessageSender({
        provider: emailProvider,
        sesMessageIdDomain: sesMessageIdDomain(workerEnv.SMTP_HOST),
        ...(trackingUrl && workerEnv.UNSUBSCRIBE_TOKEN_SECRET && workerEnv.UNSUBSCRIBE_TOKEN_SECRET.length >= 32
          ? {
              linkTracking: {
                baseUrl: trackingUrl,
                secret: deriveCampaignClickSecret(workerEnv.UNSUBSCRIBE_TOKEN_SECRET)
              }
            }
          : {})
      }),
      ratePerSecond: workerEnv.CAMPAIGN_SEND_RATE_PER_SECOND
    });
    stopCampaignScheduler = startCampaignSchedulerLoop({
      scheduler: createCampaignTick(
        new CampaignAnswerSender({ provider: emailProvider }),
        new CampaignScheduler({
          fromEmail,
          mailboxDailyLimit: workerEnv.SMTP_DAILY_LIMIT,
          enqueue: createCampaignEnqueue(campaignSendQueue)
        }),
        new EmailSenderTester({ provider: emailProvider })
      ),
      redis: createRedisConnection({ name: 'campaign-scheduler' }),
      lockKey: `${REDIS_PREFIX}:campaign-scheduler:lock`,
      intervalMs: workerEnv.CAMPAIGN_SCHEDULER_INTERVAL_MS
    });
    logger.info(
      { provider: workerEnv.OUTREACH_EMAIL_PROVIDER, ratePerSecond: workerEnv.CAMPAIGN_SEND_RATE_PER_SECOND, mailboxDailyLimit: workerEnv.SMTP_DAILY_LIMIT },
      'Campaign sending is on (approved, started campaigns only)'
    );
  } else {
    logger.info('Campaign sending is off (CAMPAIGN_SENDING_ENABLED is not true)');
  }

  const stopHeartbeat = startSenderHeartbeat({
    redis: createRedisConnection({ name: 'sender-heartbeat' }),
    prefix: REDIS_PREFIX,
    sendingEnabled: workerEnv.CAMPAIGN_SENDING_ENABLED
  });

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down worker gracefully...');
    try {
      stopHeartbeat();
      stopBouncePoller?.();
      stopCampaignScheduler?.();
      await campaignSendWorker?.close();
      await campaignSendQueue?.close();
      await maintenanceWorker.close();
      await maintenanceQueue.close();
      await outreachDeliveryWorker.close();
      await outreachDeliveryQueue.close();
      logger.info('Worker and queues closed successfully.');
      process.exit(0);
    } catch (err) {
      logger.error({ error: (err as Error).message }, 'Error during worker shutdown');
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

// Start worker only when executed directly as the entry script (src/index.ts via tsx,
// or a compiled dist/index.js) — not when imported by tests or other modules.
const entryScript = process.argv[1] ?? '';
const isMain = /[\\/](src|dist)[\\/]index\.(ts|js)$/.test(entryScript);
if (isMain) {
  startWorker().catch((err) => {
    logger.fatal({ error: err.message }, 'Failed to start LeadMate Worker');
    process.exit(1);
  });
}

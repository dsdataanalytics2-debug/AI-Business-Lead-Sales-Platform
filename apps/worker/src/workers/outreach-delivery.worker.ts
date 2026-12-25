import { Worker, Job, DelayedError } from 'bullmq';
import {
  OUTREACH_DELIVERY_QUEUE_NAME,
  BullMQOutreachDeliveryQueue
} from '@leadmate/queues';
import {
  WorkerDeliveryExecutor,
  OutreachRequestedRaceError,
  type WorkerDeliveryExecutionResult
} from '@leadmate/core';
import { createRedisConnection, REDIS_PREFIX } from '../config/redis.js';
import { logger } from '../config/logger.js';
import type { OutreachDeliveryJobData } from '../queues/outreach-delivery.queue.js';

export { DelayedError };

export interface OutreachDeliveryWorkerOptions {
  executor?: WorkerDeliveryExecutor;
  connection?: ReturnType<typeof createRedisConnection>;
  concurrency?: number;
}

export function createOutreachDeliveryProcessor(
  executor: WorkerDeliveryExecutor
) {
  return async (
    job: Job<OutreachDeliveryJobData, WorkerDeliveryExecutionResult>,
    token?: string
  ): Promise<WorkerDeliveryExecutionResult> => {
    const { deliveryId } = job.data;
    logger.info(
      { jobId: job.id, deliveryId, attempt: job.attemptsMade + 1 },
      'Processing outreach delivery job'
    );

    if (!deliveryId || typeof deliveryId !== 'string') {
      logger.error({ jobId: job.id }, 'Job payload missing valid deliveryId');
      throw new Error('Invalid job payload: deliveryId is required');
    }

    try {
      // Delegate to domain delivery executor
      const result = await executor.executeDelivery(deliveryId);

      logger.info(
        {
          jobId: job.id,
          deliveryId: result.deliveryId,
          status: result.status,
          ok: result.ok,
          skipped: result.skipped,
          ambiguous: result.ambiguous
        },
        'Outreach delivery job finished'
      );

      return result;
    } catch (err: unknown) {
      if (err instanceof OutreachRequestedRaceError) {
        logger.warn(
          { jobId: job.id, deliveryId },
          'Outreach delivery is still in REQUESTED status; delaying job without consuming transport attempt budget'
        );
        if (typeof job.moveToDelayed === 'function') {
          if (!token) {
            throw new Error(
              'Active job lock token is required to safely move job to delayed synchronization'
            );
          }
          await job.moveToDelayed(Date.now() + 1000, token);
          throw new DelayedError();
        }
      }
      throw err;
    }
  };
}

import { workerEnv } from '../config/env.js';
import { createNodemailerTransport, createRedisDailyQuota } from '../providers/smtp-transport.js';
import {
  createDefaultOutreachDeliveryProviderRegistry,
  type OutreachDeliveryProviderRegistry
} from '@leadmate/core';

export function createWorkerProviderRegistry(): OutreachDeliveryProviderRegistry | undefined {
  const isMeta = workerEnv.OUTREACH_WHATSAPP_PROVIDER === 'meta';
  const isResend = workerEnv.OUTREACH_EMAIL_PROVIDER === 'resend';
  const isSmtp = workerEnv.OUTREACH_EMAIL_PROVIDER === 'smtp';

  if (!isMeta && !isResend && !isSmtp) {
    return undefined;
  }

  return createDefaultOutreachDeliveryProviderRegistry({
    ...(isMeta
      ? {
          metaWhatsAppOptions: {
            config: {
              accessToken: workerEnv.META_WHATSAPP_ACCESS_TOKEN!,
              phoneNumberId: workerEnv.META_WHATSAPP_PHONE_NUMBER_ID!,
              apiVersion: workerEnv.META_WHATSAPP_API_VERSION,
              baseUrl: workerEnv.META_WHATSAPP_BASE_URL,
              timeoutMs: workerEnv.META_WHATSAPP_TIMEOUT_MS
            }
          }
        }
      : {}),
    ...(isResend
      ? {
          resendEmailOptions: {
            config: {
              apiKey: workerEnv.RESEND_API_KEY!,
              fromEmail: workerEnv.RESEND_FROM_EMAIL!,
              fromName: workerEnv.RESEND_FROM_NAME,
              baseUrl: workerEnv.RESEND_API_BASE_URL,
              timeoutMs: workerEnv.RESEND_TIMEOUT_MS
            }
          }
        }
      : {}),
    ...(isSmtp
      ? {
          smtpEmailOptions: {
            config: {
              fromEmail: workerEnv.SMTP_FROM_EMAIL!,
              fromName: workerEnv.SMTP_FROM_NAME,
              replyTo: workerEnv.SMTP_REPLY_TO,
              footerText: workerEnv.EMAIL_FOOTER_TEXT!,
              unsubscribeBaseUrl: workerEnv.PUBLIC_API_URL!,
              unsubscribeSecret: workerEnv.UNSUBSCRIBE_TOKEN_SECRET!,
              ...(workerEnv.SES_CONFIGURATION_SET ? { sesConfigurationSet: workerEnv.SES_CONFIGURATION_SET } : {})
            },
            transport: createNodemailerTransport({
              host: workerEnv.SMTP_HOST!,
              port: workerEnv.SMTP_PORT,
              secure: workerEnv.SMTP_SECURE,
              user: workerEnv.SMTP_USER!,
              pass: workerEnv.SMTP_PASS!,
              timeoutMs: workerEnv.SMTP_TIMEOUT_MS
            }),
            consumeDailyQuota: createRedisDailyQuota(
              createRedisConnection({ name: 'smtp-daily-quota' }),
              workerEnv.SMTP_FROM_EMAIL!,
              workerEnv.SMTP_DAILY_LIMIT,
              REDIS_PREFIX
            )
          }
        }
      : {})
  });
}

export function createOutreachDeliveryWorker(
  options: OutreachDeliveryWorkerOptions = {}
): Worker<OutreachDeliveryJobData, WorkerDeliveryExecutionResult> {
  const connection =
    options.connection ?? createRedisConnection({ name: 'outreach-delivery-worker' });
  const executor =
    options.executor ??
    new WorkerDeliveryExecutor({
      providerRegistry: createWorkerProviderRegistry()
    });
  const processor = createOutreachDeliveryProcessor(executor);

  const worker = new Worker<OutreachDeliveryJobData, WorkerDeliveryExecutionResult>(
    OUTREACH_DELIVERY_QUEUE_NAME,
    processor,
    {
      connection,
      prefix: REDIS_PREFIX,
      concurrency: options.concurrency ?? 5
    }
  );

  worker.on('completed', (job: Job) => {
    logger.info({ jobId: job.id, deliveryId: job.data.deliveryId }, 'Outreach delivery job completed');
  });

  worker.on('failed', (job: Job | undefined, err: Error) => {
    logger.warn(
      {
        jobId: job?.id,
        deliveryId: job?.data?.deliveryId,
        error: err.message,
        attemptsMade: job?.attemptsMade
      },
      'Outreach delivery job failed'
    );
  });

  worker.on('error', (err: Error) => {
    logger.error({ error: err.message }, 'Outreach delivery worker unexpected error');
  });

  return worker;
}

export const outreachDeliveryWorker = createOutreachDeliveryWorker();

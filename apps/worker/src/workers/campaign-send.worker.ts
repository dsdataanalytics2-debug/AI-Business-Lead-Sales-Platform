/**
 * M10 step C: campaign sending in the worker.
 *
 * - `campaign-send` queue: one job per EmailCampaignMessage, processed one at
 *   a time and rate limited (CAMPAIGN_SEND_RATE_PER_SECOND). The job only
 *   carries the message id; the sender re-checks everything before sending.
 *   Jobs are not retried by BullMQ: the sender decides retries itself.
 * - Scheduler loop: every CAMPAIGN_SCHEDULER_INTERVAL_MS, under a Redis lock so
 *   two worker processes never schedule at the same time.
 *
 * Nothing starts unless CAMPAIGN_SENDING_ENABLED=true (see index.ts).
 */
import { Queue, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { OutreachChannel } from '@leadmate/shared';
import {
  CampaignMessageSender,
  type CampaignAnswerSender,
  CampaignScheduler,
  type EmailSenderTester,
  createDefaultOutreachDeliveryProviderRegistry,
  type CampaignSendResult,
  type OutreachDeliveryProvider
} from '@leadmate/core';
import { createRedisConnection, REDIS_PREFIX } from '../config/redis.js';
import { logger } from '../config/logger.js';
import { createWorkerProviderRegistry } from './outreach-delivery.worker.js';

export const CAMPAIGN_SEND_QUEUE_NAME = 'campaign-send';

export interface CampaignSendJobData {
  messageId: string;
}

export function createCampaignSendQueue(connection: Redis = createRedisConnection({ name: 'campaign-send-queue' })) {
  return new Queue<CampaignSendJobData, CampaignSendResult>(CAMPAIGN_SEND_QUEUE_NAME, {
    connection,
    prefix: REDIS_PREFIX,
    defaultJobOptions: { attempts: 1, removeOnComplete: { count: 1000 }, removeOnFail: { count: 1000 } }
  });
}

/** Job id is unique per message and attempt, so a retry is a new job and a duplicate add is ignored. */
export function campaignSendJobId(messageId: string, attempt: number): string {
  return `campaign-${messageId}-${attempt}`;
}

export function createCampaignEnqueue(queue: Pick<Queue<CampaignSendJobData>, 'add'>) {
  return async (messageId: string, attempt: number): Promise<void> => {
    await queue.add('CAMPAIGN_SEND', { messageId }, { jobId: campaignSendJobId(messageId, attempt) });
  };
}

/** The configured email provider (SMTP/SES or Resend), else the mock. */
export function resolveCampaignEmailProvider(): OutreachDeliveryProvider {
  const registry = createWorkerProviderRegistry() ?? createDefaultOutreachDeliveryProviderRegistry();
  return registry.getProvider(OutreachChannel.EMAIL);
}

export function createCampaignSendProcessor(sender: Pick<CampaignMessageSender, 'send'>) {
  return async (job: Job<CampaignSendJobData, CampaignSendResult>): Promise<CampaignSendResult> => {
    const { messageId } = job.data ?? ({} as CampaignSendJobData);
    if (!messageId || typeof messageId !== 'string') throw new Error('Invalid job payload: messageId is required');
    const result = await sender.send(messageId);
    logger.info({ jobId: job.id, messageId, outcome: result.outcome, reason: result.reason }, 'Campaign email job finished');
    return result;
  };
}

export function createCampaignSendWorker(options: {
  sender: Pick<CampaignMessageSender, 'send'>;
  ratePerSecond: number;
  connection?: Redis;
}): Worker<CampaignSendJobData, CampaignSendResult> {
  const worker = new Worker<CampaignSendJobData, CampaignSendResult>(
    CAMPAIGN_SEND_QUEUE_NAME,
    createCampaignSendProcessor(options.sender),
    {
      connection: options.connection ?? createRedisConnection({ name: 'campaign-send-worker' }),
      prefix: REDIS_PREFIX,
      concurrency: 1,
      limiter: { max: options.ratePerSecond, duration: 1000 }
    }
  );
  worker.on('failed', (job, err) => {
    logger.warn({ jobId: job?.id, messageId: job?.data?.messageId, error: err.message }, 'Campaign email job failed');
  });
  worker.on('error', (err) => logger.error({ error: err.message }, 'Campaign send worker error'));
  return worker;
}

/**
 * One tick: first the answers people approved (step E), then test emails of new
 * sending addresses, then the campaign schedule. A problem with the first two
 * never stops the campaigns.
 */
export function createCampaignTick(
  answers: Pick<CampaignAnswerSender, 'tick'>,
  scheduler: Pick<CampaignScheduler, 'tick'>,
  senderTests?: Pick<EmailSenderTester, 'tick'>
): Pick<CampaignScheduler, 'tick'> {
  return {
    async tick() {
      try {
        const done = await answers.tick();
        if (done.sent || done.failed || done.retry) logger.info(done, 'Approved answers processed');
      } catch (err) {
        logger.error({ error: (err as Error).message }, 'Sending approved answers failed');
      }
      try {
        const tests = await senderTests?.tick();
        if (tests?.sent || tests?.failed) logger.info(tests, 'Test emails of sending addresses processed');
      } catch (err) {
        logger.error({ error: (err as Error).message }, 'Testing sending addresses failed');
      }
      return scheduler.tick();
    }
  };
}

/** Runs the scheduler on an interval; one process at a time (Redis lock). Returns a stop function. */
export function startCampaignSchedulerLoop(options: {
  scheduler: Pick<CampaignScheduler, 'tick'>;
  redis: Pick<Redis, 'set' | 'del'>;
  lockKey: string;
  intervalMs: number;
}): () => void {
  let stopped = false;
  let running = false;
  const runOnce = async () => {
    if (stopped || running) return;
    running = true;
    const ttl = Math.max(30, Math.ceil((options.intervalMs * 2) / 1000));
    const acquired = await options.redis.set(options.lockKey, String(process.pid), 'EX', ttl, 'NX').catch(() => null);
    try {
      if (acquired !== 'OK') return;
      const summary = await options.scheduler.tick();
      if (summary.queued || summary.requeued || summary.interrupted || summary.completedCampaigns) {
        logger.info(summary, 'Campaign scheduler tick');
      }
    } catch (err) {
      logger.error({ error: (err as Error).message }, 'Campaign scheduler tick failed');
    } finally {
      if (acquired === 'OK') await options.redis.del(options.lockKey).catch(() => undefined);
      running = false;
    }
  };
  const timer = setInterval(() => void runOnce(), options.intervalMs);
  void runOnce();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

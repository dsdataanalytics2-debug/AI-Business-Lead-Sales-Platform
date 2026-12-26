/** Is the worker that sends campaign emails running? Read from its heartbeat in Redis. */
import Redis from 'ioredis';
import { SENDER_HEARTBEAT, type CampaignSenderStatus } from '@leadmate/shared';
import { env } from '../config/env.js';

const READ_TIMEOUT_MS = 2000;
let client: Redis | null = null;

/** Own connection that keeps reconnecting: the warning must go away by itself once Redis is back. */
async function readHeartbeat(): Promise<string | null> {
  if (!client) {
    client = new Redis(env.REDIS_URL, { connectTimeout: READ_TIMEOUT_MS, maxRetriesPerRequest: null, retryStrategy: (n) => Math.min(n * 500, 5000) });
    client.on('error', () => undefined); // Reported through the status.
  }
  const redis = client;
  let timer: NodeJS.Timeout | undefined;
  try {
    if (redis.status !== 'ready') {
      await Promise.race([
        new Promise<void>((resolve) => redis.once('ready', resolve)),
        new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('Redis is not reachable')), READ_TIMEOUT_MS)))
      ]);
    }
    return await redis.get(`${env.REDIS_KEY_PREFIX}:${SENDER_HEARTBEAT.KEY}`);
  } finally {
    clearTimeout(timer);
  }
}

export async function getCampaignSenderStatus(read: () => Promise<string | null> = readHeartbeat): Promise<CampaignSenderStatus> {
  try {
    const value = await read();
    if (value === 'ON') return 'RUNNING';
    return value === 'OFF' ? 'SWITCHED_OFF' : 'SENDER_DOWN';
  } catch {
    return 'REDIS_DOWN';
  }
}

export async function closeCampaignSenderStatus(): Promise<void> {
  client?.disconnect();
  client = null;
}

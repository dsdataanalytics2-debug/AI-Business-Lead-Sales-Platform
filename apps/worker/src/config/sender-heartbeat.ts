/** Tells the app that the process that sends campaign emails is alive, and whether sending is switched on. */
import type { Redis } from 'ioredis';
import { SENDER_HEARTBEAT, type SenderHeartbeatValue } from '@leadmate/shared';

export function startSenderHeartbeat(options: {
  redis: Pick<Redis, 'set'>;
  prefix: string;
  sendingEnabled: boolean;
  intervalMs?: number;
}): () => void {
  const value: SenderHeartbeatValue = options.sendingEnabled ? 'ON' : 'OFF';
  const beat = () =>
    void options.redis.set(`${options.prefix}:${SENDER_HEARTBEAT.KEY}`, value, 'EX', SENDER_HEARTBEAT.TTL_SECONDS).catch(() => undefined);
  beat();
  const timer = setInterval(beat, options.intervalMs ?? SENDER_HEARTBEAT.INTERVAL_MS);
  return () => clearInterval(timer);
}

/** Resolves when Redis answers. A machine that starts Redis later than this process needs no manual restart. */
export async function waitForRedis(options: {
  ping: () => Promise<void>;
  onUnavailable: (error: Error, attempt: number) => void;
  retryMs?: number;
}): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await options.ping();
      return;
    } catch (err) {
      options.onUnavailable(err as Error, attempt);
      await new Promise((resolve) => setTimeout(resolve, options.retryMs ?? 5000));
    }
  }
}

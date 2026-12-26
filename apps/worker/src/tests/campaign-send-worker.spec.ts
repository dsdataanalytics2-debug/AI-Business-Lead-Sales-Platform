import { describe, it, expect, afterAll } from 'vitest';
import {
  campaignSendJobId,
  createCampaignEnqueue,
  createCampaignSendProcessor,
  startCampaignSchedulerLoop,
  createCampaignTick
} from '../workers/campaign-send.worker.js';
import { isPublicUrl } from '../config/public-url.js';
import { startSenderHeartbeat, waitForRedis } from '../config/sender-heartbeat.js';
import { outreachDeliveryWorker } from '../workers/outreach-delivery.worker.js';

afterAll(async () => {
  // Importing the module above starts the outreach worker; close it so the test exits cleanly.
  await outreachDeliveryWorker.close();
});

describe('campaign send worker (M10 step C)', () => {
  it('gives each try of a message its own job id', async () => {
    const added: any[] = [];
    const enqueue = createCampaignEnqueue({ add: async (...args: any[]) => void added.push(args) } as any);
    await enqueue('m-1', 0);
    await enqueue('m-1', 2);
    expect(added).toEqual([
      ['CAMPAIGN_SEND', { messageId: 'm-1' }, { jobId: 'campaign-m-1-0' }],
      ['CAMPAIGN_SEND', { messageId: 'm-1' }, { jobId: 'campaign-m-1-2' }]
    ]);
    expect(campaignSendJobId('abc', 1)).toBe('campaign-abc-1');
  });

  it('hands only the message id to the sender and refuses a bad payload', async () => {
    const calls: string[] = [];
    const processor = createCampaignSendProcessor({
      send: async (id: string) => {
        calls.push(id);
        return { messageId: id, outcome: 'SENT' as const };
      }
    });
    expect(await processor({ id: 'j1', data: { messageId: 'm-9' } } as any)).toEqual({ messageId: 'm-9', outcome: 'SENT' });
    await expect(processor({ id: 'j2', data: {} } as any)).rejects.toThrow(/messageId/);
    expect(calls).toEqual(['m-9']);
  });

  it('runs the scheduler only while it holds the lock', async () => {
    let ticks = 0;
    const scheduler = {
      tick: async () => {
        ticks++;
        return { queued: 0, requeued: 0, interrupted: 0, completedCampaigns: 0, mailboxCap: 50, mailboxUsedToday: 0 };
      }
    };
    const released: string[] = [];
    const locked = startCampaignSchedulerLoop({
      scheduler,
      redis: { set: async () => null, del: async (k: string) => (released.push(k), 1) } as any,
      lockKey: 'lock',
      intervalMs: 60_000
    });
    await new Promise((r) => setTimeout(r, 20));
    locked();
    expect(ticks).toBe(0);
    expect(released).toEqual([]);

    const free = startCampaignSchedulerLoop({
      scheduler,
      redis: { set: async () => 'OK', del: async (k: string) => (released.push(k), 1) } as any,
      lockKey: 'lock',
      intervalMs: 60_000
    });
    await new Promise((r) => setTimeout(r, 20));
    free();
    expect(ticks).toBe(1);
    expect(released).toEqual(['lock']);
  });

  it('tracks links only through an address customers can open', () => {
    for (const url of ['https://app.zerox.example', 'http://191.215.55.212:4000', 'https://10.example.com']) expect(isPublicUrl(url)).toBe(true);
    for (const url of [undefined, '', 'nonsense', 'ftp://a.example', 'http://localhost:4000', 'http://127.0.0.1:4000', 'http://192.168.0.5', 'http://172.20.1.1', 'http://10.0.0.2', 'http://[::1]:4000', 'http://pc.local']) {
      expect(isPublicUrl(url)).toBe(false);
    }
  });

  it('waits for Redis instead of stopping, and reports every failed try', async () => {
    let tries = 0;
    const failed: number[] = [];
    await waitForRedis({ ping: async () => { if (++tries < 3) throw new Error('refused'); }, onUnavailable: (_e, n) => failed.push(n), retryMs: 1 });
    expect(failed).toEqual([1, 2]);
  });

  it('writes a heartbeat that expires by itself, also when sending is off', async () => {
    const calls: unknown[][] = [];
    const redis = { set: async (...args: unknown[]) => (calls.push(args), 'OK') } as any;
    startSenderHeartbeat({ redis, prefix: 'p', sendingEnabled: true })();
    startSenderHeartbeat({ redis, prefix: 'p', sendingEnabled: false })();
    expect(calls).toEqual([['p:campaign-sender:heartbeat', 'ON', 'EX', 45], ['p:campaign-sender:heartbeat', 'OFF', 'EX', 45]]);
    const broken = startSenderHeartbeat({ redis: { set: async () => Promise.reject(new Error('down')) } as any, prefix: 'p', sendingEnabled: true });
    await new Promise((r) => setTimeout(r, 5));
    broken();
  });

  it('sends approved answers before scheduling, and an answer problem never stops the campaigns (step E)', async () => {
    const order: string[] = [];
    const summary = { queued: 1, requeued: 0, interrupted: 0, completedCampaigns: 0, mailboxCap: 50, mailboxUsedToday: 0 };
    const scheduler = { tick: async () => (order.push('campaigns'), summary) };
    const answers = { tick: async () => (order.push('answers'), { sent: 1, failed: 0, retry: 0 }) };
    expect(await createCampaignTick(answers, scheduler).tick()).toBe(summary);
    expect(order).toEqual(['answers', 'campaigns']);
    const broken = { tick: async () => Promise.reject(new Error('db down')) };
    expect(await createCampaignTick(broken, scheduler).tick()).toBe(summary);
  });
});

import { describe, it, expect, afterAll } from 'vitest';
import {
  campaignSendJobId,
  createCampaignEnqueue,
  createCampaignSendProcessor,
  startCampaignSchedulerLoop,
  createCampaignTick
} from '../workers/campaign-send.worker.js';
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

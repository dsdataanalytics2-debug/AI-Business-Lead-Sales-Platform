import { describe, it, expect } from 'vitest';
import { runBulk, isBulkSelectable, BULK_SAVE_MAX } from '../lib/bulk-save.js';

describe('Bulk Save to CRM', () => {
  it('only offers buyers that are not saved and not suppressed', () => {
    expect(isBulkSelectable({ id: 'a', status: 'POTENTIAL' }, 'SAVED_TO_CRM')).toBe(true);
    expect(isBulkSelectable({ id: 'b', status: 'SAVED_TO_CRM' }, 'SAVED_TO_CRM')).toBe(false);
    expect(isBulkSelectable({ id: 'c', status: 'POTENTIAL', isSuppressed: true }, 'SAVED_TO_CRM')).toBe(false);
    expect(BULK_SAVE_MAX).toBe(50);
  });

  it('runs every item, keeps order, and reports failures without stopping', async () => {
    const progress: number[] = [];
    const results = await runBulk(
      ['a', 'b', 'c', 'd'],
      async (id) => {
        await new Promise((r) => setTimeout(r, id === 'a' ? 5 : 1));
        if (id === 'c') throw new Error('Business not found');
      },
      { onProgress: (done) => progress.push(done) }
    );
    expect(results).toEqual([
      { id: 'a', ok: true },
      { id: 'b', ok: true },
      { id: 'c', ok: false, error: 'Business not found' },
      { id: 'd', ok: true }
    ]);
    expect(progress).toEqual([1, 2, 3, 4]);
  });

  it('never runs more than the concurrency limit at once', async () => {
    let running = 0;
    let peak = 0;
    await runBulk(
      Array.from({ length: 7 }, (_, i) => `id${i}`),
      async () => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, 2));
        running -= 1;
      },
      { concurrency: 2 }
    );
    expect(peak).toBe(2);
  });

  it('handles an empty selection', async () => {
    expect(await runBulk([], async () => undefined)).toEqual([]);
  });
});

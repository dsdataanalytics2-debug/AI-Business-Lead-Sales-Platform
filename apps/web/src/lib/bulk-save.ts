/**
 * Bulk "Save to CRM" for Buyer Mission buyers.
 *
 * Runs the existing one-buyer save request for each selected buyer, a few at a
 * time, so every HTTP request stays short (each save may call the data source
 * once). It only creates or merges CRM leads; nothing is sent to anyone.
 */

export const BULK_SAVE_MAX = 50;
export const BULK_SAVE_CONCURRENCY = 2;

export interface BulkItemResult {
  id: string;
  ok: boolean;
  error?: string;
}

export interface BulkSelectableBuyer {
  id: string;
  status: string;
  isSuppressed?: boolean | null;
}

/** A buyer can be picked for bulk save when it is not saved yet and not on the suppression list. */
export function isBulkSelectable(buyer: BulkSelectableBuyer, savedStatus: string): boolean {
  return buyer.status !== savedStatus && !buyer.isSuppressed;
}

export async function runBulk(
  ids: readonly string[],
  worker: (id: string) => Promise<unknown>,
  options: { concurrency?: number; onProgress?: (done: number, total: number) => void } = {}
): Promise<BulkItemResult[]> {
  const concurrency = Math.max(1, options.concurrency ?? BULK_SAVE_CONCURRENCY);
  const results: BulkItemResult[] = new Array(ids.length);
  let next = 0;
  let done = 0;

  const lane = async () => {
    while (next < ids.length) {
      const index = next++;
      const id = ids[index];
      try {
        await worker(id);
        results[index] = { id, ok: true };
      } catch (err: any) {
        results[index] = { id, ok: false, error: err?.message || 'Unknown error' };
      }
      done += 1;
      options.onProgress?.(done, ids.length);
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, ids.length) }, lane));
  return results;
}

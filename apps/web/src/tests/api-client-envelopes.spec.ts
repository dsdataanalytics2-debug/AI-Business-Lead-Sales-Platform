/**
 * Contract tests for apiClient response shapes.
 *
 * The API answers `{ data, meta? }`. `request()` unwraps `data`, so methods whose
 * callers read `res.products`, `res.missions` or `res.data` used to hand those
 * callers `undefined` (empty product/mission lists, crashing Mission Analytics,
 * broken mission outreach). Page tests mocked the apiClient methods themselves,
 * which hid it. These tests stub `fetch` only, so the real client code runs.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { apiClient } from '../lib/api-client.js';

function stubFetchJson(body: unknown, status = 200) {
  const fetchMock = vi.fn(async () =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('apiClient paged list shapes', () => {
  it('listProducts maps { data, meta } to { products, total, page, totalPages }', async () => {
    const product = { id: 'p1', name: 'Mushroom Lamp' };
    stubFetchJson({ data: [product], meta: { total: 7, page: 2, totalPages: 4 } });
    await expect(apiClient.listProducts({ limit: 5 })).resolves.toEqual({
      products: [product],
      total: 7,
      page: 2,
      totalPages: 4
    });
  });

  it('listSalesMissions maps { data, meta } to { missions, ... }', async () => {
    const mission = { id: 'm1', name: 'Lamp B2B' };
    const fetchMock = stubFetchJson({ data: [mission], meta: { total: 1, page: 1, totalPages: 1 } });
    const res = await apiClient.listSalesMissions({ productId: 'p1' });
    expect(res.missions).toEqual([mission]);
    expect(res.total).toBe(1);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toContain('/sales-missions?productId=p1');
  });

  it('falls back safely when meta is missing', async () => {
    stubFetchJson({ data: [{ id: 'p1' }, { id: 'p2' }] });
    await expect(apiClient.listProducts()).resolves.toMatchObject({ products: [{ id: 'p1' }, { id: 'p2' }], total: 2 });
  });
});

describe('apiClient methods whose callers read res.data keep the envelope', () => {
  it('listOutreachDrafts returns { data: [...] }', async () => {
    stubFetchJson({ data: [{ id: 'd1', status: 'DRAFT' }] });
    const res = await apiClient.listOutreachDrafts('m1', 'b1');
    expect(res.data).toEqual([{ id: 'd1', status: 'DRAFT' }]);
  });

  it('generateOutreachDraft returns { data: draft } with an id', async () => {
    stubFetchJson({ data: { id: 'd2', status: 'DRAFT' } }, 201);
    const res = await apiClient.generateOutreachDraft('m1', 'b1', { channel: 'EMAIL' });
    expect(res.data.id).toBe('d2');
  });

  it('processBuyerReply exposes classification and autoSuppressed', async () => {
    stubFetchJson({ data: { classification: 'UNSUBSCRIBE', autoSuppressed: true, isOptOut: true } });
    const res = await apiClient.processBuyerReply('m1', 'b1', { content: 'stop' });
    expect(res.data.classification).toBe('UNSUBSCRIBE');
    expect(res.data.autoSuppressed).toBe(true);
  });

  it('transitionBuyerStage exposes the updated buyer', async () => {
    stubFetchJson({ data: { buyer: { id: 'b1', conversionStage: 'INTERESTED' } } });
    const res = await apiClient.transitionBuyerStage('m1', 'b1', { stage: 'INTERESTED' });
    expect(res.data.buyer.conversionStage).toBe('INTERESTED');
  });

  it('getSourceAnalytics returns { data: [...] } so the analytics page can map it', async () => {
    stubFetchJson({ data: [{ source: 'openstreetmap', discovered: 3 }] });
    const res = await apiClient.getSourceAnalytics();
    expect(Array.isArray(res.data)).toBe(true);
    expect(res.data).toHaveLength(1);
  });

  it('still raises ApiClientError on API errors', async () => {
    stubFetchJson({ error: { code: 'FORBIDDEN', message: 'Nope', requestId: 'r1' } }, 403);
    await expect(apiClient.approveOutreachDraft('m1', 'd1')).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
  });
});

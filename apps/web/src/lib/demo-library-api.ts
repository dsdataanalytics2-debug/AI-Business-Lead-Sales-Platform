import type {
  CreateDemoLibraryItemInput,
  UpdateDemoLibraryItemInput,
  DemoLibraryItemDto,
  DemoLibraryMatchResponse
} from '@leadmate/shared';
import { request } from './api-client';

export interface DemoLibraryFilters {
  productId?: string;
  industry?: string;
  language?: string;
  status?: 'ACTIVE' | 'ARCHIVED' | 'ALL';
  q?: string;
}

/** Input as typed in the form; the API validates and normalizes it. */
export type DemoLibraryFormInput = Partial<Omit<CreateDemoLibraryItemInput, 'industries'>> & {
  industries?: string[];
};

export const demoLibraryApi = {
  list(filters: DemoLibraryFilters = {}): Promise<DemoLibraryItemDto[]> {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) {
      if (value) params.set(key, value);
    }
    const qs = params.toString();
    return request<DemoLibraryItemDto[]>(`/demo-library${qs ? `?${qs}` : ''}`);
  },

  create(input: DemoLibraryFormInput): Promise<DemoLibraryItemDto> {
    return request<DemoLibraryItemDto>('/demo-library', { method: 'POST', body: JSON.stringify(input) });
  },

  update(id: string, input: UpdateDemoLibraryItemInput | DemoLibraryFormInput): Promise<DemoLibraryItemDto> {
    return request<DemoLibraryItemDto>(`/demo-library/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input)
    });
  },

  matchForLead(leadId: string): Promise<DemoLibraryMatchResponse> {
    return request<DemoLibraryMatchResponse>(`/demo-library/match/${encodeURIComponent(leadId)}`);
  }
};

import type {
  ContactListDetailDto,
  ContactListSendableDto,
  ContactListState,
  ContactListSummaryDto,
  EmailSenderDto,
  EmailSenderListDto,
  LawfulBasis
} from '@leadmate/shared';
import { request } from './api-client';

const one = (base: string, id: string) => `${base}/${encodeURIComponent(id)}`;
const lists = '/contact-lists';
const senders = '/email-senders';

export const contactListApi = {
  list: () => request<ContactListSummaryDto[]>(lists),
  create: (form: { name: string; fileName: string | null; columns: string[]; lawfulBasis: LawfulBasis }) =>
    request<{ id: string }>(lists, { method: 'POST', body: JSON.stringify(form) }),
  get: (id: string, state: ContactListState | 'ALL', page: number) => request<ContactListDetailDto>(`${one(lists, id)}?state=${state}&page=${page}`),
  sendable: (id: string) => request<ContactListSendableDto>(`${one(lists, id)}/sendable`),
  rename: (id: string, name: string) => request<{ id: string }>(one(lists, id), { method: 'PATCH', body: JSON.stringify({ name }) }),
  remove: (id: string) => request<{ id: string }>(one(lists, id), { method: 'DELETE' }),
  /** Opened by the browser itself (login cookie included). */
  exportUrl: (id: string) => `${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1'}${one(lists, id)}/export.csv`
};

export const emailSenderApi = {
  list: () => request<EmailSenderListDto>(senders),
  create: (form: { email: string; displayName?: string; dailyLimit: number }) => request<EmailSenderDto>(senders, { method: 'POST', body: JSON.stringify(form) }),
  update: (id: string, form: { displayName?: string; dailyLimit?: number; isActive?: boolean }) =>
    request<EmailSenderDto>(one(senders, id), { method: 'PATCH', body: JSON.stringify(form) }),
  test: (id: string) => request<EmailSenderDto>(`${one(senders, id)}/test`, { method: 'POST' })
};

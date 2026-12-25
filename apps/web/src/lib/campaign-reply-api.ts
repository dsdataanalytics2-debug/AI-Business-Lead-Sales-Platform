import type { CampaignReplyDetailDto, CampaignReplyListDto, CampaignReplyStatus } from '@leadmate/shared';
import { request } from './api-client';

const base = '/campaign-replies';
const one = (id: string) => `${base}/${encodeURIComponent(id)}`;
const send = (path: string, method: string, body: object = {}) =>
  request<CampaignReplyDetailDto>(path, { method, body: JSON.stringify(body) });

export const campaignReplyApi = {
  list: (status: CampaignReplyStatus | 'ALL', page = 1) => request<CampaignReplyListDto>(`${base}?status=${status}&page=${page}`),
  get: (id: string) => request<CampaignReplyDetailDto>(one(id)),
  draft: (id: string) => send(`${one(id)}/draft`, 'POST'),
  save: (id: string, text: { subject: string; body: string }) => send(`${one(id)}/answer`, 'PUT', text),
  approve: (id: string, text: { subject: string; body: string }) => send(`${one(id)}/answer/approve`, 'POST', { ...text, confirm: true }),
  withdraw: (id: string) => send(`${one(id)}/answer/withdraw`, 'POST'),
  close: (id: string) => send(`${one(id)}/close`, 'POST', { confirm: true }),
  reopen: (id: string) => send(`${one(id)}/reopen`, 'POST')
};

export const REPLY_TOPIC_LABELS: Record<string, string> = {
  INTERESTED: 'Interested',
  NOT_INTERESTED: 'Not interested',
  PRICE_REQUEST: 'Asks the price',
  MOQ_REQUEST: 'Asks minimum order',
  PRODUCT_INFO_REQUEST: 'Wants information',
  FOLLOW_UP_LATER: 'Later',
  ORDER_INTENT: 'Wants to order',
  UNSUBSCRIBE: 'Asked us to stop',
  UNCLASSIFIED: 'Other'
};

export const ANSWER_STATUS_LABELS: Record<string, string> = {
  DRAFT: 'Draft — not sent',
  APPROVED: 'Approved — waiting to be sent',
  SENDING: 'Being sent',
  SENT: 'Sent',
  FAILED: 'Not sent'
};

import { describe, it, expect } from 'vitest';
import { contactListRowState } from '../campaigns/contact-list.js';
import { computeCampaignApprovalHash } from '../campaigns/campaign-approval.js';
import { SmtpEmailDeliveryProvider } from '../outreach/smtp-email-provider.js';

describe('saved list rows', () => {
  const row = { skipReason: null, hasContact: true, emailSuppression: null, isSuppressed: false };
  it('sorts rows by what may still be sent', () => {
    expect(contactListRowState(row).state).toBe('ACTIVE');
    expect(contactListRowState({ ...row, emailSuppression: 'INVALID', isSuppressed: true }).state).toBe('BOUNCED');
    expect(contactListRowState({ ...row, emailSuppression: 'OPT_OUT', isSuppressed: true }).state).toBe('STOPPED');
    expect(contactListRowState({ ...row, isSuppressed: true }).state).toBe('STOPPED');
    // Already bad when the file was saved: shown under Bounce, never sent.
    expect(contactListRowState({ skipReason: 'SUPPRESSED', hasContact: false, emailSuppression: 'INVALID', isSuppressed: false }).state).toBe('BOUNCED');
    expect(contactListRowState({ skipReason: 'SUPPRESSED', hasContact: false, emailSuppression: null, isSuppressed: false }).state).toBe('STOPPED');
    expect(contactListRowState({ ...row, skipReason: 'DUPLICATE_IN_FILE', hasContact: false })).toEqual({ state: 'SKIPPED', reason: 'DUPLICATE_IN_FILE' });
    expect(contactListRowState({ ...row, hasContact: false })).toEqual({ state: 'SKIPPED', reason: 'CONTACT_DELETED' });
  });
});

it('the approval covers the sending address; campaigns without one keep their hash', () => {
  const base = { name: 'x', productId: null, demoLibraryItemId: null, allowedCountries: ['DE'], unknownBasisPolicy: 'BLOCK', dailyLimit: 5, steps: [], readyLeadIds: ['a'] };
  const hash = computeCampaignApprovalHash(base);
  expect(computeCampaignApprovalHash({ ...base, sender: null })).toBe(hash);
  const chosen = computeCampaignApprovalHash({ ...base, sender: { id: '1', email: 'a@x.example' } });
  expect(chosen).not.toBe(hash);
  expect(computeCampaignApprovalHash({ ...base, sender: { id: '2', email: 'b@x.example' } })).not.toBe(chosen);
});

describe('SMTP provider with a chosen address', () => {
  const provider = (replyTo?: string) =>
    new SmtpEmailDeliveryProvider({
      config: { fromEmail: 'main@our.example', fromName: 'Main', replyTo, footerText: 'Acme, Street 1', unsubscribeBaseUrl: 'https://app.example', unsubscribeSecret: 's'.repeat(32) },
      transport: { sendMail: async () => ({}) }
    });
  const input = { channel: 'EMAIL' as const, deliveryId: 'd1', organizationId: 'o1', recipientNormalized: 'to@c.example', providerIdempotencyToken: 'd1', body: 'Hi' };

  it('sends from it, and replies still reach the mailbox we read', () => {
    const m = provider().buildMessage({ ...input, from: { email: 'sales@our.example', name: 'Sales\r\nBcc: x@y.example' } });
    expect(m.from).toBe('"Sales Bcc: x@y.example" <sales@our.example>');
    expect(m.replyTo).toBe('main@our.example');
    expect(provider('inbox@our.example').buildMessage({ ...input, from: { email: 'sales@our.example' } })).toMatchObject({ from: '"Main" <sales@our.example>', replyTo: 'inbox@our.example' });
    expect(() => provider().buildMessage({ ...input, from: { email: 'x@y.example>\r\nBcc: z@z.example' } })).toThrow();
  });

  it('is unchanged without one', () => {
    const m = provider().buildMessage(input);
    expect(m.from).toBe('"Main" <main@our.example>');
    expect(m.replyTo).toBeUndefined();
  });
});

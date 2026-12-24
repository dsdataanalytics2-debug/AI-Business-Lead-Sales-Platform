import { describe, it, expect } from 'vitest';
import { OutreachChannel } from '@leadmate/shared';
import {
  SmtpEmailDeliveryProvider,
  createUnsubscribeToken,
  verifyUnsubscribeToken,
  OutreachDeliveryProviderError,
  OutreachProviderErrorCode,
  createDefaultOutreachDeliveryProviderRegistry,
  type SmtpMessage,
  type SmtpSendInfo
} from '../index.js';

const SECRET = 'u'.repeat(40);
const config = {
  fromEmail: 'sales@acme-export.example',
  fromName: 'Acme "Export"\r\nBcc: x@evil.example',
  replyTo: 'owner@acme-export.example',
  footerText: 'Acme Export Ltd, House 1, Road 2, Dhaka 1212, Bangladesh',
  unsubscribeBaseUrl: 'https://api.acme-export.example/',
  unsubscribeSecret: SECRET
};

const input = {
  deliveryId: '11111111-2222-4333-8444-555555555555',
  organizationId: 'org-1',
  recipientNormalized: 'Buyer@Shop.example',
  providerIdempotencyToken: 'tok',
  channel: OutreachChannel.EMAIL,
  subject: 'Quote\r\nBcc: victim@evil.example',
  body: 'Hello,\n\nWe make cotton bags.\n'
} as const;

function fakeTransport(result: SmtpSendInfo | Error) {
  const sent: SmtpMessage[] = [];
  return {
    sent,
    transport: {
      async sendMail(m: SmtpMessage) {
        sent.push(m);
        if (result instanceof Error) throw result;
        return result;
      }
    }
  };
}

describe('unsubscribe tokens', () => {
  it('round-trips and rejects tampering or a wrong secret', () => {
    const token = createUnsubscribeToken({ o: 'org-1', e: 'A@B.example', d: 'd1' }, SECRET);
    expect(verifyUnsubscribeToken(token, SECRET)).toEqual({ o: 'org-1', e: 'a@b.example', d: 'd1' });
    expect(verifyUnsubscribeToken(token, 'v'.repeat(40))).toBeNull();
    const [data, sig] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ o: 'org-2', e: 'a@b.example' })).toString('base64url');
    expect(verifyUnsubscribeToken(`${forged}.${sig}`, SECRET)).toBeNull();
    expect(verifyUnsubscribeToken(`${data}.`, SECRET)).toBeNull();
    expect(verifyUnsubscribeToken('garbage', SECRET)).toBeNull();
    expect(() => createUnsubscribeToken({ o: 'o', e: 'a@b.c' }, 'short')).toThrow();
  });
});

describe('SmtpEmailDeliveryProvider', () => {
  it('sends one message with footer, one-click unsubscribe headers and no header injection', async () => {
    const { sent, transport } = fakeTransport({ messageId: '<abc@acme-export.example>', accepted: ['buyer@shop.example'], rejected: [] });
    const provider = new SmtpEmailDeliveryProvider({ config, transport, clock: () => new Date('2026-12-24T00:00:00Z') });
    const result = await provider.send(input);

    expect(result).toEqual({
      providerName: 'SMTP_EMAIL',
      providerMessageId: '<abc@acme-export.example>',
      acceptedAt: new Date('2026-12-24T00:00:00Z')
    });
    expect(sent).toHaveLength(1);
    const m = sent[0];
    expect(m.to).toBe('buyer@shop.example');
    expect(m.from).toBe('"Acme Export Bcc: x@evil.example" <sales@acme-export.example>');
    expect(m.from).not.toMatch(/[\r\n]/);
    expect(m.subject).toBe('Quote Bcc: victim@evil.example');
    expect(m.replyTo).toBe('owner@acme-export.example');
    expect(m.messageId).toBe(`<${input.deliveryId}@acme-export.example>`);
    expect(m.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');

    const url = m.headers['List-Unsubscribe'].slice(1, -1);
    expect(url.startsWith('https://api.acme-export.example/api/v1/unsubscribe?t=')).toBe(true);
    const token = decodeURIComponent(url.split('?t=')[1]);
    expect(verifyUnsubscribeToken(token, SECRET)).toEqual({ o: 'org-1', e: 'buyer@shop.example', d: input.deliveryId });
    expect(m.text).toContain('We make cotton bags.');
    expect(m.text).toContain(config.footerText);
    expect(m.text).toContain(url);
  });

  it.each([
    [{ code: 'EAUTH', responseCode: 535 }, OutreachProviderErrorCode.DELIVERY_FAILED, false],
    [{ code: 'ECONNECTION' }, OutreachProviderErrorCode.PROVIDER_UNAVAILABLE, true],
    [{ responseCode: 451 }, OutreachProviderErrorCode.PROVIDER_RATE_LIMITED, true],
    [{ responseCode: 550 }, OutreachProviderErrorCode.RECIPIENT_REJECTED, false],
    [{ responseCode: 554 }, OutreachProviderErrorCode.CONTENT_REJECTED, false]
  ] as const)('maps SMTP error %j to %s (retryable %s)', async (err, code, retryable) => {
    const { transport } = fakeTransport(Object.assign(new Error('smtp'), err));
    const provider = new SmtpEmailDeliveryProvider({ config, transport });
    const thrown = await provider.send(input).catch((e) => e);
    expect(thrown).toBeInstanceOf(OutreachDeliveryProviderError);
    expect(thrown.code).toBe(code);
    expect(thrown.retryable).toBe(retryable);
  });

  it('stops before SMTP when the daily mailbox quota is used up', async () => {
    const { sent, transport } = fakeTransport({ accepted: ['buyer@shop.example'] });
    let left = 1;
    const provider = new SmtpEmailDeliveryProvider({ config, transport, consumeDailyQuota: async () => left-- > 0 });
    await provider.send(input);
    await expect(provider.send(input)).rejects.toMatchObject({ code: OutreachProviderErrorCode.PROVIDER_RATE_LIMITED, retryable: true });
    expect(sent).toHaveLength(1);
  });

  it('treats an all-rejected envelope as recipient rejected', async () => {
    const { transport } = fakeTransport({ accepted: [], rejected: ['buyer@shop.example'] });
    const provider = new SmtpEmailDeliveryProvider({ config, transport });
    await expect(provider.send(input)).rejects.toMatchObject({ code: OutreachProviderErrorCode.RECIPIENT_REJECTED });
  });

  it('refuses incomplete configuration (footer identity, unsubscribe secret, URL)', () => {
    const { transport } = fakeTransport({ accepted: ['x'] });
    expect(() => new SmtpEmailDeliveryProvider({ config: { ...config, footerText: '' }, transport })).toThrow(/footerText/);
    expect(() => new SmtpEmailDeliveryProvider({ config: { ...config, unsubscribeSecret: 'x' }, transport })).toThrow(/unsubscribeSecret/);
    expect(() => new SmtpEmailDeliveryProvider({ config: { ...config, unsubscribeBaseUrl: 'ftp://x' }, transport })).toThrow(/unsubscribeBaseUrl/);
  });

  it('is what the registry returns for EMAIL when configured', () => {
    const { transport } = fakeTransport({ accepted: ['x'] });
    const registry = createDefaultOutreachDeliveryProviderRegistry({ smtpEmailOptions: { config, transport } });
    expect(registry.getProvider(OutreachChannel.EMAIL).name).toBe('SMTP_EMAIL');
  });
});

/**
 * M10 step C, pure parts: send window, pacing, warm-up, auto-pause, SES/SNS
 * parsing and signatures, and the SES headers of the SMTP provider.
 */
import { describe, it, expect } from 'vitest';
import { generateKeyPairSync, createSign } from 'node:crypto';
import {
  sendWindowState,
  pacedAllowance,
  warmupDailyCap,
  warmupDay,
  mailboxDailyCap,
  campaignAutoPauseReason,
  parseClockTime,
  isValidTimeZone
} from '../campaigns/campaign-pacing.js';
import { computeCampaignApprovalHash } from '../campaigns/campaign-approval.js';
import { campaignMessageIdFromHeader } from '../campaigns/campaign-events.js';
import {
  parseSnsEnvelope,
  isAllowedSnsUrl,
  snsStringToSign,
  verifySnsSignatureWithKey,
  parseSesEvent,
  SnsMessageVerifier,
  type SnsEnvelope
} from '../outreach/ses-sns.js';
import { SmtpEmailDeliveryProvider } from '../outreach/smtp-email-provider.js';

const berlinWeekdays = { timezone: 'Europe/Berlin', start: '09:00', end: '17:00', days: [1, 2, 3, 4, 5] };

describe('send window', () => {
  it('opens only on the chosen days and hours, in the campaign time zone', () => {
    // Wednesday 2026-12-23 10:00 Berlin (UTC+1) = 09:00 UTC
    const open = sendWindowState(berlinWeekdays, new Date('2026-12-23T09:00:00Z'));
    expect(open.open).toBe(true);
    expect(open.elapsedMinutes).toBe(60);
    expect(open.lengthMinutes).toBe(480);
    expect(open.openedAt?.toISOString()).toBe('2026-12-23T08:00:00.000Z');

    expect(sendWindowState(berlinWeekdays, new Date('2026-12-23T07:59:00Z')).open).toBe(false); // 08:59 Berlin
    expect(sendWindowState(berlinWeekdays, new Date('2026-12-23T16:00:00Z')).open).toBe(false); // 17:00 Berlin
    expect(sendWindowState(berlinWeekdays, new Date('2026-12-26T10:00:00Z')).open).toBe(false); // Saturday
    // The same instant is outside a Dhaka window that ended.
    expect(sendWindowState({ ...berlinWeekdays, timezone: 'Asia/Dhaka' }, new Date('2026-12-23T12:00:00Z')).open).toBe(false);
  });

  it('treats a broken window as closed', () => {
    expect(sendWindowState({ ...berlinWeekdays, timezone: 'Mars/Base' }, new Date('2026-12-23T09:00:00Z')).open).toBe(false);
    expect(sendWindowState({ ...berlinWeekdays, start: '17:00', end: '09:00' }, new Date('2026-12-23T09:00:00Z')).open).toBe(false);
    expect(parseClockTime('24:00')).toBeNull();
    expect(parseClockTime('07:30')).toBe(450);
    expect(isValidTimeZone('Europe/Berlin')).toBe(true);
    expect(isValidTimeZone('Nowhere/City')).toBe(false);
  });

  it('spreads the daily cap over the window', () => {
    const at = (minute: number) => ({ open: true, elapsedMinutes: minute, lengthMinutes: 480, openedAt: new Date() });
    expect(pacedAllowance({ dailyCap: 60, usedToday: 0, window: at(0) })).toBe(1);
    expect(pacedAllowance({ dailyCap: 60, usedToday: 1, window: at(0) })).toBe(0);
    expect(pacedAllowance({ dailyCap: 60, usedToday: 0, window: at(239) })).toBe(30);
    expect(pacedAllowance({ dailyCap: 60, usedToday: 59, window: at(479) })).toBe(1);
    expect(pacedAllowance({ dailyCap: 60, usedToday: 60, window: at(479) })).toBe(0);
    expect(pacedAllowance({ dailyCap: 60, usedToday: 0, window: { open: false, elapsedMinutes: 0, lengthMinutes: 480, openedAt: null } })).toBe(0);
  });
});

describe('mailbox warm-up', () => {
  const first = new Date('2026-12-01T10:00:00Z');
  it('grows week by week from the first campaign email', () => {
    expect(warmupDay(null, first)).toBe(1);
    expect(warmupDailyCap(null, first)).toBe(50);
    expect(warmupDailyCap(first, new Date('2026-12-07T23:00:00Z'))).toBe(50);
    expect(warmupDailyCap(first, new Date('2026-12-08T00:00:00Z'))).toBe(100);
    expect(warmupDailyCap(first, new Date('2026-12-15T00:00:00Z'))).toBe(200);
    expect(warmupDailyCap(first, new Date('2027-01-12T00:00:00Z'))).toBe(2000);
  });

  it('never goes above the owner ceiling', () => {
    expect(mailboxDailyCap({ ceiling: 60, firstSentAt: first, now: new Date('2027-02-01T00:00:00Z') })).toBe(60);
    expect(mailboxDailyCap({ ceiling: 5000, firstSentAt: null, now: first })).toBe(50);
  });
});

describe('auto-pause', () => {
  it('pauses on a bounce rate of 5% with at least 3 bounces', () => {
    expect(campaignAutoPauseReason({ sent: 20, bounced: 2, complained: 0 })).toBeNull();
    expect(campaignAutoPauseReason({ sent: 100, bounced: 4, complained: 0 })).toBeNull();
    expect(campaignAutoPauseReason({ sent: 60, bounced: 3, complained: 0 })).toContain('3 of 60 emails bounced (5%)');
  });

  it('pauses on spam complaints at 0.1%', () => {
    expect(campaignAutoPauseReason({ sent: 500, bounced: 0, complained: 1 })).toContain('1 spam complaint out of 500');
    expect(campaignAutoPauseReason({ sent: 2000, bounced: 0, complained: 1 })).toBeNull();
    expect(campaignAutoPauseReason({ sent: 0, bounced: 0, complained: 0 })).toBeNull();
  });
});

describe('approval hash covers the send window', () => {
  it('changes when the window changes', () => {
    const base = {
      name: 'x',
      productId: null,
      demoLibraryItemId: null,
      allowedCountries: ['DE'],
      unknownBasisPolicy: 'BLOCK',
      dailyLimit: 50,
      steps: [{ stepNumber: 1, delayDays: 0, subjectTemplate: 's', bodyTemplate: 'b' }],
      readyLeadIds: ['a']
    };
    const schedule = { timezone: 'Europe/Berlin', start: '09:00', end: '17:00', days: [1, 2, 3, 4, 5] };
    const hash = computeCampaignApprovalHash({ ...base, schedule });
    expect(computeCampaignApprovalHash({ ...base, schedule: { ...schedule, days: [5, 4, 3, 2, 1] } })).toBe(hash);
    expect(computeCampaignApprovalHash({ ...base, schedule: { ...schedule, end: '18:00' } })).not.toBe(hash);
  });
});

describe('Amazon SNS messages', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });

  function signed(fields: Omit<SnsEnvelope, 'Signature' | 'SignatureVersion' | 'SigningCertURL'>, version = '2'): SnsEnvelope {
    const env = {
      ...fields,
      SignatureVersion: version,
      SigningCertURL: 'https://sns.eu-central-1.amazonaws.com/SimpleNotificationService-abc.pem',
      Signature: ''
    } as SnsEnvelope;
    const signer = createSign(version === '1' ? 'RSA-SHA1' : 'RSA-SHA256');
    signer.update(snsStringToSign(env));
    return { ...env, Signature: signer.sign(privateKey, 'base64') };
  }

  const notification = () =>
    signed({
      Type: 'Notification',
      MessageId: 'sns-1',
      TopicArn: 'arn:aws:sns:eu-central-1:123456789012:ses-events',
      Message: '{"eventType":"Delivery"}',
      Timestamp: '2026-12-25T10:00:00.000Z'
    });

  it('builds the string to sign in the documented field order', () => {
    expect(snsStringToSign(notification())).toBe(
      'Message\n{"eventType":"Delivery"}\nMessageId\nsns-1\nTimestamp\n2026-12-25T10:00:00.000Z\nTopicArn\narn:aws:sns:eu-central-1:123456789012:ses-events\nType\nNotification\n'
    );
    const sub = signed({
      Type: 'SubscriptionConfirmation',
      MessageId: 'm',
      TopicArn: 't',
      Message: 'msg',
      Timestamp: 'ts',
      SubscribeURL: 'https://sns.eu-central-1.amazonaws.com/?Action=ConfirmSubscription',
      Token: 'tok'
    });
    expect(snsStringToSign(sub)).toBe(
      'Message\nmsg\nMessageId\nm\nSubscribeURL\nhttps://sns.eu-central-1.amazonaws.com/?Action=ConfirmSubscription\nTimestamp\nts\nToken\ntok\nTopicArn\nt\nType\nSubscriptionConfirmation\n'
    );
  });

  it('accepts a correct signature (v1 and v2) and rejects a changed message', () => {
    const env = notification();
    expect(verifySnsSignatureWithKey(env, publicKey)).toBe(true);
    expect(verifySnsSignatureWithKey({ ...env, Message: '{"eventType":"Bounce"}' }, publicKey)).toBe(false);
    expect(verifySnsSignatureWithKey({ ...env, SignatureVersion: '3' }, publicKey)).toBe(false);
    const v1 = signed({ Type: 'Notification', MessageId: 'x', TopicArn: 't', Message: 'm', Timestamp: 'ts' }, '1');
    expect(verifySnsSignatureWithKey(v1, publicKey)).toBe(true);
  });

  it('only trusts certificates from sns.<region>.amazonaws.com over HTTPS', async () => {
    expect(isAllowedSnsUrl('https://sns.eu-central-1.amazonaws.com/cert.pem', { requirePem: true })).toBe(true);
    for (const bad of [
      'http://sns.eu-central-1.amazonaws.com/cert.pem',
      'https://sns.eu-central-1.amazonaws.com.evil.example/cert.pem',
      'https://evil.example/sns.eu-central-1.amazonaws.com/cert.pem',
      'https://sns.eu-central-1.amazonaws.com:8443/cert.pem',
      'https://user@sns.eu-central-1.amazonaws.com/cert.pem',
      'https://sns.eu-central-1.amazonaws.com/cert.txt'
    ]) {
      expect(isAllowedSnsUrl(bad, { requirePem: true })).toBe(false);
    }
    let fetched = 0;
    const verifier = new SnsMessageVerifier(async () => {
      fetched++;
      return 'not a certificate';
    });
    expect(await verifier.verify({ ...notification(), SigningCertURL: 'https://evil.example/cert.pem' })).toBe(false);
    expect(fetched).toBe(0);
    expect(await verifier.verify(notification())).toBe(false); // bad certificate text
  });

  it('parses only well-formed SNS bodies', () => {
    expect(parseSnsEnvelope('not json')).toBeNull();
    expect(parseSnsEnvelope(JSON.stringify({ Type: 'Other' }))).toBeNull();
    expect(parseSnsEnvelope(JSON.stringify(notification()))?.MessageId).toBe('sns-1');
    const { Token: _t, ...noToken } = signed({
      Type: 'SubscriptionConfirmation',
      MessageId: 'm',
      TopicArn: 't',
      Message: 'msg',
      Timestamp: 'ts',
      SubscribeURL: 'https://sns.eu-central-1.amazonaws.com/x',
      Token: 'tok'
    });
    expect(parseSnsEnvelope(JSON.stringify(noToken))).toBeNull();
  });
});

describe('SES events', () => {
  const id = '0f8f7a52-2c38-4c1d-9c55-6c1f2b0e7a11';
  it('reads a permanent bounce with our lm_id tag', () => {
    const e = parseSesEvent(
      JSON.stringify({
        eventType: 'Bounce',
        bounce: { bounceType: 'Permanent', timestamp: '2026-12-25T10:00:00Z', bouncedRecipients: [{ emailAddress: 'x@y.example', status: '5.1.1' }] },
        mail: { messageId: 'ses-1', tags: { lm_id: [id] }, commonHeaders: { messageId: `<${id}@send.example>` } }
      })
    );
    expect(e).toMatchObject({ kind: 'BOUNCE', leadmateId: id, permanentBounce: true, status: '5.1.1' });
    expect(e?.occurredAt?.toISOString()).toBe('2026-12-25T10:00:00.000Z');
  });

  it('reads identity notifications, complaints and transient bounces', () => {
    expect(parseSesEvent(JSON.stringify({ notificationType: 'Complaint', mail: { headers: [{ name: 'Message-ID', value: `<${id}@d.example>` }] } }))).toMatchObject({
      kind: 'COMPLAINT',
      leadmateId: null,
      messageIdHeader: `<${id}@d.example>`
    });
    expect(parseSesEvent(JSON.stringify({ eventType: 'Bounce', bounce: { bounceType: 'Transient' }, mail: {} }))?.permanentBounce).toBe(false);
    expect(parseSesEvent(JSON.stringify({ eventType: 'Open', mail: {} }))?.kind).toBe('OTHER');
    expect(parseSesEvent('{')).toBeNull();
    expect(parseSesEvent(JSON.stringify({ eventType: 'Delivery', mail: { tags: { lm_id: ['<script>'] } } }))?.leadmateId).toBeNull();
  });

  it('finds our message id in a Message-ID header', () => {
    expect(campaignMessageIdFromHeader(`<${id.toUpperCase()}@send.example>`)).toBe(id);
    expect(campaignMessageIdFromHeader(id)).toBe(id);
    expect(campaignMessageIdFromHeader('<abc@send.example>')).toBeNull();
    expect(campaignMessageIdFromHeader(null)).toBeNull();
  });
});

describe('SMTP provider SES headers', () => {
  const config = {
    fromEmail: 'sales@send.example',
    footerText: 'Example Ltd, 1 Main St, Berlin',
    unsubscribeBaseUrl: 'https://app.example',
    unsubscribeSecret: 'x'.repeat(40)
  };
  const input = {
    channel: 'EMAIL' as const,
    deliveryId: '0f8f7a52-2c38-4c1d-9c55-6c1f2b0e7a11',
    organizationId: 'org',
    recipientNormalized: 'to@shop.example',
    providerIdempotencyToken: 't',
    subject: 'Hi',
    body: 'Text'
  };
  const transport = { sendMail: async () => ({ accepted: ['to@shop.example'] }) };

  it('adds the configuration set and the lm_id tag only when configured', () => {
    const plain = new SmtpEmailDeliveryProvider({ config, transport }).buildMessage(input);
    expect(plain.headers['X-SES-CONFIGURATION-SET']).toBeUndefined();
    const ses = new SmtpEmailDeliveryProvider({ config: { ...config, sesConfigurationSet: 'leadatlas-campaigns' }, transport }).buildMessage(input);
    expect(ses.headers['X-SES-CONFIGURATION-SET']).toBe('leadatlas-campaigns');
    expect(ses.headers['X-SES-MESSAGE-TAGS']).toBe(`lm_id=${input.deliveryId}`);
    expect(ses.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(ses.messageId).toBe(`<${input.deliveryId}@send.example>`);
  });

  it('refuses a configuration set name that could inject headers', () => {
    expect(() => new SmtpEmailDeliveryProvider({ config: { ...config, sesConfigurationSet: 'a\r\nBcc: x@y' }, transport })).toThrow(
      /sesConfigurationSet/
    );
  });
});

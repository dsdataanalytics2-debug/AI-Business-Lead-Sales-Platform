import { describe, it, expect } from 'vitest';
import { parseBounceMessage, bounceToOutreachEvent, looksLikeBounce } from '../index.js';

const DELIVERY = '11111111-2222-4333-8444-555555555555';

const dsn = (status: string, action: string) =>
  [
    'From: Mail Delivery System <MAILER-DAEMON@mx.mailbox.example>',
    'To: sales@acme.example',
    'Subject: Undelivered Mail Returned to Sender',
    'Message-ID: <20261224.bounce1@mx.mailbox.example>',
    'Content-Type: multipart/report; report-type=delivery-status;',
    '\tboundary="B1"',
    '',
    '--B1',
    'Content-Type: text/plain',
    '',
    'This is the mail system. Your message could not be delivered.',
    '--B1',
    'Content-Type: message/delivery-status',
    '',
    'Reporting-MTA: dns; mx.mailbox.example',
    '',
    'Final-Recipient: rfc822; Nobody@Shop.example',
    `Action: ${action}`,
    `Status: ${status}`,
    'Diagnostic-Code: smtp; 550 5.1.1 User unknown',
    '--B1',
    'Content-Type: text/rfc822-headers',
    '',
    'From: "Acme" <sales@acme.example>',
    'To: nobody@shop.example',
    `Message-ID: <${DELIVERY}@acme.example>`,
    `X-LeadMate-Delivery-Id: ${DELIVERY}`,
    'Subject: Quote',
    '--B1--',
    ''
  ].join('\r\n');

describe('SMTP bounce parser', () => {
  it('reads a permanent DSN and turns it into a FAILED event for our message', () => {
    const bounce = parseBounceMessage(dsn('5.1.1', 'failed'), 'acme.example');
    expect(bounce).toEqual({
      bounceMessageId: '<20261224.bounce1@mx.mailbox.example>',
      originalMessageId: `<${DELIVERY}@acme.example>`,
      deliveryId: DELIVERY,
      recipient: 'nobody@shop.example',
      status: '5.1.1',
      permanent: true
    });
    expect(bounceToOutreachEvent(bounce!)).toMatchObject({
      providerName: 'SMTP_EMAIL',
      eventId: 'bounce:<20261224.bounce1@mx.mailbox.example>',
      providerMessageId: `<${DELIVERY}@acme.example>`,
      eventType: 'FAILED'
    });
  });

  it('ignores delays (4.x.x) and messages that are not bounces', () => {
    const delayed = parseBounceMessage(dsn('4.4.1', 'delayed'), 'acme.example');
    expect(delayed?.permanent).toBe(false);
    expect(bounceToOutreachEvent(delayed!)).toBeNull();

    const reply = 'From: buyer@shop.example\r\nSubject: Re: Quote\r\nMessage-ID: <r1@shop.example>\r\n\r\nInterested!';
    expect(looksLikeBounce(reply)).toBe(false);
    expect(parseBounceMessage(reply, 'acme.example')).toBeNull();
  });

  it('does not match Message-IDs from other domains', () => {
    const other = dsn('5.1.1', 'failed').replace(`<${DELIVERY}@acme.example>`, '<abc@other.example>').replace(/X-LeadMate-Delivery-Id:.*\r\n/, '');
    const bounce = parseBounceMessage(other, 'acme.example');
    expect(bounce?.originalMessageId).toBeNull();
    expect(bounceToOutreachEvent(bounce!)).toBeNull();
  });
});

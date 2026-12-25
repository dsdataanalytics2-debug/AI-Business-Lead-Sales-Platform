import { describe, it, expect } from 'vitest';
import { processBounceSources, isAddressFailure } from '../workers/smtp-bounce-poller.js';

const DELIVERY = '11111111-2222-4333-8444-555555555555';
const bounceSource = (status: string, id = 'b1') =>
  [
    'From: MAILER-DAEMON@mx.mailbox.example',
    'Subject: Undelivered Mail Returned to Sender',
    `Message-ID: <${id}@mx.mailbox.example>`,
    'Content-Type: multipart/report; report-type=delivery-status; boundary="B"',
    '',
    '--B',
    'Content-Type: message/delivery-status',
    '',
    'Final-Recipient: rfc822; nobody@shop.example',
    'Action: failed',
    `Status: ${status}`,
    '--B',
    'Content-Type: text/rfc822-headers',
    '',
    `Message-ID: <${DELIVERY}@acme.example>`,
    '--B--'
  ].join('\r\n');

function fakes() {
  const events: any[] = [];
  const suppressions: any[] = [];
  const processor = {
    async processEvent(e: any) {
      events.push(e);
      return { ok: true, duplicate: false, matched: true, deliveryId: DELIVERY, previousStatus: 'SENT', newStatus: 'FAILED' };
    }
  };
  const prisma = {
    // The plain reply in the first test is looked up as a campaign reply and matches nothing.
    emailCampaignMessage: { findFirst: async () => null },
    outreachDelivery: {
      findUnique: async () => ({ organizationId: 'org-1', recipientNormalized: 'Nobody@Shop.example', channel: 'EMAIL' })
    },
    suppressionList: {
      findUnique: async () => (suppressions.length ? { id: 's1' } : null),
      create: async ({ data }: any) => {
        suppressions.push(data);
        return data;
      }
    }
  };
  return { events, suppressions, processor: processor as any, prisma: prisma as any };
}

describe('SMTP bounce poller', () => {
  it('fails the delivery and suppresses the address on a hard bounce; ignores other mail', async () => {
    const f = fakes();
    const reply = 'From: buyer@shop.example\r\nSubject: Re: Quote\r\nMessage-ID: <r@shop.example>\r\n\r\nYes please';
    const summary = await processBounceSources([reply, bounceSource('5.1.1'), bounceSource('5.1.1', 'b2')], {
      ownDomain: 'acme.example',
      prisma: f.prisma,
      processor: f.processor
    });
    expect(summary).toEqual({
      scanned: 3,
      bounces: 2,
      failedDeliveries: 2,
      suppressed: 1,
      campaignBounces: 0,
      campaignReplies: 0,
      repliesStoppedFollowUps: 0,
      replyOptOuts: 0
    });
    expect(f.events[0]).toMatchObject({ providerName: 'SMTP_EMAIL', providerMessageId: `<${DELIVERY}@acme.example>`, eventType: 'FAILED' });
    expect(f.suppressions).toEqual([
      expect.objectContaining({ organizationId: 'org-1', type: 'EMAIL', normalizedValue: 'nobody@shop.example', reason: 'INVALID', channelScope: 'EMAIL' })
    ]);
  });

  it('fails but does not suppress on a policy block (5.7.1)', async () => {
    const f = fakes();
    const summary = await processBounceSources([bounceSource('5.7.1')], { ownDomain: 'acme.example', prisma: f.prisma, processor: f.processor });
    expect(summary.failedDeliveries).toBe(1);
    expect(f.suppressions).toHaveLength(0);
    expect(isAddressFailure('5.1.10')).toBe(true);
    expect(isAddressFailure('5.2.2')).toBe(false);
  });

  it('looks up a campaign email (M10) when the bounce matches no single outreach delivery', async () => {
    const lookups: string[] = [];
    const processor = {
      async processEvent() {
        return { ok: true, duplicate: false, matched: false };
      }
    };
    const prisma = {
      emailCampaignMessage: {
        findUnique: async ({ where }: any) => {
          lookups.push(where.id);
          return null;
        }
      },
      emailCampaignAnswer: { findUnique: async () => null }
    };
    const summary = await processBounceSources([bounceSource('5.1.1')], {
      ownDomain: 'acme.example',
      prisma: prisma as any,
      processor: processor as any
    });
    expect(lookups).toEqual([DELIVERY]);
    expect(summary).toMatchObject({ bounces: 1, failedDeliveries: 0, suppressed: 0, campaignBounces: 0 });
  });

  it("stores a reply to a campaign email (M10 step D) and stops that contact's follow-ups", async () => {
    const MSG = '3f2b8c1e-4a5d-4e6f-8a7b-9c0d1e2f3a4b';
    const lookups: any[] = [];
    const stored: any[] = [];
    const prisma: any = {
      emailCampaignMessage: {
        findFirst: async ({ where }: any) => {
          lookups.push(where);
          return { id: MSG, organizationId: 'org-1', campaignId: 'c-1', recipientId: 'r-1', toEmail: 'owner@cafe.example', body: 'Hello' };
        },
        updateMany: async () => ({ count: 1 })
      },
      emailCampaignRecipient: { updateMany: async () => ({ count: 1 }) },
      emailCampaignReply: {
        createMany: async ({ data }: any) => {
          stored.push(...data);
          return { count: 1 };
        }
      },
      $transaction: async (fn: any): Promise<any> => fn(prisma)
    };
    const reply = [
      'From: Owner <owner@cafe.example>',
      'Subject: Re: Hello',
      'Message-ID: <reply-1@cafe.example>',
      `In-Reply-To: <${MSG}@acme.example>`,
      '',
      'Yes, tell me more.',
      '',
      '> Hello'
    ].join('\r\n');
    const summary = await processBounceSources([reply], { ownDomain: 'acme.example', prisma: prisma as any, processor: {} as any });
    expect(summary).toMatchObject({ scanned: 1, bounces: 0, campaignReplies: 1, repliesStoppedFollowUps: 1 });
    expect(lookups[0].OR).toContainEqual({ id: { in: [MSG] } });
    expect(stored).toEqual([
      expect.objectContaining({
        campaignId: 'c-1',
        recipientId: 'r-1',
        messageId: MSG,
        matchedBy: 'HEADER',
        bodyText: 'Yes, tell me more.',
        isAutoReply: false
      })
    ]);

    const off = await processBounceSources([reply], {
      ownDomain: 'acme.example',
      prisma: prisma as any,
      processor: {} as any,
      recordReplies: false
    });
    expect(off.campaignReplies).toBe(0);

    // One message that cannot be stored does not stop the others.
    let first = true;
    const flaky = {
      ...prisma,
      $transaction: async (fn: any) => {
        if (first) {
          first = false;
          throw new Error('bad text');
        }
        return fn(prisma);
      }
    };
    const both = await processBounceSources([reply, reply], { ownDomain: 'acme.example', prisma: flaky, processor: {} as any });
    expect(both).toMatchObject({ scanned: 2, campaignReplies: 1 });
  });
});

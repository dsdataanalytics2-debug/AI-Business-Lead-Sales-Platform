/**
 * M10 step C sender: sends one EmailCampaignMessage. Right before the email
 * goes out it checks again (rule 2.1.7): campaign RUNNING, contact ACTIVE,
 * suppression (lead contacts and the approved address), allowed country,
 * lawful basis and template fields. The provider adds the footer, the
 * unsubscribe link and List-Unsubscribe headers.
 *
 * Errors are sorted so that a broken mailbox pauses the campaign instead of
 * failing every contact, and a contact's bad address stops only that contact.
 */
import defaultPrisma, { type PrismaClient } from '@leadmate/db';
import { OutreachChannel, canTrackOpens } from '@leadmate/shared';
import type { OutreachDeliveryProvider } from '../outreach/interfaces.js';
import { SES_MESSAGE_ID_RE } from '../outreach/smtp-email-provider.js';
import { OutreachDeliveryProviderError, OutreachProviderErrorCode } from '../outreach/errors.js';
import { checkCampaignRecipient, renderCampaignEmails, type UnknownBasisPolicy } from './campaign-recipient.js';
import {
  buildCampaignTemplateValues,
  findSuppressedCampaignLeadIds,
  pauseEmailCampaign,
  suppressEmailAddress
} from './campaign-data.js';
import { SENDER_NOT_USABLE_REASON, isSenderUsable } from './email-sender.js';
import { checkCampaignHealth } from './campaign-events.js';
import { addDays, CAMPAIGN_SEND_RETRY } from './campaign-pacing.js';
import { rewriteCampaignLinks } from './campaign-links.js';
import { findTemplatePlaceholders } from './campaign-template.js';
import { campaignTrackUrl } from './campaign-tracking.js';

export type CampaignSendOutcome =
  | 'SENT'
  | 'SKIPPED'
  | 'BOUNCED'
  | 'RETRY'
  | 'FAILED'
  | 'PAUSED'
  | 'NOT_RUNNING'
  | 'NOOP';

export interface CampaignSendResult {
  readonly messageId: string;
  readonly outcome: CampaignSendOutcome;
  readonly reason?: string;
}

export interface CampaignMessageSenderOptions {
  readonly prisma?: PrismaClient;
  /** The EMAIL provider (SMTP to SES in production, the mock in development). */
  readonly provider: OutreachDeliveryProvider;
  readonly clock?: () => Date;
  /**
   * Click tracking (step D): links are rewritten to `${baseUrl}/api/v1/c/<signed token>`
   * for campaigns with trackClicks. Off when not given.
   */
  readonly linkTracking?: { readonly baseUrl: string; readonly secret: string };
  /** Domain of the Message-ID Amazon SES puts on our emails (sesMessageIdDomain), so follow-ups join the first email. */
  readonly sesMessageIdDomain?: string;
}

/**
 * The Message-ID domain for an SES SMTP host: "email.amazonses.com" in us-east-1, "<region>.amazonses.com" elsewhere.
 * AWS does not document this form. If it is ever wrong, a follow-up only shows up as a separate email.
 */
export function sesMessageIdDomain(smtpHost: string | null | undefined): string | undefined {
  const region = /^email-smtp(?:-fips)?\.([a-z]{2}(?:-[a-z]+)+-\d)\.amazonaws\.com$/i.exec(smtpHost?.trim() ?? '')?.[1]?.toLowerCase();
  if (!region) return undefined;
  return region === 'us-east-1' ? 'email.amazonses.com' : `${region}.amazonses.com`;
}

/** The Message-ID header an earlier email arrived with, from its stored provider id. */
export function deliveredMessageIdHeader(providerMessageId: string | null, sesDomain?: string): string | null {
  if (!providerMessageId) return null;
  if (/^<[^<>\s]+@[^<>\s]+>$/.test(providerMessageId)) return providerMessageId;
  return sesDomain && SES_MESSAGE_ID_RE.test(providerMessageId) ? `<${providerMessageId}@${sesDomain}>` : null;
}

const RECIPIENT_REJECTED: readonly OutreachProviderErrorCode[] = [OutreachProviderErrorCode.RECIPIENT_REJECTED];
const RETRYABLE: readonly OutreachProviderErrorCode[] = [
  OutreachProviderErrorCode.PROVIDER_RATE_LIMITED,
  OutreachProviderErrorCode.PROVIDER_UNAVAILABLE,
  OutreachProviderErrorCode.PROVIDER_TIMEOUT
];

export class CampaignMessageSender {
  private readonly prisma: PrismaClient;
  private readonly provider: OutreachDeliveryProvider;
  private readonly clock: () => Date;
  private readonly linkTracking?: { readonly baseUrl: string; readonly secret: string };
  private readonly sesMessageIdDomain?: string;

  constructor(options: CampaignMessageSenderOptions) {
    if (!options.provider || options.provider.channel !== OutreachChannel.EMAIL) {
      throw new Error('Campaign sender needs an EMAIL provider');
    }
    this.prisma = options.prisma ?? defaultPrisma;
    this.provider = options.provider;
    this.clock = options.clock ?? (() => new Date());
    this.linkTracking = options.linkTracking;
    this.sesMessageIdDomain = options.sesMessageIdDomain;
  }

  async send(messageId: string): Promise<CampaignSendResult> {
    const now = this.clock();
    const claimed = await this.prisma.emailCampaignMessage.updateMany({
      where: { id: messageId, status: 'QUEUED' },
      data: { status: 'SENDING', sendingAt: now, attemptCount: { increment: 1 } }
    });
    if (claimed.count === 0) return { messageId, outcome: 'NOOP' };

    const message = await this.prisma.emailCampaignMessage.findUnique({
      where: { id: messageId },
      include: {
        campaign: {
          include: {
            steps: { orderBy: { stepNumber: 'asc' } },
            organization: { select: { name: true } },
            demoLibraryItem: { select: { title: true, demoUrl: true, status: true } },
            file: { select: { fileName: true } },
            sender: { select: { email: true, displayName: true, isActive: true, verifiedAt: true } }
          }
        },
        recipient: {
          include: {
            lead: { select: { id: true, name: true, city: true, country: true, category: true, lawfulBasis: true } }
          }
        }
      }
    });
    if (!message) return { messageId, outcome: 'NOOP' };
    const { campaign, recipient } = message;
    const org = message.organizationId;

    // Paused or cancelled meanwhile: give the slot back, the contact stays due.
    if (campaign.status !== 'RUNNING') {
      await this.prisma.$transaction([
        this.prisma.emailCampaignMessage.deleteMany({ where: { id: message.id, status: 'SENDING' } }),
        this.prisma.emailCampaignRecipient.updateMany({
          where: { id: recipient.id, organizationId: org, status: 'ACTIVE' },
          data: { nextSendAt: now }
        })
      ]);
      return { messageId, outcome: 'NOT_RUNNING' };
    }
    if (recipient.status !== 'ACTIVE') {
      await this.skip(message.id, recipient.id, org, 'CONTACT_STOPPED', `Contact is ${recipient.status.toLowerCase()}`, now, false);
      return { messageId, outcome: 'SKIPPED', reason: 'CONTACT_STOPPED' };
    }

    const { sender } = campaign;
    if (sender && !isSenderUsable(sender)) {
      await this.pauseAndKeepDue(message, campaign.id, SENDER_NOT_USABLE_REASON, now);
      return { messageId, outcome: 'PAUSED', reason: 'SENDER_NOT_USABLE' };
    }

    // Send-time checks (rule 2.1.7).
    const suppressed = await findSuppressedCampaignLeadIds(
      this.prisma,
      [recipient.leadId],
      org,
      new Map([[recipient.leadId, message.toEmail]]),
      now
    );
    const templateValues = buildCampaignTemplateValues(
      { organizationName: campaign.organization.name, demo: campaign.demoLibraryItem, file: campaign.file },
      recipient.lead
    );
    const step = campaign.steps.find((s) => s.stepNumber === message.stepNumber);
    if (!step) {
      await this.skip(message.id, recipient.id, org, 'STEP_MISSING', 'This step no longer exists', now, true);
      return { messageId, outcome: 'SKIPPED', reason: 'STEP_MISSING' };
    }
    const check = checkCampaignRecipient({
      email: message.toEmail,
      country: recipient.lead.country,
      lawfulBasis: recipient.lead.lawfulBasis,
      isSuppressed: suppressed.has(recipient.leadId),
      allowedCountries: campaign.allowedCountries,
      unknownBasisPolicy: campaign.unknownBasisPolicy as UnknownBasisPolicy,
      templateValues,
      templates: [step]
    });
    if (check.status === 'BLOCKED') {
      await this.skip(message.id, recipient.id, org, check.reason ?? 'BLOCKED', check.detail, now, true);
      return { messageId, outcome: 'SKIPPED', reason: check.reason ?? 'BLOCKED' };
    }

    const [rendered] = renderCampaignEmails([step], templateValues);
    const hasFileLink = Boolean(campaign.file) && findTemplatePlaceholders(step.bodyTemplate).some((p) => p.name === 'pdf_link');
    if (hasFileLink && !this.linkTracking) {
      // The customer could not open the PDF: keep the contact due and let a person decide.
      const reason = 'Paused automatically: the PDF link needs a public address of the app (PUBLIC_API_URL).';
      await this.pauseAndKeepDue(message, campaign.id, reason, now);
      return { messageId, outcome: 'PAUSED', reason: 'PDF_LINK_NOT_PUBLIC' };
    }
    const fileUrl = hasFileLink && this.linkTracking ? campaignTrackUrl('file', message.id, this.linkTracking) : null;
    const openPixelUrl =
      campaign.trackOpens && this.linkTracking && this.provider.supportsOpenPixel && canTrackOpens(recipient.lead.country)
        ? campaignTrackUrl('open', message.id, this.linkTracking)
        : null;
    await this.prisma.emailCampaignMessage.update({
      where: { id: message.id },
      data: { subject: rendered.subject, body: rendered.body, opensTracked: openPixelUrl !== null, fileLinked: fileUrl !== null }
    });

    // The stored body is the text a person approved; the sent body has tracked links.
    let sendBody = fileUrl ? renderCampaignEmails([step], { ...templateValues, pdf_link: fileUrl })[0].body : rendered.body;
    if (campaign.trackClicks && this.linkTracking) {
      const tracked = rewriteCampaignLinks(sendBody, { ...this.linkTracking, messageId: message.id, ...(fileUrl ? { keepUrl: fileUrl } : {}) });
      if (tracked.links.length > 0) {
        await this.prisma.emailCampaignLink.createMany({
          data: tracked.links.map((l) => ({
            organizationId: org,
            campaignId: campaign.id,
            messageId: message.id,
            position: l.position,
            url: l.url
          })),
          skipDuplicates: true
        });
        sendBody = tracked.body;
      }
    }

    const thread = message.stepNumber > 1 ? await this.earlierMessageIds(message) : [];

    try {
      const result = await this.provider.send({
        channel: OutreachChannel.EMAIL,
        deliveryId: message.id,
        organizationId: org,
        recipientNormalized: message.toEmail,
        providerIdempotencyToken: message.id,
        subject: rendered.subject,
        body: sendBody,
        ...(sender ? { from: { email: sender.email, name: sender.displayName } } : {}),
        ...(openPixelUrl ? { openPixelUrl } : {}),
        ...(thread.length > 0 ? { inReplyTo: thread[thread.length - 1], references: thread } : {})
      });
      await this.markSent(message, campaign.steps, result.providerName, result.replacedMessageId ?? result.providerMessageId, this.clock());
      return { messageId, outcome: 'SENT' };
    } catch (err) {
      return this.handleError(err, message, campaign, now);
    }
  }

  /** Message-IDs of the emails this contact already got from the campaign, oldest first. */
  private async earlierMessageIds(message: { campaignId: string; recipientId: string; stepNumber: number }): Promise<string[]> {
    const earlier = await this.prisma.emailCampaignMessage.findMany({
      where: {
        campaignId: message.campaignId,
        recipientId: message.recipientId,
        stepNumber: { lt: message.stepNumber },
        status: { in: ['SENT', 'DELIVERED'] }
      },
      orderBy: { stepNumber: 'asc' },
      select: { providerMessageId: true }
    });
    return earlier
      .map((m) => deliveredMessageIdHeader(m.providerMessageId, this.sesMessageIdDomain))
      .filter((id): id is string => id !== null);
  }

  private async markSent(
    message: { id: string; organizationId: string; recipientId: string; stepNumber: number },
    steps: readonly { stepNumber: number; delayDays: number }[],
    providerName: string,
    providerMessageId: string,
    sentAt: Date
  ): Promise<void> {
    const next = steps.find((s) => s.stepNumber === message.stepNumber + 1);
    await this.prisma.$transaction([
      this.prisma.emailCampaignMessage.update({
        where: { id: message.id },
        data: { status: 'SENT', sentAt, providerName, providerMessageId, errorCode: null, safeError: null, retryAt: null }
      }),
      this.prisma.emailCampaignRecipient.updateMany({
        where: { id: message.recipientId, organizationId: message.organizationId, status: 'ACTIVE' },
        data: next
          ? { currentStep: message.stepNumber, lastSentAt: sentAt, nextSendAt: addDays(sentAt, next.delayDays) }
          : { currentStep: message.stepNumber, lastSentAt: sentAt, nextSendAt: null, status: 'COMPLETED', finishedAt: sentAt }
      })
    ]);
  }

  /** The contact does not get this email; with `stopContact` the sequence ends for them. */
  private async skip(
    messageId: string,
    recipientId: string,
    organizationId: string,
    reason: string,
    detail: string | null,
    now: Date,
    stopContact: boolean
  ): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.emailCampaignMessage.update({
        where: { id: messageId },
        data: { status: 'SKIPPED', errorCode: reason, safeError: detail?.slice(0, 300) ?? null }
      }),
      ...(stopContact
        ? [
            this.prisma.emailCampaignRecipient.updateMany({
              where: { id: recipientId, organizationId, status: 'ACTIVE' },
              data: { status: 'SKIPPED', blockReason: reason, blockDetail: detail, nextSendAt: null, finishedAt: now }
            })
          ]
        : [])
    ]);
  }

  private async handleError(
    err: unknown,
    message: { id: string; organizationId: string; recipientId: string; campaignId: string; toEmail: string; attemptCount: number },
    campaign: { id: string },
    now: Date
  ): Promise<CampaignSendResult> {
    const org = message.organizationId;
    const providerError = err instanceof OutreachDeliveryProviderError ? err : null;
    const code = providerError?.code ?? 'UNEXPECTED_ERROR';
    const safe = (providerError?.safeMessage ?? 'Sending failed unexpectedly').slice(0, 300);
    // attemptCount was read after the claim, so it already counts this try.
    const attempts = message.attemptCount;

    if (providerError && RECIPIENT_REJECTED.includes(providerError.code)) {
      await this.prisma.$transaction(async (tx) => {
        await tx.emailCampaignMessage.update({
          where: { id: message.id },
          data: { status: 'BOUNCED', bouncedAt: now, errorCode: code, safeError: safe }
        });
        await tx.emailCampaignRecipient.updateMany({
          where: { id: message.recipientId, organizationId: org, status: 'ACTIVE' },
          data: { status: 'BOUNCED', nextSendAt: null, finishedAt: now }
        });
        await suppressEmailAddress(tx, {
          organizationId: org,
          email: message.toEmail,
          reason: 'INVALID',
          sourceNote: 'The mail server rejected this address when a campaign email was sent',
          addedBy: 'campaign-smtp'
        });
      });
      await checkCampaignHealth(this.prisma, campaign.id, org);
      return { messageId: message.id, outcome: 'BOUNCED', reason: code };
    }

    // The email may or may not have gone out: never try again (no second copy).
    // A bad address format stops only this contact as well.
    if (
      providerError &&
      (providerError.code === OutreachProviderErrorCode.INVALID_PROVIDER_RESPONSE ||
        providerError.code === OutreachProviderErrorCode.INVALID_INPUT)
    ) {
      await this.prisma.$transaction([
        this.prisma.emailCampaignMessage.update({
          where: { id: message.id },
          data: { status: 'FAILED', errorCode: code, safeError: safe }
        }),
        this.prisma.emailCampaignRecipient.updateMany({
          where: { id: message.recipientId, organizationId: org, status: 'ACTIVE' },
          data: { status: 'FAILED', nextSendAt: null, finishedAt: now }
        })
      ]);
      return { messageId: message.id, outcome: 'FAILED', reason: code };
    }

    const retryable = !providerError || RETRYABLE.includes(providerError.code);
    if (retryable && attempts < CAMPAIGN_SEND_RETRY.MAX_ATTEMPTS) {
      await this.prisma.emailCampaignMessage.update({
        where: { id: message.id },
        data: { status: 'RETRY', retryAt: new Date(now.getTime() + CAMPAIGN_SEND_RETRY.DELAY_MS), errorCode: code, safeError: safe }
      });
      return { messageId: message.id, outcome: 'RETRY', reason: code };
    }

    // The mailbox or the content is the problem, not this contact: keep the
    // contact due, give the slot back and pause the campaign for a person.
    const reason = retryable
      ? `Paused automatically: the mail server failed ${attempts} times in a row (${safe}).`
      : `Paused automatically: ${safe}.`;
    await this.pauseAndKeepDue(message, campaign.id, reason, now);
    return { messageId: message.id, outcome: 'PAUSED', reason: code };
  }

  private async pauseAndKeepDue(
    message: { id: string; organizationId: string; recipientId: string },
    campaignId: string,
    reason: string,
    now: Date
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.emailCampaignMessage.deleteMany({ where: { id: message.id, status: 'SENDING' } });
      await tx.emailCampaignRecipient.updateMany({
        where: { id: message.recipientId, organizationId: message.organizationId, status: 'ACTIVE' },
        data: { nextSendAt: now }
      });
      await pauseEmailCampaign(tx, { campaignId, organizationId: message.organizationId, reason, now });
    });
  }
}

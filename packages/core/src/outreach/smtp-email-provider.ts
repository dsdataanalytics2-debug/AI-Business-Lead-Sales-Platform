/**
 * SMTP email delivery provider (e.g. Hostinger business mailboxes).
 *
 * One approved draft → one email, sent by the outreach worker. Same contract
 * as the other providers; nothing here decides *whether* to send.
 *
 * Every message gets:
 * - a footer with the sender identity and an unsubscribe link,
 * - `List-Unsubscribe` + `List-Unsubscribe-Post: List-Unsubscribe=One-Click`
 *   (RFC 8058) pointing at the public unsubscribe endpoint,
 * - a deterministic Message-ID derived from the delivery id, so replies and
 *   bounces can be matched back to the delivery.
 *
 * The transport is injected (nodemailer in the worker, a fake in tests), so
 * this module has no SMTP library dependency. SMTP has no idempotency key:
 * a retry after an ambiguous network failure can send a second copy; only
 * failures before the server accepted the message are retried.
 */
import { OutreachChannel } from '@leadmate/shared';
import type { OutreachDeliveryProvider, OutreachProviderSendInput, OutreachProviderSendResult, EmailOutreachProviderSendInput } from './interfaces.js';
import { OutreachDeliveryProviderError, OutreachProviderErrorCode } from './errors.js';
import { createUnsubscribeToken, buildUnsubscribeUrl, UNSUBSCRIBE_SECRET_MIN_LENGTH } from './unsubscribe-token.js';

export const SMTP_EMAIL_PROVIDER_NAME = 'SMTP_EMAIL';

export interface SmtpMessage {
  readonly from: string;
  readonly to: string;
  readonly replyTo?: string;
  readonly subject: string;
  readonly text: string;
  /** HTML version, only when opens are counted. */
  readonly html?: string;
  readonly messageId: string;
  readonly inReplyTo?: string;
  readonly references?: string;
  readonly headers: Readonly<Record<string, string>>;
}

export interface SmtpSendInfo {
  readonly messageId?: string;
  readonly accepted?: ReadonlyArray<unknown>;
  readonly rejected?: ReadonlyArray<unknown>;
  /** Last server response, e.g. "250 Ok 0102018f...-000000" from Amazon SES. */
  readonly response?: string;
}

/** Minimal transport contract (nodemailer's Transporter satisfies it). */
export interface SmtpTransport {
  sendMail(message: SmtpMessage): Promise<SmtpSendInfo>;
}

export interface SmtpEmailProviderConfig {
  readonly fromEmail: string;
  readonly fromName?: string;
  readonly replyTo?: string;
  /** Sender identity shown in every footer, e.g. "Acme Ltd, 1 Main St, Dhaka". */
  readonly footerText: string;
  /** Public base URL of the API (where /api/v1/unsubscribe is served). */
  readonly unsubscribeBaseUrl: string;
  readonly unsubscribeSecret: string;
  /**
   * Amazon SES configuration set. When set, every email names it
   * (X-SES-CONFIGURATION-SET) and carries the tag lm_id=<delivery id>
   * (X-SES-MESSAGE-TAGS), so SES events can be matched back. SES removes
   * both headers before delivery.
   */
  readonly sesConfigurationSet?: string;
}

export interface SmtpEmailDeliveryProviderOptions {
  readonly config: SmtpEmailProviderConfig;
  readonly transport: SmtpTransport;
  readonly clock?: () => Date;
  /**
   * Mailbox daily cap. Called once per send attempt before SMTP; resolve
   * false when today's limit is used up (the delivery is retried later).
   */
  readonly consumeDailyQuota?: () => Promise<boolean>;
}

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

export function validateSmtpEmailConfig(config: SmtpEmailProviderConfig): void {
  if (!config) throw new Error('SMTP email configuration is required');
  if (!config.fromEmail || !EMAIL_RE.test(config.fromEmail.trim())) {
    throw new Error('SMTP email configuration error: fromEmail must be a valid email address');
  }
  if (config.replyTo && !EMAIL_RE.test(config.replyTo.trim())) {
    throw new Error('SMTP email configuration error: replyTo must be a valid email address');
  }
  if (!config.footerText || config.footerText.trim().length < 5) {
    throw new Error('SMTP email configuration error: footerText (sender name and postal address) is required');
  }
  if (!/^https?:\/\//i.test(config.unsubscribeBaseUrl ?? '')) {
    throw new Error('SMTP email configuration error: unsubscribeBaseUrl must be an http(s) URL');
  }
  if (config.sesConfigurationSet !== undefined && !/^[A-Za-z0-9_-]{1,64}$/.test(config.sesConfigurationSet)) {
    throw new Error('SMTP email configuration error: sesConfigurationSet may only use letters, digits, - and _');
  }
  if (!config.unsubscribeSecret || config.unsubscribeSecret.length < UNSUBSCRIBE_SECRET_MIN_LENGTH) {
    throw new Error(`SMTP email configuration error: unsubscribeSecret must be at least ${UNSUBSCRIBE_SECRET_MIN_LENGTH} characters`);
  }
}

/** Shape of an Amazon SES message id: at least five groups, long first group. */
export const SES_MESSAGE_ID_RE = /^[0-9A-Za-z]{10,}(?:-[0-9A-Za-z]+){5,}$/;

/**
 * Amazon SES overrides the Message-ID header we send and answers DATA with
 * "250 Ok <its message id>". Returns that id, or null for other mail servers.
 */
export function sesMessageIdFromResponse(response: string | null | undefined): string | null {
  const m = /^250 Ok (\S{20,100})\s*$/i.exec((response ?? '').trim());
  return m && SES_MESSAGE_ID_RE.test(m[1]) ? m[1] : null;
}

/** Strips CR/LF so header values cannot inject extra headers. */
function headerSafe(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

const MESSAGE_ID_HEADER_RE = /^<[^<>\s]{1,400}>$/;

/** Thread headers from ids that came in an outside email: only well-formed ids are used. */
export function threadHeaders(input: Pick<EmailOutreachProviderSendInput, 'inReplyTo' | 'references'>): {
  inReplyTo?: string;
  references?: string;
} {
  if (!input.inReplyTo || !MESSAGE_ID_HEADER_RE.test(input.inReplyTo)) return {};
  const references = Array.from(new Set(input.references ?? [])).filter((r) => MESSAGE_ID_HEADER_RE.test(r)).slice(-20);
  return { inReplyTo: input.inReplyTo, references: (references.length ? references : [input.inReplyTo]).join(' ') };
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The same text as HTML (nothing but line breaks and links is added), with the open-counting image. */
export function textToHtmlEmail(text: string, pixelUrl: string): string {
  const html = text
    .trimEnd()
    .split(/(https?:\/\/[^\s<>"'`]*[^\s<>"'`.,;:!?)\]}])/i)
    .map((part, i) => (i % 2 ? `<a href="${escapeHtml(part)}">${escapeHtml(part)}</a>` : escapeHtml(part)))
    .join('')
    .replace(/\n/g, '<br>\n');
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"></head><body>
<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5">
${html}
</div>
<img src="${escapeHtml(pixelUrl)}" width="1" height="1" alt="" style="display:block;border:0">
</body></html>
`;
}

export class SmtpEmailDeliveryProvider implements OutreachDeliveryProvider {
  public readonly name = SMTP_EMAIL_PROVIDER_NAME;
  public readonly channel = OutreachChannel.EMAIL;
  public readonly supportsOpenPixel = true;

  private readonly config: SmtpEmailProviderConfig;
  private readonly transport: SmtpTransport;
  private readonly clock: () => Date;
  private readonly consumeDailyQuota?: () => Promise<boolean>;

  constructor(options: SmtpEmailDeliveryProviderOptions) {
    validateSmtpEmailConfig(options.config);
    if (!options.transport || typeof options.transport.sendMail !== 'function') {
      throw new Error('SMTP email provider requires a transport');
    }
    this.config = options.config;
    this.transport = options.transport;
    this.clock = options.clock ?? (() => new Date());
    this.consumeDailyQuota = options.consumeDailyQuota;
  }

  /** Builds the exact message that would be sent (exported for tests and previews). */
  public buildMessage(input: EmailOutreachProviderSendInput): SmtpMessage {
    const to = input.recipientNormalized.trim().toLowerCase();
    const fromEmail = (input.from?.email ?? this.config.fromEmail).trim();
    if (!EMAIL_RE.test(fromEmail)) {
      throw new OutreachDeliveryProviderError({
        code: OutreachProviderErrorCode.INVALID_INPUT,
        safeMessage: 'The sending address is not a valid email address',
        retryable: false,
        providerName: this.name
      });
    }
    // Replies always reach the mailbox we read, whichever address the email comes from.
    const replyTo = this.config.replyTo?.trim() || (input.from ? this.config.fromEmail.trim() : undefined);
    const fromDomain = fromEmail.split('@')[1];
    const token = createUnsubscribeToken({ o: input.organizationId, e: to, d: input.deliveryId }, this.config.unsubscribeSecret);
    const unsubscribeUrl = buildUnsubscribeUrl(this.config.unsubscribeBaseUrl, token);
    const fromName = input.from?.name?.trim() || this.config.fromName;
    const name = fromName ? headerSafe(fromName).replace(/["\\]/g, '') : '';

    const footer = [
      '',
      '--',
      this.config.footerText.trim(),
      `You received this email because your business contact is listed with us. To stop receiving emails from us: ${unsubscribeUrl}`
    ].join('\n');

    const text = `${input.body.trimEnd()}\n${footer}\n`;
    return {
      from: name ? `"${name}" <${fromEmail}>` : fromEmail,
      to,
      ...(replyTo ? { replyTo } : {}),
      subject: headerSafe(input.subject && input.subject.trim() ? input.subject : 'Hello'),
      text,
      ...(input.openPixelUrl ? { html: textToHtmlEmail(text, input.openPixelUrl) } : {}),
      messageId: `<${input.deliveryId}@${fromDomain}>`,
      ...threadHeaders(input),
      headers: {
        'List-Unsubscribe': `<${unsubscribeUrl}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        'X-LeadMate-Delivery-Id': input.deliveryId,
        ...(this.config.sesConfigurationSet
          ? {
              'X-SES-CONFIGURATION-SET': this.config.sesConfigurationSet,
              'X-SES-MESSAGE-TAGS': `lm_id=${input.deliveryId}`
            }
          : {})
      }
    };
  }

  public async send(input: OutreachProviderSendInput): Promise<OutreachProviderSendResult> {
    this.validateInput(input);
    const message = this.buildMessage(input as EmailOutreachProviderSendInput);

    if (this.consumeDailyQuota && !(await this.consumeDailyQuota())) {
      throw new OutreachDeliveryProviderError({
        code: OutreachProviderErrorCode.PROVIDER_RATE_LIMITED,
        safeMessage: 'Daily sending limit for this mailbox is used up; try again tomorrow',
        retryable: true,
        providerName: this.name
      });
    }

    let info: SmtpSendInfo;
    try {
      info = await this.transport.sendMail(message);
    } catch (err) {
      throw this.mapError(err);
    }

    const rejected = info?.rejected ?? [];
    const accepted = info?.accepted ?? [];
    if (rejected.length > 0 && accepted.length === 0) {
      throw new OutreachDeliveryProviderError({
        code: OutreachProviderErrorCode.RECIPIENT_REJECTED,
        safeMessage: 'SMTP server rejected the recipient address',
        retryable: false,
        providerName: this.name
      });
    }

    const sesMessageId = sesMessageIdFromResponse(info?.response);
    return {
      providerName: this.name,
      providerMessageId: (info?.messageId && String(info.messageId).trim()) || message.messageId,
      acceptedAt: this.clock(),
      ...(sesMessageId ? { replacedMessageId: sesMessageId } : {})
    };
  }

  private mapError(err: unknown): OutreachDeliveryProviderError {
    const e = (err ?? {}) as { code?: string; responseCode?: number };
    const responseCode = typeof e.responseCode === 'number' ? e.responseCode : undefined;
    const fail = (code: OutreachProviderErrorCode, safeMessage: string, retryable: boolean) =>
      new OutreachDeliveryProviderError({ code, safeMessage, retryable, providerName: this.name, cause: err });

    if (e.code === 'EAUTH' || responseCode === 535 || responseCode === 534) {
      return fail(OutreachProviderErrorCode.DELIVERY_FAILED, 'SMTP login failed: check the mailbox user and password', false);
    }
    if (e.code === 'ETIMEDOUT' || e.code === 'ESOCKET' || e.code === 'ECONNECTION' || e.code === 'EDNS') {
      return fail(OutreachProviderErrorCode.PROVIDER_UNAVAILABLE, 'SMTP server could not be reached', true);
    }
    if (responseCode === 421 || responseCode === 450 || responseCode === 451 || responseCode === 452) {
      return fail(OutreachProviderErrorCode.PROVIDER_RATE_LIMITED, 'SMTP server asked to retry later (limit or temporary error)', true);
    }
    if (responseCode !== undefined && responseCode >= 400 && responseCode < 500) {
      return fail(OutreachProviderErrorCode.PROVIDER_UNAVAILABLE, `SMTP temporary failure (${responseCode})`, true);
    }
    if (responseCode === 550 || responseCode === 551 || responseCode === 553 || e.code === 'EENVELOPE') {
      return fail(OutreachProviderErrorCode.RECIPIENT_REJECTED, 'Recipient email address was rejected', false);
    }
    if (responseCode === 552 || responseCode === 554) {
      return fail(OutreachProviderErrorCode.CONTENT_REJECTED, 'SMTP server refused the message (policy or content)', false);
    }
    return fail(OutreachProviderErrorCode.DELIVERY_FAILED, responseCode ? `SMTP send failed (${responseCode})` : 'SMTP send failed', false);
  }

  private validateInput(input: OutreachProviderSendInput): void {
    const invalid = (safeMessage: string, code: OutreachProviderErrorCode = OutreachProviderErrorCode.INVALID_INPUT) =>
      new OutreachDeliveryProviderError({ code, safeMessage, retryable: false, providerName: this.name });
    if (input.channel !== OutreachChannel.EMAIL) {
      throw invalid(`SMTP provider only accepts EMAIL dispatches (received ${String(input.channel)})`, OutreachProviderErrorCode.CHANNEL_MISMATCH);
    }
    if (!input.deliveryId || !/^[A-Za-z0-9-]+$/.test(input.deliveryId)) throw invalid('deliveryId is required');
    if (!input.organizationId) throw invalid('organizationId is required');
    if (!input.recipientNormalized || !EMAIL_RE.test(input.recipientNormalized.trim())) {
      throw invalid('recipientNormalized must be a valid email address');
    }
    const body = (input as { body?: unknown }).body;
    if (typeof body !== 'string' || body.trim().length === 0) throw invalid('Email dispatches require non-empty body');
  }
}

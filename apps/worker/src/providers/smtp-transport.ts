/**
 * SMTP transport and mailbox daily quota for the outreach worker.
 * The provider logic (message building, error mapping) lives in @leadmate/core.
 */
import nodemailer from 'nodemailer';
import type { Redis } from 'ioredis';
import type { SmtpTransport, SmtpMessage } from '@leadmate/core';

export interface SmtpTransportSettings {
  host: string;
  port: number;
  /** TLS from the first byte (port 465). Defaults to true for 465, STARTTLS otherwise. */
  secure?: boolean;
  user: string;
  pass: string;
  timeoutMs: number;
}

export function createNodemailerTransport(settings: SmtpTransportSettings): SmtpTransport {
  const secure = settings.secure ?? settings.port === 465;
  const transporter = nodemailer.createTransport({
    host: settings.host,
    port: settings.port,
    secure,
    requireTLS: !secure,
    auth: { user: settings.user, pass: settings.pass },
    connectionTimeout: settings.timeoutMs,
    greetingTimeout: settings.timeoutMs,
    socketTimeout: settings.timeoutMs,
    tls: { minVersion: 'TLSv1.2' }
  });
  return {
    async sendMail(message: SmtpMessage) {
      const info = await transporter.sendMail({
        from: message.from,
        to: message.to,
        replyTo: message.replyTo,
        subject: message.subject,
        text: message.text,
        ...(message.html ? { html: message.html } : {}),
        messageId: message.messageId,
        inReplyTo: message.inReplyTo,
        references: message.references,
        headers: { ...message.headers }
      });
      return { messageId: info.messageId, accepted: info.accepted, rejected: info.rejected, response: info.response };
    }
  };
}

/**
 * Counts sends per mailbox per UTC day in Redis. Returns false once the
 * limit is reached (the count is not increased past it).
 */
export function createRedisDailyQuota(
  redis: Pick<Redis, 'incr' | 'decr' | 'expire'>,
  mailbox: string,
  limit: number,
  prefix: string,
  now: () => Date = () => new Date()
): () => Promise<boolean> {
  return async () => {
    const day = now().toISOString().slice(0, 10);
    const key = `${prefix}:smtp-daily:${mailbox.toLowerCase()}:${day}`;
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, 2 * 24 * 3600);
    if (count > limit) {
      await redis.decr(key);
      return false;
    }
    return true;
  };
}

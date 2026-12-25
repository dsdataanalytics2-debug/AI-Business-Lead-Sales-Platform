/**
 * Amazon SES events delivered over Amazon SNS (HTTPS subscription).
 *
 * - `verifySnsMessage` checks the SNS signature with the signing certificate.
 *   The certificate URL must be HTTPS on `sns.<region>.amazonaws.com`, ending
 *   in `.pem`; it is fetched through `fetchSnsCertificate`, which pins the
 *   DNS answer after the SSRF check, follows no redirect and caps size/time.
 * - `parseSesEvent` reads the SES event JSON (configuration-set event
 *   publishing uses `eventType`, identity notifications use `notificationType`).
 *
 * Our emails carry `X-SES-MESSAGE-TAGS: lm_id=<message or delivery id>`, so the
 * event names the row it belongs to without trusting any address in it.
 */
import https from 'node:https';
import { createVerify, X509Certificate, type KeyObject } from 'node:crypto';
import { resolveAndValidateHost, type DnsLookupFn, defaultDnsLookup } from '../analysis/ssrf-guard.js';
import { createPinnedLookup } from '../analysis/website-analyzer.js';

export interface SnsEnvelope {
  readonly Type: 'Notification' | 'SubscriptionConfirmation' | 'UnsubscribeConfirmation';
  readonly MessageId: string;
  readonly TopicArn: string;
  readonly Message: string;
  readonly Timestamp: string;
  readonly SignatureVersion: string;
  readonly Signature: string;
  readonly SigningCertURL: string;
  readonly Subject?: string;
  readonly SubscribeURL?: string;
  readonly Token?: string;
}

const SNS_TYPES = ['Notification', 'SubscriptionConfirmation', 'UnsubscribeConfirmation'];
const SNS_HOST_RE = /^sns\.[a-z0-9-]+\.amazonaws\.com$/;

/** Parses and shape-checks an SNS HTTP body; null when it is not an SNS message. */
export function parseSnsEnvelope(raw: string): SnsEnvelope | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  const str = (k: string) => typeof d[k] === 'string' && (d[k] as string).length > 0;
  if (!SNS_TYPES.includes(d.Type as string)) return null;
  for (const k of ['MessageId', 'TopicArn', 'Message', 'Timestamp', 'SignatureVersion', 'Signature', 'SigningCertURL']) {
    if (!str(k)) return null;
  }
  if (d.Type !== 'Notification' && (!str('SubscribeURL') || !str('Token'))) return null;
  return d as unknown as SnsEnvelope;
}

/** True for https://sns.<region>.amazonaws.com/... with no port or credentials. */
export function isAllowedSnsUrl(value: string, opts: { requirePem?: boolean } = {}): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.port !== '' || url.username || url.password) return false;
  if (!SNS_HOST_RE.test(url.hostname)) return false;
  if (opts.requirePem && !url.pathname.endsWith('.pem')) return false;
  return true;
}

/** The exact string SNS signs (fields in this order, each "Name\nValue\n"). */
export function snsStringToSign(env: SnsEnvelope): string {
  const fields =
    env.Type === 'Notification'
      ? ['Message', 'MessageId', ...(env.Subject !== undefined ? ['Subject'] : []), 'Timestamp', 'TopicArn', 'Type']
      : ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'];
  return fields.map((f) => `${f}\n${(env as unknown as Record<string, string>)[f]}\n`).join('');
}

/** Checks the signature with a public key (SignatureVersion 1 = SHA1, 2 = SHA256). */
export function verifySnsSignatureWithKey(env: SnsEnvelope, publicKey: KeyObject): boolean {
  const algorithm = env.SignatureVersion === '1' ? 'RSA-SHA1' : env.SignatureVersion === '2' ? 'RSA-SHA256' : null;
  if (!algorithm) return false;
  try {
    const verifier = createVerify(algorithm);
    verifier.update(snsStringToSign(env), 'utf8');
    return verifier.verify(publicKey, env.Signature, 'base64');
  } catch {
    return false;
  }
}

export function verifySnsSignatureWithCert(env: SnsEnvelope, certPem: string): boolean {
  try {
    const cert = new X509Certificate(certPem);
    const now = Date.now();
    if (now < Date.parse(cert.validFrom) || now > Date.parse(cert.validTo)) return false;
    return verifySnsSignatureWithKey(env, cert.publicKey);
  } catch {
    return false;
  }
}

const CERT_MAX_BYTES = 16 * 1024;
const FETCH_TIMEOUT_MS = 5000;

/** GET over HTTPS to an allowed SNS URL: SSRF check, pinned DNS, no redirects, size and time caps. */
export async function snsHttpsGet(
  value: string,
  opts: { requirePem?: boolean; dnsLookup?: DnsLookupFn; maxBytes?: number } = {}
): Promise<string> {
  if (!isAllowedSnsUrl(value, { requirePem: opts.requirePem })) throw new Error('URL is not an Amazon SNS address');
  const url = new URL(value);
  const target = await resolveAndValidateHost(url.hostname, opts.dnsLookup ?? defaultDnsLookup);
  if (!target.success || !target.pinnedIp) throw new Error('Amazon SNS host could not be resolved safely');
  const maxBytes = opts.maxBytes ?? CERT_MAX_BYTES;

  return new Promise<string>((resolve, reject) => {
    const req = https.request(
      {
        hostname: url.hostname,
        port: 443,
        path: url.pathname + url.search,
        method: 'GET',
        headers: { 'User-Agent': 'LeadMate-SES-Webhook/1.0', Host: url.host },
        lookup: createPinnedLookup(target.pinnedIp!, target.family ?? 4) as never,
        servername: url.hostname,
        rejectUnauthorized: true,
        timeout: FETCH_TIMEOUT_MS
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`Amazon SNS answered ${res.statusCode}`));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) {
            req.destroy(new Error('Amazon SNS response too large'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        res.on('error', reject);
      }
    );
    req.on('timeout', () => req.destroy(new Error('Amazon SNS request timed out')));
    req.on('error', reject);
    req.end();
  });
}

export type SnsCertificateFetcher = (url: string) => Promise<string>;

export class SnsMessageVerifier {
  private readonly cache = new Map<string, string>();

  constructor(private readonly fetchCertificate: SnsCertificateFetcher = (url) => snsHttpsGet(url, { requirePem: true })) {}

  async verify(env: SnsEnvelope): Promise<boolean> {
    if (!isAllowedSnsUrl(env.SigningCertURL, { requirePem: true })) return false;
    if (env.SubscribeURL !== undefined && !isAllowedSnsUrl(env.SubscribeURL)) return false;
    let pem = this.cache.get(env.SigningCertURL);
    if (!pem) {
      try {
        pem = await this.fetchCertificate(env.SigningCertURL);
      } catch {
        return false;
      }
      if (this.cache.size > 20) this.cache.clear();
      this.cache.set(env.SigningCertURL, pem);
    }
    return verifySnsSignatureWithCert(env, pem);
  }
}

export type SesEventKind = 'BOUNCE' | 'COMPLAINT' | 'DELIVERY' | 'REJECT' | 'OTHER';

export interface ParsedSesEvent {
  readonly kind: SesEventKind;
  /** Our row id from the `lm_id` message tag, when present. */
  readonly leadmateId: string | null;
  /** Message-ID header we set (`<id@domain>`), when SES included headers. */
  readonly messageIdHeader: string | null;
  readonly permanentBounce: boolean;
  /** Enhanced status of the first bounced recipient, e.g. "5.1.1". */
  readonly status: string | null;
  readonly occurredAt: Date | null;
}

const ID_RE = /^[A-Za-z0-9-]{8,64}$/;

export function parseSesEvent(messageJson: string): ParsedSesEvent | null {
  let data: Record<string, any>;
  try {
    data = JSON.parse(messageJson);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const type = String(data.eventType ?? data.notificationType ?? '');
  const kind: SesEventKind =
    type === 'Bounce' ? 'BOUNCE' : type === 'Complaint' ? 'COMPLAINT' : type === 'Delivery' ? 'DELIVERY' : type === 'Reject' ? 'REJECT' : 'OTHER';

  const mail = data.mail && typeof data.mail === 'object' ? data.mail : {};
  const tag = Array.isArray(mail.tags?.lm_id) ? mail.tags.lm_id[0] : null;
  const leadmateId = typeof tag === 'string' && ID_RE.test(tag) ? tag : null;
  let messageIdHeader: string | null = null;
  if (Array.isArray(mail.headers)) {
    const h = mail.headers.find((x: any) => typeof x?.name === 'string' && x.name.toLowerCase() === 'message-id');
    if (typeof h?.value === 'string') messageIdHeader = h.value.slice(0, 300);
  }
  if (!messageIdHeader && typeof mail.commonHeaders?.messageId === 'string') {
    messageIdHeader = mail.commonHeaders.messageId.slice(0, 300);
  }

  const bounce = data.bounce ?? {};
  const firstRecipient = Array.isArray(bounce.bouncedRecipients) ? bounce.bouncedRecipients[0] : null;
  const status = typeof firstRecipient?.status === 'string' && /^\d\.\d{1,3}\.\d{1,3}$/.test(firstRecipient.status) ? firstRecipient.status : null;
  const when = data.bounce?.timestamp ?? data.complaint?.timestamp ?? data.delivery?.timestamp ?? mail.timestamp;
  const occurredAt = typeof when === 'string' && !Number.isNaN(Date.parse(when)) ? new Date(when) : null;

  return {
    kind,
    leadmateId,
    messageIdHeader,
    permanentBounce: kind === 'BOUNCE' && bounce.bounceType === 'Permanent',
    status,
    occurredAt
  };
}

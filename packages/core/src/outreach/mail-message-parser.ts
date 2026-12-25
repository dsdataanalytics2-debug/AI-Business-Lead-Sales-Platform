/**
 * Minimal reader for a raw RFC 822 email (as fetched over IMAP): the headers
 * a reply matcher needs and the plain text of the body. Handles multipart
 * messages, base64 and quoted-printable, charsets Node knows (utf-8, latin1,
 * ascii, utf-16le) and RFC 2047 encoded words in headers. HTML-only bodies are
 * turned into text by removing tags. No mailbox access, no dependency.
 */

const MAX_SOURCE_CHARS = 1024 * 1024;
const MAX_TEXT_CHARS = 20_000;
const MAX_DEPTH = 5;

export interface ParsedMailMessage {
  readonly messageId: string | null;
  readonly inReplyTo: string[];
  readonly references: string[];
  /** Bare address of the sender, lowercased. */
  readonly fromEmail: string | null;
  readonly subject: string | null;
  readonly date: Date | null;
  readonly text: string;
  /** Out-of-office and other automatic answers (RFC 3834 and common headers). */
  readonly isAutoReply: boolean;
}

type Headers = Map<string, string>;

function splitHeadBody(source: string): { head: string; body: string } {
  const m = /\r?\n\r?\n/.exec(source);
  return m ? { head: source.slice(0, m.index), body: source.slice(m.index + m[0].length) } : { head: source, body: '' };
}

function parseHeaders(head: string): Headers {
  const headers: Headers = new Map();
  const unfolded = head.replace(/\r?\n[ \t]+/g, ' ');
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (!headers.has(name)) headers.set(name, line.slice(colon + 1).trim());
  }
  return headers;
}

function toNodeEncoding(charset: string | undefined): BufferEncoding {
  const c = (charset ?? 'utf-8').toLowerCase().replace(/^"|"$/g, '');
  if (c === 'utf-8' || c === 'utf8') return 'utf8';
  if (c === 'us-ascii' || c === 'ascii') return 'latin1';
  if (c === 'iso-8859-1' || c === 'latin1' || c === 'windows-1252' || c === 'cp1252' || c === 'iso-8859-15') return 'latin1';
  if (c === 'utf-16le' || c === 'utf-16') return 'utf16le';
  return 'utf8';
}

function decodeQuotedPrintableBytes(input: string): Buffer {
  const soft = input.replace(/=\r?\n/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < soft.length; i++) {
    const ch = soft[i];
    if (ch === '=' && /^[0-9A-Fa-f]{2}$/.test(soft.slice(i + 1, i + 3))) {
      bytes.push(parseInt(soft.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      const code = ch.charCodeAt(0);
      if (code < 256) bytes.push(code);
      else bytes.push(...Buffer.from(ch, 'utf8'));
    }
  }
  return Buffer.from(bytes);
}

/** "=?utf-8?B?...?=" and "=?iso-8859-1?Q?...?=" → text. */
export function decodeMimeWords(value: string): string {
  return value
    .replace(/(=\?[^?]+\?[BbQq]\?[^?]*\?=)\s+(?==\?)/g, '$1')
    .replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_all, charset: string, enc: string, text: string) => {
      try {
        const bytes =
          enc.toUpperCase() === 'B' ? Buffer.from(text, 'base64') : decodeQuotedPrintableBytes(text.replace(/_/g, ' '));
        return bytes.toString(toNodeEncoding(charset));
      } catch {
        return text;
      }
    });
}

function param(value: string | undefined, name: string): string | undefined {
  if (!value) return undefined;
  const m = new RegExp(`(?:^|;)\\s*${name}\\s*=\\s*("([^"]*)"|[^;\\s]+)`, 'i').exec(value);
  return m ? (m[2] ?? m[1]) : undefined;
}

function decodeBody(body: string, headers: Headers): string {
  const encoding = (headers.get('content-transfer-encoding') ?? '').toLowerCase();
  const charset = param(headers.get('content-type'), 'charset');
  let bytes: Buffer;
  if (encoding === 'base64') bytes = Buffer.from(body.replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
  else if (encoding === 'quoted-printable') bytes = decodeQuotedPrintableBytes(body);
  else bytes = Buffer.from(body, 'latin1');
  return bytes.toString(toNodeEncoding(charset));
}

function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
}

/** Finds the best text of a part: text/plain first, else text/html as text. */
function extractText(headers: Headers, body: string, depth: number): { plain: string | null; html: string | null } {
  const type = (headers.get('content-type') ?? 'text/plain').toLowerCase();
  const disposition = (headers.get('content-disposition') ?? '').toLowerCase();
  if (disposition.startsWith('attachment')) return { plain: null, html: null };
  if (type.startsWith('multipart/') && depth < MAX_DEPTH) {
    const boundary = param(headers.get('content-type'), 'boundary');
    if (!boundary) return { plain: null, html: null };
    const parts = body.split(new RegExp(`\\r?\\n?--${boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:--)?\\s*\\r?\\n?`));
    let plain: string | null = null;
    let html: string | null = null;
    for (const part of parts) {
      if (!part.trim()) continue;
      const { head, body: partBody } = splitHeadBody(part);
      const inner = extractText(parseHeaders(head), partBody, depth + 1);
      plain = plain ?? inner.plain;
      html = html ?? inner.html;
    }
    return { plain, html };
  }
  if (type.startsWith('text/plain')) return { plain: decodeBody(body, headers), html: null };
  if (type.startsWith('text/html')) return { plain: null, html: htmlToText(decodeBody(body, headers)) };
  return { plain: null, html: null };
}

function messageIds(value: string | undefined): string[] {
  return value ? Array.from(value.matchAll(/<[^<>\s]+>/g)).map((m) => m[0]) : [];
}

function bareAddress(value: string | undefined): string | null {
  if (!value) return null;
  const m = /<([^<>\s]+@[^<>\s]+)>/.exec(value) ?? /([^\s<>"',;]+@[^\s<>"',;]+)/.exec(value);
  return m ? m[1].toLowerCase() : null;
}

const AUTO_SUBJECT = /^(auto(matic)?[ -]?(reply|response)|out of (the )?office|abwesenheit|automatische antwort|réponse automatique|absence|fuera de la oficina|respuesta automática|risposta automatica|afwezig|automatisch antwoord)/i;

export function parseMailMessage(rawSource: string): ParsedMailMessage {
  const source = rawSource.length > MAX_SOURCE_CHARS ? rawSource.slice(0, MAX_SOURCE_CHARS) : rawSource;
  const { head, body } = splitHeadBody(source);
  const headers = parseHeaders(head);
  const subject = headers.has('subject') ? decodeMimeWords(headers.get('subject')!).slice(0, 500) : null;
  const dateValue = headers.get('date');
  const date = dateValue && !Number.isNaN(Date.parse(dateValue)) ? new Date(dateValue) : null;
  const { plain, html } = extractText(headers, body, 0);
  const text = (plain ?? html ?? '').replace(/\r\n/g, '\n').trim().slice(0, MAX_TEXT_CHARS);

  const autoSubmitted = (headers.get('auto-submitted') ?? '').toLowerCase();
  const precedence = (headers.get('precedence') ?? '').toLowerCase();
  const isAutoReply =
    (autoSubmitted !== '' && autoSubmitted !== 'no') ||
    headers.has('x-autoreply') ||
    headers.has('x-autorespond') ||
    ['auto_reply', 'bulk', 'junk', 'list'].includes(precedence) ||
    AUTO_SUBJECT.test(subject ?? '');

  return {
    messageId: messageIds(headers.get('message-id'))[0] ?? null,
    inReplyTo: messageIds(headers.get('in-reply-to')),
    references: messageIds(headers.get('references')),
    fromEmail: bareAddress(headers.get('from')),
    subject,
    date,
    text,
    isAutoReply
  };
}

const QUOTE_INTRO = /^(On|Am|Le|El|Il|Op)\s.+\b(wrote|schrieb|a écrit|escribió|ha scritto|schreef).*:\s*$/i;
const HEADER_FROM = /^\*?(From|Von|De|Da|Van)\s?:\*?\s/i;
const HEADER_NEXT =
  /^\*?(Sent|Date|To|Subject|Gesendet|Datum|An|Betreff|Envoyé|À|Objet|Enviado|Fecha|Para|Asunto|Inviato|Data|A|Oggetto|Verzonden|Aan|Onderwerp)\s?:/i;

/** Removes the quoted earlier email ("On ... wrote:", "> " lines, forwarded headers) from a reply. */
export function stripQuotedReply(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const next = (lines[i + 1] ?? '').trim();
    if (line.startsWith('>')) break;
    // 'On <date>, <name> wrote:' and 'Am <date> schrieb <name>:' (the name may come after the verb)
    if (QUOTE_INTRO.test(line)) break;
    // The same line wrapped onto two lines by the mail program.
    if (/\d/.test(line) && !QUOTE_INTRO.test(next) && QUOTE_INTRO.test(`${line} ${next}`)) break;
    if (/^-{2,}\s*(Original Message|Ursprüngliche Nachricht|Message d'origine|Mensaje original|Messaggio originale|Oorspronkelijk bericht)/i.test(line)) break;
    if (/^_{10,}$/.test(line)) break;
    if (HEADER_FROM.test(line) && lines.slice(i + 1, i + 4).some((l) => HEADER_NEXT.test(l.trim()))) break;
    out.push(lines[i]);
  }
  return out.join('\n').trim();
}

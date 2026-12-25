/**
 * M10 step E, pure: what a person actually wrote in a reply, whether they ask
 * us to stop, and what the reply is about.
 *
 * The reply often contains a copy of our own email, whose footer talks about
 * unsubscribing. That copy must never count as the contact opting out, so
 * quoted text, our footer and lines of the email we sent are removed first.
 */
import type { ReplyClassificationCategory } from '@leadmate/shared';
import { classifyInboundReply } from '../outreach/reply-classifier.js';
import { stripQuotedReply } from '../outreach/mail-message-parser.js';

/** Fixed sentences of the footer added by the SMTP provider. */
const FOOTER_MARKERS = ['you received this email because your business contact is listed', 'to stop receiving emails from us:'];

function cutAtFooter(text: string): string {
  const lower = text.toLowerCase();
  const positions = FOOTER_MARKERS.map((m) => lower.indexOf(m)).filter((i) => i >= 0);
  return positions.length ? text.slice(0, Math.min(...positions)) : text;
}

export function ownReplyText(text: string, sentBody?: string | null): string {
  let own = stripQuotedReply(text);
  // The answer is below the quoted email: keep every line that is not quoted.
  if (!own) own = text.split('\n').filter((l) => !/^\s*>/.test(l)).join('\n');
  own = cutAtFooter(own);
  const sentLines = new Set(
    (sentBody ?? '')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length >= 12)
  );
  return own
    .split('\n')
    .filter((l) => !sentLines.has(l.trim()))
    .join('\n')
    .trim();
}

/**
 * Requests to stop, in the languages of the markets we email. Suppressing one
 * contact too many is the safe mistake; emailing someone who said stop is not.
 */
const OPT_OUT: readonly RegExp[] = [
  // English
  /\bunsubscribe\b/i,
  /\bopt(?:ing)?[\s-]*out\b/i,
  /\b(?:remove|take|delete)\s+(?:me|us|my|our)\b/i,
  /\bleave\s+(?:me|us)\s+alone\b/i,
  /\bstop\s+(?:sending|emailing|e-mailing|mailing|contacting|messaging|writing|spamming)\b/i,
  /\b(?:do\s+not|don['’]?t|never)\s+(?:e-?mail|contact|write|message|send|call)\b/i,
  /\bno\s+(?:more|further)\s+(?:e-?mails?|messages?|mails?|contact)\b/i,
  // German
  /\b(?:abmelden|abbestellen|austragen)\b/i,
  /\bkeine\s+(?:weiteren?\s+)?(?:e-?mails?|mails?|werbung|nachrichten|newsletter)\b/i,
  /\bnicht\s+(?:mehr|weiter|erneut)\s+(?:kontaktieren|anschreiben|schreiben|belästigen)\b/i,
  /\b(?:aus\s+(?:ihrem|dem|eurem)\s+verteiler|löschen\s+sie\s+(?:meine|unsere))\b/i,
  /\bwiderspreche\b/i,
  // French
  /d[ée]s(?:abonn|inscri)/i,
  /\bne\s+(?:(?:me|nous)\s+)?(?:contactez|contacter|[ée]crivez|envoyez)\s+plus\b/i,
  /\b(?:retirez|supprimez)[\s-]+(?:moi|nous|mes|nos|mon|notre)\b/i,
  // Spanish
  /\b(?:darme|darnos|dar|dame|denme)\s+de\s+baja\b/i,
  /\bno\s+(?:me|nos)\s+(?:contacten|contacte|env[ií]en|env[ií]e|escriban|escriba)\b/i,
  // Italian
  /\b(?:cancellatemi|cancellami|cancellateci|disiscriver\w*|disiscrizione)\b/i,
  /\bnon\s+(?:contattatemi|contattateci|scrivetemi|inviatemi|inviateci)\b/i,
  // Dutch
  /\b(?:uitschrijven|afmelden)\b/i,
  /\bgeen\s+(?:e-?mails?|mails?|reclame)\s+meer\b/i
];

/** The whole reply is just the keyword, e.g. "STOP" or "Stop, thanks". */
const OPT_OUT_ALONE = /^\s*["'“”]?(?:please\s+|bitte\s+)?stop{1,2}["'“”]?(?:[\s,.!-]*(?:please|thanks?|thank\s+you|bitte|danke|merci))?[\s.!]*$/i;

export function isOptOutReply(ownText: string): boolean {
  if (!ownText.trim()) return false;
  if (OPT_OUT_ALONE.test(ownText) || OPT_OUT.some((re) => re.test(ownText))) return true;
  return classifyInboundReply(ownText).matchedSignals.includes('BN_OPT_OUT');
}

/** What a person's reply is about. `ownText` comes from ownReplyText. */
export function classifyCampaignReply(ownText: string): ReplyClassificationCategory {
  if (isOptOutReply(ownText)) return 'UNSUBSCRIBE';
  const { classification } = classifyInboundReply(ownText);
  if (classification !== 'UNSUBSCRIBE') return classification;
  // Only the loose word "stop" matched ("stop by our shop"): a person reads it.
  const rest = classifyInboundReply(ownText.replace(/\bstop\b/gi, ' ')).classification;
  return rest === 'UNSUBSCRIBE' ? 'UNCLASSIFIED' : rest;
}

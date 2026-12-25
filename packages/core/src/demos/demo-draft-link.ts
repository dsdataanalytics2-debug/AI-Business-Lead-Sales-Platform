/**
 * Adds a Demo Library link to a generated draft, deterministically and for any provider.
 * The draft stays a DRAFT: a person still reviews and approves it before anything is sent.
 */

export interface DraftDemoLink {
  title: string;
  url: string;
}

export type DraftLanguage = 'ENGLISH' | 'BANGLA' | 'MIXED';

const LEAD_IN: Record<DraftLanguage, string> = {
  ENGLISH: 'You can see a short demo here',
  MIXED: 'You can see a short demo here',
  BANGLA: 'এখানে একটি ছোট ডেমো দেখতে পারেন'
};

/** The paragraph added to the draft: a lead-in with the demo title, then the bare link on its own line. */
export function formatDemoLinkParagraph(demo: DraftDemoLink, language: DraftLanguage): string {
  const title = demo.title.replace(/\s+/g, ' ').trim();
  return `${LEAD_IN[language] ?? LEAD_IN.ENGLISH} (${title}):\n${demo.url.trim()}`;
}

/**
 * Puts the demo paragraph before the last paragraph (usually the sign-off),
 * or at the end when the text has a single paragraph. Text that already
 * contains the link is returned unchanged.
 */
export function appendDemoLinkToDraft(text: string, demo: DraftDemoLink, language: DraftLanguage): string {
  const url = demo.url.trim();
  if (text.includes(url)) return text;

  const paragraph = formatDemoLinkParagraph(demo, language);
  const trimmed = text.replace(/\s+$/, '');
  const parts = trimmed.split(/\n\s*\n/);
  if (parts.length < 2) return `${trimmed}\n\n${paragraph}`;

  const last = parts.pop() as string;
  return [...parts, paragraph, last].join('\n\n');
}

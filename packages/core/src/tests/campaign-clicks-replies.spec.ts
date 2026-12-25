/**
 * M10 step D, pure parts: signed click tokens, link rewriting, the mail
 * parser used for replies, and matching reply headers to campaign emails.
 */
import { describe, it, expect } from 'vitest';
import {
  createCampaignClickToken,
  deriveCampaignClickSecret,
  rewriteCampaignLinks,
  verifyCampaignClickToken,
  MAX_TRACKED_LINKS
} from '../campaigns/campaign-links.js';
import { referencedCampaignMessageIds, referencedSesMessageIds } from '../campaigns/campaign-replies.js';
import { computeCampaignApprovalHash } from '../campaigns/campaign-approval.js';
import { sesMessageIdFromResponse } from '../outreach/smtp-email-provider.js';
import { decodeMimeWords, parseMailMessage, stripQuotedReply } from '../outreach/mail-message-parser.js';

const SECRET = deriveCampaignClickSecret('u'.repeat(40));
const MSG = '3f2b8c1e-4a5d-4e6f-8a7b-9c0d1e2f3a4b';

describe('click tokens', () => {
  it('round-trips and is bound to the message and the link position', () => {
    const token = createCampaignClickToken(MSG, 2, SECRET);
    expect(verifyCampaignClickToken(token, SECRET)).toEqual({ messageId: MSG, position: 2 });
    const [id, , sig] = token.split('.');
    expect(verifyCampaignClickToken(`${id}.3.${sig}`, SECRET)).toBeNull();
    expect(verifyCampaignClickToken(token, deriveCampaignClickSecret('v'.repeat(40)))).toBeNull();
    expect(verifyCampaignClickToken(token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A'), SECRET)).toBeNull();
    expect(verifyCampaignClickToken('not-a-token', SECRET)).toBeNull();
    expect(verifyCampaignClickToken('x'.repeat(500), SECRET)).toBeNull();
  });

  it('derives a click key different from the unsubscribe key', () => {
    expect(SECRET).not.toBe('u'.repeat(40));
    expect(deriveCampaignClickSecret('u'.repeat(40))).toBe(SECRET);
  });
});

describe('link rewriting', () => {
  const opts = { baseUrl: 'https://app.example.test/', secret: SECRET, messageId: MSG };

  it('rewrites http(s) links, keeps trailing punctuation, and records the originals in order', () => {
    const body = 'See https://shop.example.com/demo?x=1. Or http://example.org/a, thanks!\nPlain text stays.';
    const out = rewriteCampaignLinks(body, opts);
    expect(out.links).toEqual([
      { position: 0, url: 'https://shop.example.com/demo?x=1' },
      { position: 1, url: 'http://example.org/a' }
    ]);
    expect(out.body).not.toContain('shop.example.com');
    expect(out.body).toMatch(/^See https:\/\/app\.example\.test\/api\/v1\/c\/[^\s]+\. Or https:\/\/app\.example\.test\/api\/v1\/c\/[^\s]+, thanks!/);
    expect(out.body).toContain('\nPlain text stays.');
    const token = out.body.split('/api/v1/c/')[1].split('.').slice(0, 3).join('.');
    expect(verifyCampaignClickToken(token, SECRET)).toEqual({ messageId: MSG, position: 0 });
  });

  it('leaves a body without links unchanged and caps the number of tracked links', () => {
    expect(rewriteCampaignLinks('No links here, mailto:a@b.c', opts)).toEqual({ body: 'No links here, mailto:a@b.c', links: [] });
    const many = Array.from({ length: MAX_TRACKED_LINKS + 5 }, (_, i) => `https://e.example/${i}`).join(' ');
    const out = rewriteCampaignLinks(many, opts);
    expect(out.links).toHaveLength(MAX_TRACKED_LINKS);
    expect(out.body).toContain(`https://e.example/${MAX_TRACKED_LINKS + 4}`);
  });

  it('turning click tracking off changes the approval hash', () => {
    const base = {
      name: 'C',
      productId: null,
      demoLibraryItemId: null,
      allowedCountries: ['DE'],
      unknownBasisPolicy: 'BLOCK',
      dailyLimit: 50,
      steps: [{ stepNumber: 1, delayDays: 0, subjectTemplate: 'S', bodyTemplate: 'B' }],
      readyLeadIds: []
    };
    expect(computeCampaignApprovalHash({ ...base, trackClicks: true })).not.toBe(
      computeCampaignApprovalHash({ ...base, trackClicks: false })
    );
  });
});

describe('mail parser', () => {
  it('reads a plain reply: ids, sender, encoded subject, quoted text removed', () => {
    const raw = [
      'From: "Jürgen Müller" <J.Mueller@Kunde.example>',
      'To: sales@ours.example',
      'Subject: =?UTF-8?B?UmU6IEdyw7zDn2U=?=',
      'Message-ID: <abc123@kunde.example>',
      `In-Reply-To: <${MSG}@ours.example>`,
      `References: <first@ours.example>\r\n <${MSG}@ours.example>`,
      'Date: Wed, 23 Dec 2026 10:00:00 +0100',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Ja, gerne. Rufen Sie mich an.',
      '',
      'Am Di., 22. Dez. 2026 um 09:00 schrieb Sales <sales@ours.example>:',
      '> Hallo'
    ].join('\r\n');
    const m = parseMailMessage(raw);
    expect(m.fromEmail).toBe('j.mueller@kunde.example');
    expect(m.subject).toBe('Re: Grüße');
    expect(m.messageId).toBe('<abc123@kunde.example>');
    expect(m.inReplyTo).toEqual([`<${MSG}@ours.example>`]);
    expect(m.references).toHaveLength(2);
    expect(m.date?.toISOString()).toBe('2026-12-23T09:00:00.000Z');
    expect(m.isAutoReply).toBe(false);
    expect(stripQuotedReply(m.text)).toBe('Ja, gerne. Rufen Sie mich an.');
  });

  it('decodes multipart with base64 and quoted-printable parts, preferring text/plain', () => {
    const raw = [
      'From: a@b.example',
      'Subject: Re: hi',
      'Content-Type: multipart/alternative; boundary="XYZ"',
      '',
      '--XYZ',
      'Content-Type: text/html; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from('<p>Hello <b>HTML</b></p>').toString('base64'),
      '--XYZ',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      'Gr=C3=BC=C3=9Fe aus Berlin, sehr gerne=',
      ' weiter.',
      '--XYZ--'
    ].join('\r\n');
    expect(parseMailMessage(raw).text).toBe('Grüße aus Berlin, sehr gerne weiter.');
  });

  it('falls back to the HTML part as text', () => {
    const raw = ['From: a@b.example', 'Content-Type: text/html', '', '<div>Yes&nbsp;please<br>call me</div>'].join('\r\n');
    expect(parseMailMessage(raw).text.replace(/\s+/g, ' ')).toContain('Yes please');
  });

  it('recognises automatic answers by header or subject', () => {
    expect(parseMailMessage('From: a@b.example\r\nAuto-Submitted: auto-replied\r\n\r\nAway').isAutoReply).toBe(true);
    expect(parseMailMessage('From: a@b.example\r\nAuto-Submitted: no\r\nSubject: Re: hi\r\n\r\nok').isAutoReply).toBe(false);
    expect(parseMailMessage('From: a@b.example\r\nSubject: Abwesenheitsnotiz\r\n\r\nx').isAutoReply).toBe(true);
    expect(parseMailMessage('From: a@b.example\r\nSubject: Out of Office: back Monday\r\n\r\nx').isAutoReply).toBe(true);
    expect(parseMailMessage('From: a@b.example\r\nPrecedence: bulk\r\n\r\nx').isAutoReply).toBe(true);
  });

  it('decodes encoded words (B and Q)', () => {
    expect(decodeMimeWords('=?ISO-8859-1?Q?R=E9ponse_rapide?=')).toBe('Réponse rapide');
  });
});

describe('Amazon SES message ids', () => {
  const SES_ID = '0102019a1b2c3d4e-0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0-000000';

  it('reads the id from the SMTP answer of SES, not of other mail servers', () => {
    expect(sesMessageIdFromResponse(`250 Ok ${SES_ID}`)).toBe(SES_ID);
    expect(sesMessageIdFromResponse('250 2.0.0 Ok: queued as 4XyZ1234567890abcdef')).toBeNull();
    expect(sesMessageIdFromResponse(undefined)).toBeNull();
  });

  it('finds it in reply headers whatever the domain; our own ids are not SES ids', () => {
    expect(
      referencedSesMessageIds({ inReplyTo: [`<${SES_ID}@eu-central-1.amazonses.com>`], references: [`<${MSG}@ours.example>`, '<short@x.example>'] })
    ).toEqual([SES_ID]);
  });
});

describe('reply matching headers', () => {
  it('takes only ids on our sending domain, In-Reply-To first', () => {
    const other = '11111111-2222-4333-8444-555555555555';
    const ids = referencedCampaignMessageIds(
      { inReplyTo: [`<${MSG}@ours.example>`], references: [`<${other}@ours.example>`, `<${MSG}@elsewhere.example>`] },
      'Ours.Example'
    );
    expect(ids).toEqual([MSG, other]);
    expect(referencedCampaignMessageIds({ inReplyTo: [`<${MSG}@evil.example>`], references: [] }, 'ours.example')).toEqual([]);
  });
});

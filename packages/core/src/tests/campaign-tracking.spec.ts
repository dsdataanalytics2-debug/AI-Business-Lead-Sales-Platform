import { describe, it, expect } from 'vitest';
import { canTrackOpens } from '@leadmate/shared';
import {
  campaignTrackUrl,
  cleanPdfName,
  computeCampaignApprovalHash,
  isPdf,
  rewriteCampaignLinks,
  textToHtmlEmail,
  verifyCampaignTrackToken
} from '../index.js';

const ID = '7a1e0000-0000-4000-8000-0000000000aa';
const SECRET = 'track-test-secret';
const token = (url: string) => url.split('/').pop()!;

describe('Campaign open and PDF tracking', () => {
  it('signs links per message and per kind', () => {
    const open = campaignTrackUrl('open', ID, { baseUrl: 'https://app.example.com/', secret: SECRET });
    expect(open).toMatch(/^https:\/\/app\.example\.com\/api\/v1\/o\//);
    expect(verifyCampaignTrackToken('open', token(open), SECRET)).toBe(ID);
    expect(verifyCampaignTrackToken('file', token(open), SECRET)).toBeNull();
    expect(verifyCampaignTrackToken('open', token(open), 'other')).toBeNull();
    expect(verifyCampaignTrackToken('open', token(open).replace('aa.', 'ab.'), SECRET)).toBeNull();
    expect(verifyCampaignTrackToken('open', 'x'.repeat(5000), SECRET)).toBeNull();
  });

  it('never counts opens in the EU/EEA, UK and Switzerland, or without a known country', () => {
    for (const c of ['DE', 'fr', 'GB', 'UK', 'CH', 'NO', 'IS', '', null, undefined, 'Germany']) expect(canTrackOpens(c)).toBe(false);
    for (const c of ['BD', 'US', 'AE']) expect(canTrackOpens(c)).toBe(true);
  });

  it('writes the HTML version as the same text, escaped, with working links', () => {
    const html = textToHtmlEmail('Hi <script>x</script> & co,\nsee https://a.example/x?a=1&b=2.\n', 'https://p.example/o/1');
    expect(html).toContain('Hi &lt;script&gt;x&lt;/script&gt; &amp; co,<br>');
    expect(html).toContain('<a href="https://a.example/x?a=1&amp;b=2">https://a.example/x?a=1&amp;b=2</a>.');
    expect(html).toContain('<img src="https://p.example/o/1" width="1" height="1"');
    expect(html).not.toContain('<script');
  });

  it('leaves our PDF link out of click counting', () => {
    const pdf = campaignTrackUrl('file', ID, { baseUrl: 'https://app.example.com', secret: SECRET });
    const out = rewriteCampaignLinks(`PDF: ${pdf}\nhttps://shop.example`, { baseUrl: 'https://app.example.com', secret: SECRET, messageId: ID, keepUrl: pdf });
    expect(out.body).toContain(pdf);
    expect(out.links).toEqual([{ position: 0, url: 'https://shop.example' }]);
  });

  it('checks the file content and cleans the name', () => {
    const pdf = Buffer.from(`%PDF-1.4\n${' '.repeat(200)}\n%%EOF\n`);
    expect(isPdf(pdf)).toBe(true);
    expect(isPdf(Buffer.from('<html>'.padEnd(300)))).toBe(false);
    expect(isPdf(pdf.subarray(0, 150))).toBe(false);
    expect(cleanPdfName('C:\\x\\মূল্য তালিকা.PDF')).toBe('মূল্য তালিকা.pdf');
    expect(cleanPdfName('a"\r\nX: <b>.pdf')).toBe('a X b.pdf');
    expect(cleanPdfName('')).toBe('document.pdf');
  });

  it('needs a new approval for opens or a PDF, but keeps the hash of older campaigns', () => {
    const base = { name: 'n', productId: null, demoLibraryItemId: null, allowedCountries: ['BD'], unknownBasisPolicy: 'BLOCK', dailyLimit: 1, steps: [], readyLeadIds: [] };
    const hash = computeCampaignApprovalHash(base);
    expect(computeCampaignApprovalHash({ ...base, trackOpens: false, fileId: null })).toBe(hash);
    expect(computeCampaignApprovalHash({ ...base, trackOpens: true })).not.toBe(hash);
    expect(computeCampaignApprovalHash({ ...base, fileId: 'f1' })).not.toBe(hash);
  });
});

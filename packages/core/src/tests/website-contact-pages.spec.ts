/**
 * Website email discovery in production mode (no custom fetcher):
 * - the analyzer can return the full page HTML, not just <head> metadata
 * - same-site contact / imprint pages are read after the homepage
 * - common, publicly visible obfuscation is reversed; placeholders dropped
 */
import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'events';
import { Readable } from 'stream';
import http from 'http';
import { WebsiteAnalyzer, type RequestTransportFn } from '../analysis/website-analyzer.js';
import {
  decodeCloudflareEmail,
  deobfuscateEmailText,
  extractContactsFromHtml,
  findContactPageLinks,
  inspectWebsiteContacts
} from '../analysis/website-contact-extractor.js';

type Page = { statusCode: number; body?: string; headers?: Record<string, string> };

function transport(pages: (host: string, path: string) => Page, calls: string[] = []): RequestTransportFn {
  return (options: http.RequestOptions, callback?: (res: http.IncomingMessage) => void): http.ClientRequest => {
    const req = new EventEmitter() as any;
    req.destroy = vi.fn(() => req.emit('error', new Error('TIMEOUT')));
    req.end = vi.fn(() => {
      const host = String(options.hostname);
      const path = String(options.path);
      calls.push(`${host}${path}`);
      const page = pages(host, path);
      const res = new Readable({ read() {} }) as any;
      res.statusCode = page.statusCode;
      res.headers = { 'content-type': 'text/html; charset=utf-8', ...(page.headers || {}) };
      callback?.(res);
      if (page.body) res.push(Buffer.from(page.body, 'utf8'));
      res.push(null);
    });
    return req;
  };
}

const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];

function cloudflareEncode(email: string, key = 0x42): string {
  const hex = (n: number) => n.toString(16).padStart(2, '0');
  return hex(key) + [...email].map((c) => hex(c.charCodeAt(0) ^ key)).join('');
}

const HOME = `<!doctype html><html><head><title>Shop GmbH</title></head><body>
  <nav><a href="/impressum">Impressum</a> <a href="/ueber-uns">Über uns</a>
  <a href="https://other-site.example/contact">Partner contact</a></nav>
  <main>Welcome</main>
  <footer><a href="mailto:hello%40shop.de?subject=Hi">Write to us</a></footer>
</body></html>`;

const IMPRESSUM = `<html><head><title>Impressum</title></head><body>
  <p>Verantwortlich: Max Muster</p>
  <p>E-Mail: info [at] shop [dot] de</p>
</body></html>`;

describe('WebsiteAnalyzer includeHtml mode', () => {
  it('returns the body past </head> only when asked', async () => {
    const analyzer = new WebsiteAnalyzer({
      dnsLookup: publicDns,
      httpsRequest: transport(() => ({ statusCode: 200, body: HOME }))
    });

    const metadataOnly = await analyzer.analyze('https://shop.de');
    expect(metadataOnly.pageTitle).toBe('Shop GmbH');
    expect(metadataOnly.html).toBeUndefined();

    const full = await analyzer.analyze('https://shop.de', { includeHtml: true });
    expect(full.html).toContain('mailto:hello%40shop.de');
    expect(full.pageTitle).toBe('Shop GmbH');
  });
});

describe('inspectWebsiteContacts (production path)', () => {
  it('finds footer and imprint emails, keeps per-page provenance, never leaves the site', async () => {
    const calls: string[] = [];
    const result = await inspectWebsiteContacts('https://shop.de', {
      dnsLookup: publicDns,
      httpsRequest: transport((host, path) => {
        if (host === 'shop.de' && path === '/') return { statusCode: 200, body: HOME };
        if (host === 'shop.de' && path === '/impressum') return { statusCode: 200, body: IMPRESSUM };
        if (host === 'shop.de' && path === '/ueber-uns') return { statusCode: 200, body: '<html><body>About</body></html>' };
        return { statusCode: 404 };
      }, calls)
    });

    const emails = result.contacts.filter((c) => c.type === 'EMAIL');
    expect(emails.map((e) => e.value).sort()).toEqual(['hello@shop.de', 'info@shop.de']);
    expect(emails.find((e) => e.value === 'hello@shop.de')?.sourceUrl).toBe('https://shop.de/');
    expect(emails.find((e) => e.value === 'info@shop.de')?.sourceUrl).toBe('https://shop.de/impressum');

    expect(calls).toEqual(['shop.de/', 'shop.de/impressum', 'shop.de/ueber-uns']);
    expect(calls.some((c) => c.startsWith('other-site.example'))).toBe(false);
  });

  it('respects maxContactPages = 0 (homepage only)', async () => {
    const calls: string[] = [];
    await inspectWebsiteContacts('https://shop.de', {
      dnsLookup: publicDns,
      maxContactPages: 0,
      httpsRequest: transport(() => ({ statusCode: 200, body: HOME }), calls)
    });
    expect(calls).toEqual(['shop.de/']);
  });

  it('still blocks private addresses (SSRF)', async () => {
    const calls: string[] = [];
    const result = await inspectWebsiteContacts('https://intranet.shop.de', {
      dnsLookup: async () => [{ address: '10.0.0.5', family: 4 }],
      httpsRequest: transport(() => ({ statusCode: 200, body: HOME }), calls)
    });
    expect(result.isSsrfBlocked).toBe(true);
    expect(result.contacts).toEqual([]);
    expect(calls).toEqual([]);
  });
});

describe('Email deobfuscation and cleanup', () => {
  it('decodes Cloudflare email protection', () => {
    expect(decodeCloudflareEmail(cloudflareEncode('sales@shop.de'))).toBe('sales@shop.de');
    expect(decodeCloudflareEmail('zz')).toBeNull();
  });

  it('reverses entity and bracket obfuscation', () => {
    expect(deobfuscateEmailText('office&#64;shop&#46;de')).toBe('office@shop.de');
    expect(deobfuscateEmailText('office (at) shop (dot) de')).toBe('office@shop.de');
    expect(deobfuscateEmailText('office{AT}shop[DOT]de')).toBe('office@shop.de');
  });

  it('extracts Cloudflare-protected, encoded-mailto and trailing-dot emails; drops placeholders', () => {
    const html = `
      <a href="/cdn-cgi/l/email-protection" data-cfemail="${cloudflareEncode('cf@shop.de')}">[email protected]</a>
      <a href="mailto:%20Team%40Shop.de">mail</a>
      <p>Write to office@shop.de.</p>
      <script>Sentry.init({dsn:"https://abc@o123.sentry.io/1"}); var x = "you@example.com";</script>`;
    const emails = extractContactsFromHtml(html, 'https://shop.de/')
      .contacts.filter((c) => c.type === 'EMAIL')
      .map((c) => c.value)
      .sort();
    expect(emails).toEqual(['cf@shop.de', 'office@shop.de', 'team@shop.de']);
  });

  it('finds the contact page on every call (no stale global regex state)', () => {
    const a = '<a href="/x">x</a><a href="/contact">c</a><a href="/about">a</a>';
    const b = '<a href="/contact-us">c</a>';
    const pagesOf = (html: string) =>
      extractContactsFromHtml(html, 'https://shop.de/').contacts.filter((c) => c.type === 'CONTACT_PAGE');
    expect(pagesOf(a)).toHaveLength(1);
    expect(pagesOf(b)).toHaveLength(1);
    expect(pagesOf(b)[0].value).toBe('https://shop.de/contact-us');
  });
});

describe('findContactPageLinks', () => {
  it('ranks imprint/contact pages first, stays on the same site, and dedupes', () => {
    const html = `
      <a href="/about">About</a>
      <a href="https://www.shop.de/kontakt#form">Kontakt</a>
      <a href="/kontakt">Kontakt again</a>
      <a href="/de/impressum/">Impressum</a>
      <a href="https://evil.example/impressum">Elsewhere</a>
      <a href="mailto:a@shop.de">mail</a>`;
    expect(findContactPageLinks(html, 'https://shop.de/', 3)).toEqual([
      'https://shop.de/de/impressum/',
      'https://www.shop.de/kontakt',
      'https://shop.de/about'
    ]);
  });
});

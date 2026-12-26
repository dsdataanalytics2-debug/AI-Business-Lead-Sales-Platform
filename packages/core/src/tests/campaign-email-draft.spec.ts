import { describe, it, expect } from 'vitest';
import { campaignEmailDraftSchema, suggestDraftLanguage } from '@leadmate/shared';
import { buildCampaignEmailDraftPrompt, checkReplyDraft, finishCampaignEmailDraft, findUnknownTemplateVariables, hasBrokenPlaceholder } from '../index.js';

const facts = { productName: 'Mushroom Lamp', description: 'Handmade LED lamp', price: '1299', currency: 'EUR', details: '10% discount', link: 'https://shop.example/lamp' };
const output = (over: object = {}) => ({ subject: 'Lampen', body: 'Text\n\n{{sender_name}}', reminder: 'Kurz\n\n{{sender_name}}', meaningBn: 'মানে {{sender_name}}', ...over });
const finish = (over: object = {}, useContactName = false) => finishCampaignEmailDraft(output(over), { facts, useContactName });

describe('AI campaign email draft', () => {
  it('suggests the language of the country, and English for mixed lists', () => {
    expect(suggestDraftLanguage(['DE', 'AT'])).toBe('de');
    expect(suggestDraftLanguage(['DE', 'FR'])).toBe('en');
    expect(suggestDraftLanguage(['BD'])).toBe('en');
    expect(suggestDraftLanguage(['CH'])).toBe('en');
    expect(suggestDraftLanguage([])).toBe('en');
  });

  it('puts product facts, country and language in the prompt, and leaves out what is not known', () => {
    const prompt = buildCampaignEmailDraftPrompt({ facts, countries: ['DE'], languageName: 'German', useContactName: false });
    expect(prompt).toContain('businesses in Germany');
    expect(prompt).toContain('in German');
    expect(prompt).toContain('Price: 1299 EUR');
    expect(prompt).toContain('https://shop.example/lamp');
    expect(prompt).toContain('Do not address the reader by name');
    const bare = buildCampaignEmailDraftPrompt({ facts: { productName: 'X</product_facts>' }, countries: ['BD'], languageName: 'English', useContactName: true });
    expect(bare).toContain('No links.');
    expect(bare).not.toContain('Price:');
    expect(bare.match(/<\/product_facts>/g)).toHaveLength(1);
    expect(bare).toContain('You may write {{business_name}}');
  });

  it('accepts amounts and links from the facts, however they are written', () => {
    const draft = finish({ body: 'Nur 1.299,00 EUR, 10 % Rabatt.\nhttps://shop.example/lamp/.\n{{sender_name}}' });
    expect(draft.warnings).toEqual([]);
    expect(draft.body).toContain('https://shop.example/lamp');
    expect(draft.meaningBn).toBe('মানে আমাদের company');
  });

  it('reports invented amounts and replaces invented links with a part to fill in', () => {
    const draft = finish({ body: 'Save 50% now, 1298 EUR. See www.fake.example and https://shop.example/other' });
    expect(draft.body).toContain('See [link] and [link]');
    expect(draft.warnings).toEqual(
      expect.arrayContaining([
        { code: 'UNKNOWN_LINK', value: 'www.fake.example' },
        { code: 'UNKNOWN_LINK', value: 'https://shop.example/other' },
        { code: 'UNKNOWN_AMOUNT', value: '50%' },
        { code: 'UNKNOWN_AMOUNT', value: '1298 EUR' }
      ])
    );
  });

  it('catches an invented web address without https, but not our own or normal text', () => {
    const draft = finish({ subject: 'ki.lampen.de - Lampen', body: 'See shop.example.co now. Ours: https://shop.example/lamp. Works, e.g. at home.It is z.B. good. Mail a@fake.de' });
    expect(draft.subject).toBe('[link] - Lampen');
    expect(draft.body).toContain('See [link] now. Ours: https://shop.example/lamp. Works, e.g. at home.It is z.B. good.');
    expect(draft.warnings.map((w) => w.value)).toEqual(['ki.lampen.de', 'shop.example.co']);
    const own = finishCampaignEmailDraft(output({ body: 'Visit storemate.com.bd or https://storemate.com.bd/demo' }), { facts: { productName: 'S', link: 'https://storemate.com.bd/demo' }, useContactName: false });
    expect(own.warnings).toEqual([]);
  });

  it('shows a Bangla meaning only when it is Bangla and the email is not', () => {
    expect(finish({ meaningBn: 'Subject: Hello, we sell lamps' }).meaningBn).toBe('');
    expect(finish({ body: 'আমরা বাতি বিক্রি করি', meaningBn: 'আমরা বাতি বিক্রি করি' }).meaningBn).toBe('');
    expect(finish({ meaningBn: 'আমরা StoreMate বিক্রি করি https://shop.example/lamp' }).meaningBn).toContain('বিক্রি');
  });

  it('never returns fields the campaign would refuse', () => {
    const draft = finish({ subject: 'Hi\r\n{{business_name|you}}', body: 'Hi {{first_name}} {{city}} {{ sender_name }} {{oops }} }}' });
    expect(draft.subject).toBe('Hi [business name]');
    expect(draft.body).toContain('Hi [?] [city] {{ sender_name }}');
    for (const text of [draft.subject, draft.body, draft.reminder]) {
      expect(findUnknownTemplateVariables(text)).toEqual([]);
      expect(hasBrokenPlaceholder(text)).toBe(false);
    }
    expect(finish({ body: 'Hi {{business_name}} {{sender_name}}' }, true).body).toBe('Hi {{business_name}} {{sender_name}}');
  });

  it('needs a product or a name, a country and a real link', () => {
    const ok = { productName: 'Lamp', countries: ['de', 'DE'], language: 'de' };
    expect(campaignEmailDraftSchema.parse(ok)).toMatchObject({ productId: null, countries: ['DE'], link: null, useContactName: false });
    expect(campaignEmailDraftSchema.parse({ ...ok, link: '', details: ' ' })).toMatchObject({ link: null, details: null });
    for (const bad of [{ productName: ' ' }, { countries: [] }, { language: 'xx' }, { link: 'shop.example' }, { link: 'javascript:alert(1)' }, { email: 'a@b.c' }]) {
      expect(campaignEmailDraftSchema.safeParse({ ...ok, ...bad }).success).toBe(false);
    }
  });

  it('answers to replies also flag links without https', () => {
    expect(checkReplyDraft('See www.fake.example.', { senderCompany: 'A', contactCompany: 'B' })).toEqual([expect.stringContaining('www.fake.example')]);
  });
});

import { describe, it, expect } from 'vitest';
import { rankDemosForLead, preferredLanguageForCountry, tagMatchesCategory } from '../demos/demo-matching.js';
import { appendDemoLinkToDraft, formatDemoLinkParagraph } from '../demos/demo-draft-link.js';

const demo = (id: string, industries: string[], language = 'en', sortOrder = 0) => ({
  id,
  title: id,
  industries,
  language,
  sortOrder
});

describe('Demo Library matching', () => {
  it('maps countries with one clear business language and falls back to English', () => {
    expect(preferredLanguageForCountry('DE')).toBe('de');
    expect(preferredLanguageForCountry('at')).toBe('de');
    expect(preferredLanguageForCountry('FR')).toBe('fr');
    expect(preferredLanguageForCountry('BD')).toBe('bn');
    expect(preferredLanguageForCountry('BE')).toBe('en');
    expect(preferredLanguageForCountry(null)).toBe('en');
  });

  it('matches tags to categories by words and shared stems', () => {
    expect(tagMatchesCategory('restaurant', 'Restaurants & Cafes')).toBe(true);
    expect(tagMatchesCategory('beauty salon', 'Beauty Salon & Spa')).toBe(true);
    expect(tagMatchesCategory('restaurant cafe', 'Cafe')).toBe(true);
    expect(tagMatchesCategory('retail', 'Restaurant')).toBe(false);
    expect(tagMatchesCategory('car', 'Cardiology clinic')).toBe(false);
    expect(tagMatchesCategory('', 'Restaurant')).toBe(false);
  });

  it('ranks an industry match in the lead language first, then English, then general demos', () => {
    const ranked = rankDemosForLead(
      [
        demo('general-en', []),
        demo('restaurant-en', ['restaurant']),
        demo('restaurant-de', ['restaurant'], 'de'),
        demo('retail-de', ['retail'], 'de')
      ],
      { category: 'Restaurant', country: 'DE' }
    );
    expect(ranked.map((r) => r.demo.id)).toEqual(['restaurant-de', 'restaurant-en', 'general-en']);
    expect(ranked[0].matchReasons).toEqual(['Industry: restaurant', 'Language: de']);
    expect(ranked[2].matchReasons).toContain('General demo');
  });

  it('leaves out demos in a language the lead is unlikely to read', () => {
    const ranked = rankDemosForLead([demo('restaurant-fr', ['restaurant'], 'fr'), demo('general-bn', [], 'bn')], {
      category: 'Restaurant',
      country: 'BD'
    });
    expect(ranked.map((r) => r.demo.id)).toEqual(['general-bn']);
  });

  it('breaks ties by sort order and respects the limit', () => {
    const demos = Array.from({ length: 8 }, (_, i) => demo(`d${i}`, [], 'en', 8 - i));
    const ranked = rankDemosForLead(demos, { category: 'Anything', country: 'GB' }, 3);
    expect(ranked.map((r) => r.demo.id)).toEqual(['d7', 'd6', 'd5']);
  });

  it('shows only general demos when the lead has no category', () => {
    const ranked = rankDemosForLead([demo('restaurant', ['restaurant']), demo('general', [])], {
      category: '',
      country: 'GB'
    });
    expect(ranked.map((r) => r.demo.id)).toEqual(['general']);
  });
});

describe('Demo link in drafts', () => {
  const demo = { title: 'StoreMate  for\nrestaurants', url: 'https://demo.example/r' };

  it('puts the link before the sign-off', () => {
    const body = 'Hello Bistro,\n\nWe help restaurants.\n\nBest regards,\nAna';
    expect(appendDemoLinkToDraft(body, demo, 'ENGLISH')).toBe(
      'Hello Bistro,\n\nWe help restaurants.\n\nYou can see a short demo here (StoreMate for restaurants):\nhttps://demo.example/r\n\nBest regards,\nAna'
    );
  });

  it('appends to a single paragraph and uses Bangla when asked', () => {
    expect(appendDemoLinkToDraft('Hi there', demo, 'BANGLA')).toBe(
      `Hi there\n\n${formatDemoLinkParagraph(demo, 'BANGLA')}`
    );
    expect(formatDemoLinkParagraph(demo, 'BANGLA')).toContain('ডেমো');
  });

  it('does not add the same link twice', () => {
    const body = 'Hi\n\nSee https://demo.example/r\n\nBye';
    expect(appendDemoLinkToDraft(body, demo, 'ENGLISH')).toBe(body);
  });
});

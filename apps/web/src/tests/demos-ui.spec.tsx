import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Role, DemoWebsiteStatus } from '@leadmate/shared';
import DemosPage from '../app/demos/page.js';
import { LeadDemoSitesPanel } from '../components/demos/lead-demo-sites-panel.js';
import { DemoLibraryPanel, parseIndustryInput } from '../components/demos/demo-library-panel.js';
import { MatchingDemosCard } from '../components/leads/matching-demos-card.js';

vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({
    user: { id: 'u1', name: 'Admin', role: Role.ADMIN },
    hasPermission: () => true,
    logout: vi.fn(),
    isLoading: false,
    isAuthenticated: true
  })
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/demos'
}));

vi.mock('@/lib/api-client', () => ({
  apiClient: {
    getDemos: vi.fn().mockResolvedValue({
      data: [
        {
          id: 'demo-1',
          leadId: 'lead-1',
          businessName: 'Dhanmondi Fashion Outlet',
          category: 'Retail Store',
          city: 'Dhaka',
          status: DemoWebsiteStatus.READY,
          provider: 'MOCK',
          demoUrl: 'https://demo.leadatlas.io/site/dhanmondi-fashion',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          expiresAt: null
        }
      ]
    }),
    demoWebsite: {
      regenerateDemo: vi.fn()
    },
    leads: {
      regenerateDemo: vi.fn()
    },
    listProducts: vi.fn().mockResolvedValue({ products: [], total: 0, page: 1, totalPages: 1 })
  }
}));

vi.mock('@/lib/demo-library-api', () => ({
  demoLibraryApi: {
    list: vi.fn().mockResolvedValue([]),
    create: vi.fn(),
    update: vi.fn(),
    matchForLead: vi.fn().mockResolvedValue({ leadId: 'lead-1', preferredLanguage: 'en', matches: [] })
  }
}));


describe('Demo Library page', () => {
  it('opens on the Demo Library with a tab for the per-lead demo sites', () => {
    const html = renderToStaticMarkup(<DemosPage />);
    expect(html).toContain('Demo Library');
    expect(html).toContain('Lead demo sites');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('Search demos by title or description');
  });

  it('shows Add demo and the filters to a demo manager', () => {
    const html = renderToStaticMarkup(<DemoLibraryPanel />);
    expect(html).toContain('Add demo');
    expect(html).toContain('All products');
    expect(html).toContain('All languages');
  });

  it('splits typed industry tags on commas', () => {
    expect(parseIndustryInput(' restaurant, cafe ,, bakery ')).toEqual(['restaurant', 'cafe', 'bakery']);
  });

  it('lists matching demos with preview, copy and use-in-draft actions', () => {
    const html = renderToStaticMarkup(
      <MatchingDemosCard
        leadId="lead-1"
        canAttach
        initialMatches={[
          {
            id: 'd1',
            organizationId: 'o1',
            productId: null,
            productName: 'StoreMate CRM',
            title: 'Restaurant demo',
            description: null,
            demoUrl: 'https://demo.example/restaurant',
            mediaUrl: null,
            industries: ['restaurant'],
            language: 'de',
            status: 'ACTIVE',
            sortOrder: 0,
            createdAt: '2026-12-24',
            updatedAt: '2026-12-24',
            matchReasons: ['Industry: restaurant', 'Language: de']
          }
        ]}
      />
    );
    expect(html).toContain('Demos for this customer');
    expect(html).toContain('Restaurant demo');
    expect(html).toContain('href="https://demo.example/restaurant"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('Copy link');
    expect(html).toContain('Use in next draft');
    expect(html).toContain('German');
  });

  it('hides use-in-draft without draft permission and explains an empty list', () => {
    const html = renderToStaticMarkup(<MatchingDemosCard leadId="lead-1" initialMatches={[]} />);
    expect(html).toContain('No demo fits this customer yet');
    expect(html).not.toContain('Use in next draft');
  });
});

describe('StoreMate Demos for leads panel', () => {
  it('1. Renders StoreMate Demos catalog header and actions', () => {
    const html = renderToStaticMarkup(<LeadDemoSitesPanel />);
    expect(html).toContain('StoreMate Demos');
    expect(html).toContain('Instant, tailored high-conversion website demos');
    expect(html).toContain('Generate Demo for Lead');
  });

  it('2. Renders status filter options and search input', () => {
    const html = renderToStaticMarkup(<LeadDemoSitesPanel />);
    expect(html).toContain('All Statuses');
    expect(html).toContain('Ready');
    expect(html).toContain('Generating');
    expect(html).toContain('Failed');
  });
});

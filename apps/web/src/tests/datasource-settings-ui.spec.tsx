import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Role } from '@leadmate/shared';
import DataSourcesSettingsPage from '../app/settings/data-sources/page.js';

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
  usePathname: () => '/settings/data-sources'
}));

vi.mock('@/lib/api-client', () => ({
  apiClient: {
    getDataSources: vi.fn().mockResolvedValue({
      activeProvider: 'AUTO',
      dataSources: [
        {
          id: 'mock',
          provider: 'mock',
          name: 'mock',
          displayName: 'Mock Provider (Standard)',
          description: 'Deterministic fixtures',
          status: 'CONNECTED',
          isActive: false,
          isEnabled: true,
          isConfigured: true,
          costType: 'FREE',
          requiresCredential: false,
          credentialMasked: null
        },
        {
          id: 'csv',
          provider: 'csv',
          name: 'csv',
          displayName: 'CSV File Provider',
          description: 'CSV files',
          status: 'CONNECTED',
          isActive: false,
          isEnabled: true,
          isConfigured: true,
          costType: 'FREE',
          requiresCredential: false,
          credentialMasked: null
        },
        {
          id: 'openstreetmap',
          provider: 'openstreetmap',
          name: 'openstreetmap',
          displayName: 'OpenStreetMap (Overpass)',
          description: 'OSM Overpass API',
          status: 'CONNECTED',
          isActive: true,
          isEnabled: true,
          isConfigured: true,
          costType: 'FREE',
          requiresCredential: false,
          credentialMasked: null
        },
        {
          id: 'google-places',
          provider: 'google-places',
          name: 'google-places',
          displayName: 'Google Places API (New)',
          description: 'Google Places',
          status: 'NOT_CONFIGURED',
          isActive: false,
          isEnabled: true,
          isConfigured: false,
          costType: 'PAID',
          requiresCredential: true,
          credentialMasked: null
        },
        {
          id: 'facebook-lead-ads',
          provider: 'facebook-lead-ads',
          name: 'facebook-lead-ads',
          displayName: 'Facebook Lead Ads & Inbound Signals',
          description: 'Ingest authorized commercial lead forms',
          status: 'CONNECTED',
          isActive: false,
          isEnabled: true,
          isConfigured: true,
          costType: 'FREE',
          requiresCredential: true,
          credentialMasked: 'EAA...7x9Q',
          capabilities: ['INBOUND_LEADS'],
          group: 'INBOUND_LEADS',
          oauthSupported: true,
          connectedAsset: {
            id: 'page_12345',
            name: 'Acme Wholesale Distributors',
            type: 'PAGE'
          },
          availableAssets: [
            { id: 'page_12345', name: 'Acme Wholesale Distributors', type: 'PAGE' },
            { id: 'page_67890', name: 'Acme Retail Outlet', type: 'PAGE' }
          ]
        },
        {
          id: 'tiktok-lead-gen',
          provider: 'tiktok-lead-gen',
          name: 'tiktok-lead-gen',
          displayName: 'TikTok Lead Generation Inbound',
          description: 'Ingest authorized wholesale buyer leads',
          status: 'NOT_CONFIGURED',
          isActive: false,
          isEnabled: false,
          isConfigured: false,
          costType: 'FREE',
          requiresCredential: true,
          credentialMasked: null,
          capabilities: ['INBOUND_LEADS'],
          group: 'INBOUND_LEADS',
          oauthSupported: true
        }
      ]
    }),
    testGooglePlaces: vi.fn(),
    testProvider: vi.fn(),
    configureGooglePlaces: vi.fn(),
    setActiveProvider: vi.fn(),
    toggleProviderEnabled: vi.fn(),
    getOAuthAuthorizeUrl: vi.fn(),
    submitOAuthCallback: vi.fn(),
    selectOAuthAsset: vi.fn()
  }
}));

describe('Data Sources Settings Page UI', () => {
  it('1. Renders Data Sources header and AES-256-GCM encryption guarantee', () => {
    const html = renderToStaticMarkup(<DataSourcesSettingsPage />);
    expect(html).toContain('Data Sources &amp; Credentials');
    expect(html).toContain('AES-256-GCM Server-Side Encryption Guarantee');
  });

  it('2. Renders all 4 provider cards: Mock, CSV, OpenStreetMap, Google Places', () => {
    const html = renderToStaticMarkup(<DataSourcesSettingsPage />);
    expect(html).toContain('Mock Provider (Standard)');
    expect(html).toContain('CSV File Provider');
    expect(html).toContain('OpenStreetMap (Overpass)');
    expect(html).toContain('Google Places API (New)');
  });

  it('3. Renders Configure Key and Test Connection actions', () => {
    const html = renderToStaticMarkup(<DataSourcesSettingsPage />);
    expect(html).toContain('Test Connection');
    expect(html).toContain('Configure Key');
  });

  it('4. Enforces Mock provider safety (clearly marked DEV / TEST ONLY and prohibited from production use)', () => {
    const html = renderToStaticMarkup(<DataSourcesSettingsPage />);
    expect(html).toContain('DEV / TEST ONLY');
    expect(html).toContain('Notice: Mock data source is strictly for local dev/test simulations. It is disabled in production environments.');
  });

  it('5. Renders OAuth Connect buttons and TikTok live ingestion gated status', () => {
    const html = renderToStaticMarkup(<DataSourcesSettingsPage />);
    expect(html).toContain('Connect Facebook');
    expect(html).toContain('Connect TikTok');
    expect(html).toContain('BLOCKED (Pending Partner Review)');
  });
});

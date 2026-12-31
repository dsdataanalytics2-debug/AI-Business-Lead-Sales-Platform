import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import path from 'node:path';
import { Permissions, Role } from '@leadmate/shared';
import { AppShell } from '../components/layout/app-shell.js';

let mockHasPermission = vi.fn();
let mockUser: any = { id: 'u1', name: 'Test User', email: 'test@company.com', role: Role.SUPER_ADMIN };

vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({
    user: mockUser,
    hasPermission: mockHasPermission,
    logout: vi.fn(),
    isLoading: false,
    isAuthenticated: true
  })
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/dashboard'
}));

describe('Sidebar Navigation & Fast-Track Route Completion', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('1. All 10 navigable routes render genuine links without "Soon" badges for super admin', () => {
    mockUser = { id: 'sa-1', name: 'Super Admin', email: 'sa@test.com', role: Role.SUPER_ADMIN };
    mockHasPermission.mockReturnValue(true);

    const html = renderToStaticMarkup(<AppShell><div>Content</div></AppShell>);

    // All 10 routes must have clickable links
    expect(html).toContain('href="/dashboard"');
    expect(html).toContain('href="/products"');
    expect(html).toContain('href="/sales-missions"');
    expect(html).toContain('href="/leads"');
    expect(html).toContain('href="/business-search"');
    expect(html).toContain('href="/campaigns"');
    expect(html).toContain('href="/demos"');
    expect(html).toContain('href="/team"');
    expect(html).toContain('href="/settings"');

    // No "Soon" badge anywhere in navigation
    expect(html).not.toContain('Soon');
  });

  it('1b. Items are grouped in work order: find buyers, CRM, outreach, admin', () => {
    mockUser = { id: 'sa-1', name: 'Super Admin', email: 'sa@test.com', role: Role.SUPER_ADMIN };
    mockHasPermission.mockReturnValue(true);

    const html = renderToStaticMarkup(<AppShell><div>Content</div></AppShell>);
    const order = ['Find buyers', 'Products', 'Buyer Missions', 'Business Search', 'CRM', 'Contacts', 'Outreach', 'Analysis', 'আমার Excel', 'Demo Library', 'Admin', 'Team', 'Settings'];
    let last = html.indexOf('Dashboard');
    expect(last).toBeGreaterThanOrEqual(0);
    for (const label of order) {
      const at = html.indexOf('>' + label + '<', last);
      expect(at, label).toBeGreaterThan(last);
      last = at;
    }
    // The pipeline board is a tab of Contacts, not a separate sidebar entry
    expect(html).not.toContain('CRM Pipeline');
    expect(html).not.toContain('AI Sales Engine');
  });

  it('2. Route safety audit: all navigation items and Contacts tabs point to existing physical app pages', () => {
    const appDir = path.resolve(__dirname, '../app');

    const activeRoutes = [
      { href: '/dashboard', pageFile: 'dashboard/page.tsx' },
      { href: '/products', pageFile: 'products/page.tsx' },
      { href: '/sales-missions', pageFile: 'sales-missions/page.tsx' },
      { href: '/leads/import', pageFile: 'leads/import/page.tsx' },
      { href: '/leads', pageFile: 'leads/page.tsx' },
      { href: '/business-search', pageFile: 'business-search/page.tsx' },
      { href: '/campaigns', pageFile: 'campaigns/page.tsx' },
      { href: '/lists', pageFile: 'lists/page.tsx' },
      { href: '/pipeline', pageFile: 'pipeline/page.tsx' },
      { href: '/demos', pageFile: 'demos/page.tsx' },
      { href: '/team', pageFile: 'team/page.tsx' },
      { href: '/settings', pageFile: 'settings/page.tsx' }
    ];

    for (const route of activeRoutes) {
      const fullPath = path.join(appDir, route.pageFile);
      expect(fs.existsSync(fullPath)).toBe(true);
    }
  });

  it('3. RBAC enforcement: items are strictly filtered based on user permissions', () => {
    mockUser = { id: 'rep-1', name: 'Sales Rep', email: 'rep@test.com', role: Role.SALES_EXECUTIVE };
    // Rep has LEADS_READ but not USERS_READ, USERS_MANAGE, CAMPAIGNS_MANAGE, DEMOS_GENERATE
    mockHasPermission.mockImplementation((perm: string) => perm === Permissions.LEADS_READ);

    const html = renderToStaticMarkup(<AppShell><div>Content</div></AppShell>);

    // Should see Dashboard (no perm required), Products, Buyer Missions, Business Search, Contacts
    expect(html).toContain('href="/dashboard"');
    expect(html).toContain('href="/products"');
    expect(html).toContain('href="/sales-missions"');
    expect(html).toContain('href="/leads"');
    expect(html).toContain('href="/business-search"');

    // Should NOT see Team (requires USERS_READ), Campaigns (requires CAMPAIGNS_MANAGE), Demos (requires DEMOS_GENERATE), Settings (requires USERS_MANAGE)
    expect(html).not.toContain('href="/team"');
    expect(html).not.toContain('href="/campaigns"');
    expect(html).not.toContain('href="/lists"');
    expect(html).not.toContain('href="/demos"');
    expect(html).not.toContain('href="/settings"');
    // A section with no visible items shows no heading
    expect(html).not.toContain('>Outreach<');
    expect(html).not.toContain('>Admin<');
  });
});

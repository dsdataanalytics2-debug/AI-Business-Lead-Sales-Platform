'use client';

import React, { useEffect, useState } from 'react';
import {
  Database,
  Key,
  Shield,
  Activity,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Power,
  Sparkles,
  FileSpreadsheet,
  Globe,
  MapPin,
  Lock,
  ExternalLink,
  X,
  Share2,
  Video,
  FileText,
  Building2,
  Layers,
  Target
} from 'lucide-react';
import {
  type DataSourceCardDTO,
  type DataSourcesListResponse,
  type DataSourceCardStatus
} from '@leadmate/shared';
import { AppShell } from '@/components/layout/app-shell';
import { apiClient } from '@/lib/api-client';
import { formatDate } from '@/lib/format-date';

const PROVIDER_ICONS: Record<string, React.ElementType> = {
  mock: Database,
  csv: FileSpreadsheet,
  openstreetmap: Globe,
  'google-places': MapPin,
  'facebook-business': Share2,
  'facebook-lead-ads': Layers,
  'tiktok-business': Video,
  'tiktok-lead-gen': Target,
  'public-directory': Building2,
  'public-rfq': FileText
};

const DEFAULT_DATA_SOURCES: DataSourceCardDTO[] = [
  {
    id: 'mock',
    provider: 'mock',
    name: 'mock',
    displayName: process.env.NODE_ENV === 'production' ? 'Mock Provider (DEV / TEST ONLY)' : 'Mock Provider (Standard)',
    description: process.env.NODE_ENV === 'production'
      ? 'Development & test fixture generator. Strictly disabled and blocked in production environment.'
      : 'Deterministic local business discovery fixtures for development, testing, and offline use.',
    isEnabled: process.env.NODE_ENV !== 'production',
    isActive: process.env.NODE_ENV !== 'production',
    isConfigured: process.env.NODE_ENV !== 'production',
    requiresCredential: false,
    costType: 'FREE',
    status: process.env.NODE_ENV === 'production' ? 'DISABLED' : 'ACTIVE',
    capabilities: process.env.NODE_ENV === 'production' ? [] : ['DISCOVERY', 'ENRICHMENT'],
    group: 'DISCOVERY',
    discoveryStatus: process.env.NODE_ENV === 'production' ? 'DISABLED' : 'ACTIVE',
    requiredPermissions: [],
    availableAssets: [],
    oauthSupported: false,
    lastTestedAt: null
  },
  {
    id: 'csv',
    provider: 'csv',
    name: 'csv',
    displayName: 'CSV File Provider',
    description: 'Import and search structured business databases from local CSV spreadsheets.',
    isEnabled: true,
    isActive: false,
    isConfigured: true,
    requiresCredential: false,
    costType: 'FREE',
    status: 'ACTIVE',
    capabilities: ['DISCOVERY'],
    group: 'DISCOVERY',
    discoveryStatus: 'ACTIVE',
    requiredPermissions: [],
    availableAssets: [],
    oauthSupported: false,
    lastTestedAt: null
  },
  {
    id: 'openstreetmap',
    provider: 'openstreetmap',
    name: 'openstreetmap',
    displayName: 'OpenStreetMap (Overpass)',
    description: 'First free live buyer discovery provider via global OpenStreetMap Overpass API.',
    isEnabled: true,
    isActive: true,
    isConfigured: true,
    requiresCredential: false,
    costType: 'FREE',
    status: 'ACTIVE',
    capabilities: ['DISCOVERY'],
    group: 'DISCOVERY',
    discoveryStatus: 'ACTIVE',
    requiredPermissions: [],
    availableAssets: [],
    oauthSupported: false,
    lastTestedAt: null
  },
  {
    id: 'public-directory',
    provider: 'public-directory',
    name: 'public-directory',
    displayName: 'Public Trade & Yellow Pages Directory',
    description: 'Comprehensive commercial trade listings, yellow pages, and wholesale directories.',
    isEnabled: true,
    isActive: false,
    isConfigured: true,
    requiresCredential: false,
    costType: 'FREE',
    status: 'ACTIVE',
    capabilities: ['DISCOVERY'],
    group: 'DISCOVERY',
    discoveryStatus: 'ACTIVE',
    requiredPermissions: [],
    availableAssets: [],
    oauthSupported: false,
    lastTestedAt: null
  },
  {
    id: 'public-rfq',
    provider: 'public-rfq',
    name: 'public-rfq',
    displayName: 'Public Procurement & RFQ Notices',
    description: 'Authorized public procurement portals, open tender notices, and institutional buyer solicitations.',
    isEnabled: true,
    isActive: false,
    isConfigured: true,
    requiresCredential: false,
    costType: 'FREE',
    status: 'ACTIVE',
    capabilities: ['DISCOVERY', 'PROCUREMENT'],
    group: 'DISCOVERY',
    discoveryStatus: 'ACTIVE',
    requiredPermissions: [],
    availableAssets: [],
    oauthSupported: false,
    lastTestedAt: null
  },
  {
    id: 'google-places',
    provider: 'google-places',
    name: 'google-places',
    displayName: 'Google Places API (New)',
    description: 'Live verified business discovery, high-accuracy geocoding, and official business details via Google Places API (New).',
    isEnabled: false,
    isActive: false,
    isConfigured: false,
    requiresCredential: true,
    costType: 'PAID',
    status: 'NOT_CONFIGURED',
    capabilities: ['DISCOVERY'],
    group: 'DISCOVERY',
    discoveryStatus: 'NOT_CONFIGURED',
    requiredPermissions: ['places.places:searchText', 'places.places:searchNearby'],
    availableAssets: [],
    oauthSupported: false,
    lastTestedAt: null
  },
  {
    id: 'facebook-business',
    provider: 'facebook-business',
    name: 'facebook-business',
    displayName: 'Facebook Business Pages & Metadata',
    description: 'Authorized connected Facebook business accounts, page metadata, and owned asset details.',
    isEnabled: false,
    isActive: false,
    isConfigured: false,
    requiresCredential: true,
    costType: 'FREE',
    status: 'NOT_CONFIGURED',
    capabilities: ['OWNED_ASSET'],
    group: 'ENRICHMENT_ACCOUNT',
    discoveryStatus: 'UNSUPPORTED',
    requiredPermissions: ['pages_show_list', 'pages_read_engagement', 'business_management'],
    availableAssets: [],
    oauthSupported: true,
    lastTestedAt: null
  },
  {
    id: 'facebook-lead-ads',
    provider: 'facebook-lead-ads',
    name: 'facebook-lead-ads',
    displayName: 'Facebook Lead Ads & Inbound Signals',
    description: 'Ingest authorized commercial lead forms and inbound buyer inquiries from connected Facebook Pages.',
    isEnabled: false,
    isActive: false,
    isConfigured: false,
    requiresCredential: true,
    costType: 'FREE',
    status: 'NOT_CONFIGURED',
    capabilities: ['INBOUND_LEADS'],
    group: 'INBOUND_LEADS',
    discoveryStatus: 'UNSUPPORTED',
    requiredPermissions: ['leads_retrieval', 'pages_manage_ads', 'pages_read_engagement'],
    availableAssets: [],
    oauthSupported: true,
    lastTestedAt: null
  },
  {
    id: 'tiktok-business',
    provider: 'tiktok-business',
    name: 'tiktok-business',
    displayName: 'TikTok Business Profile & Metadata',
    description: 'Authorized TikTok commercial business accounts, advertiser profiles, and owned asset details.',
    isEnabled: false,
    isActive: false,
    isConfigured: false,
    requiresCredential: true,
    costType: 'FREE',
    status: 'NOT_CONFIGURED',
    capabilities: ['OWNED_ASSET'],
    group: 'ENRICHMENT_ACCOUNT',
    discoveryStatus: 'UNSUPPORTED',
    requiredPermissions: ['user.info.basic', 'business.account.info'],
    availableAssets: [],
    oauthSupported: true,
    lastTestedAt: null
  },
  {
    id: 'tiktok-lead-gen',
    provider: 'tiktok-lead-gen',
    name: 'tiktok-lead-gen',
    displayName: 'TikTok Lead Generation Inbound',
    description: 'Ingest authorized wholesale buyer leads from connected TikTok Lead Generation advertising campaigns.',
    isEnabled: false,
    isActive: false,
    isConfigured: false,
    requiresCredential: true,
    costType: 'FREE',
    status: 'NOT_CONFIGURED',
    capabilities: ['INBOUND_LEADS'],
    group: 'INBOUND_LEADS',
    discoveryStatus: 'UNSUPPORTED',
    requiredPermissions: ['lead.management', 'advertiser.info'],
    availableAssets: [],
    oauthSupported: true,
    lastTestedAt: null
  }
];

export default function DataSourcesSettingsPage() {
  const [dataSources, setDataSources] = useState<DataSourceCardDTO[]>(DEFAULT_DATA_SOURCES);
  const [activeProvider, setActiveProvider] = useState<string>('AUTO');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Modal State for Key Configuration
  const [modalProvider, setModalProvider] = useState<string | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [isSavingKey, setIsSavingKey] = useState(false);

  // Testing State
  const [testingProvider, setTestingProvider] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{
    provider: string;
    connected: boolean;
    message: string;
  } | null>(null);

  // Toggling State
  const [togglingProvider, setTogglingProvider] = useState<string | null>(null);
  const [isSyncingLeads, setIsSyncingLeads] = useState<string | null>(null);
  const [isDisconnecting, setIsDisconnecting] = useState<string | null>(null);
  const [isConnectingOAuth, setIsConnectingOAuth] = useState<string | null>(null);
  const [selectingAsset, setSelectingAsset] = useState<string | null>(null);
  const [disconnectConfirmProvider, setDisconnectConfirmProvider] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const fetchDataSources = async () => {
    try {
      setIsLoading(true);
      setError(null);
      const res = await apiClient.getDataSources();
      setDataSources(res.dataSources);
      setActiveProvider(res.activeProvider);
    } catch (err: any) {
      setError(err?.message || 'Failed to load data sources');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchDataSources();

    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const status = params.get('status');
      const provider = params.get('provider');
      const assetName = params.get('assetName');
      const message = params.get('message');

      if (status === 'connected' && provider) {
        setFeedback({
          type: 'success',
          message: `Successfully connected ${provider}! ${assetName ? `Bound to ${assetName}` : ''}`
        });
        window.history.replaceState({}, '', window.location.pathname);
      } else if (status === 'error' && provider) {
        setFeedback({
          type: 'error',
          message: `Failed to connect ${provider}: ${message || 'Authorization rejected'}`
        });
        window.history.replaceState({}, '', window.location.pathname);
      }
    }
  }, []);

  const handleConnectOAuth = async (provider: string) => {
    try {
      setIsConnectingOAuth(provider);
      const res = await apiClient.getOAuthAuthorizeUrl(provider);
      if (res?.authorizationUrl) {
        window.location.href = res.authorizationUrl;
      } else {
        throw new Error('No authorization URL returned by server');
      }
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || `Failed to initiate OAuth for ${provider}`
      });
      setTimeout(() => setFeedback(null), 5000);
    } finally {
      setIsConnectingOAuth(null);
    }
  };

  const handleSelectAsset = async (provider: string, assetId: string) => {
    try {
      setSelectingAsset(provider);
      await apiClient.selectOAuthAsset(provider, assetId);
      setFeedback({
        type: 'success',
        message: `Successfully switched active asset for ${provider}`
      });
      await fetchDataSources();
      setTimeout(() => setFeedback(null), 4000);
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Failed to switch asset'
      });
      setTimeout(() => setFeedback(null), 5000);
    } finally {
      setSelectingAsset(null);
    }
  };

  const handleConfigureKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!apiKeyInput.trim() || !modalProvider) return;

    try {
      setIsSavingKey(true);
      const res = modalProvider === 'google-places'
        ? await apiClient.configureGooglePlaces(apiKeyInput.trim())
        : await apiClient.configureProvider(modalProvider, apiKeyInput.trim());
      setModalProvider(null);
      setApiKeyInput('');
      setFeedback({
        type: 'success',
        message: `${modalProvider} credential saved and encrypted! Masked: ${res.credentialMasked}`
      });
      fetchDataSources();
      setTimeout(() => setFeedback(null), 4000);
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Failed to configure credentials'
      });
      setTimeout(() => setFeedback(null), 5000);
    } finally {
      setIsSavingKey(false);
    }
  };

  const handleTestConnection = async (provider: string) => {
    try {
      setTestingProvider(provider);
      setTestResult(null);

      let res: { connected: boolean; provider: string; message: string };
      if (provider === 'google-places') {
        res = await apiClient.testGooglePlaces();
      } else {
        res = await apiClient.testProvider(provider);
      }

      setTestResult({
        provider,
        connected: res.connected,
        message: res.message
      });

      if (res.connected) {
        fetchDataSources();
      }
    } catch (err: any) {
      setTestResult({
        provider,
        connected: false,
        message: err?.message || 'Connection test failed'
      });
    } finally {
      setTestingProvider(null);
    }
  };

  const handleSetActive = async (provider: string) => {
    try {
      await apiClient.setActiveProvider(provider);
      setActiveProvider(provider.toUpperCase());
      setFeedback({
        type: 'success',
        message: `Active business discovery provider set to ${provider}`
      });
      fetchDataSources();
      setTimeout(() => setFeedback(null), 3000);
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Failed to activate provider'
      });
      setTimeout(() => setFeedback(null), 4000);
    }
  };

  const handleToggleEnabled = async (provider: string, currentEnabled: boolean) => {
    try {
      setTogglingProvider(provider);
      await apiClient.toggleProviderEnabled(provider, !currentEnabled);
      setDataSources((prev) =>
        prev.map((d) => (d.provider === provider ? { ...d, isEnabled: !currentEnabled } : d))
      );
      setFeedback({
        type: 'success',
        message: `${provider} has been ${!currentEnabled ? 'enabled' : 'disabled'}`
      });
      setTimeout(() => setFeedback(null), 3000);
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Failed to toggle provider status'
      });
      setTimeout(() => setFeedback(null), 4000);
    } finally {
      setTogglingProvider(null);
    }
  };

  const handleDisconnect = async (provider: string) => {
    try {
      setIsDisconnecting(provider);
      await apiClient.disconnectProvider(provider);
      setFeedback({
        type: 'success',
        message: `${provider} credentials removed and disconnected successfully`
      });
      await fetchDataSources();
      setTimeout(() => setFeedback(null), 3500);
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Failed to disconnect provider'
      });
      setTimeout(() => setFeedback(null), 4000);
    } finally {
      setIsDisconnecting(null);
    }
  };

  const handleSyncLeads = async (provider: string) => {
    try {
      setIsSyncingLeads(provider);
      const res = await apiClient.syncInboundLeads(provider);
      setFeedback({
        type: 'success',
        message: res.message || `Successfully synced ${res.count} inbound lead(s)`
      });
      await fetchDataSources();
      setTimeout(() => setFeedback(null), 4000);
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Failed to sync inbound leads'
      });
      setTimeout(() => setFeedback(null), 4000);
    } finally {
      setIsSyncingLeads(null);
    }
  };

  const renderCard = (ds: DataSourceCardDTO) => {
    const Icon = PROVIDER_ICONS[ds.provider] || Database;
    const isTesting = testingProvider === ds.provider;
    const isToggling = togglingProvider === ds.provider;
    const isSyncing = isSyncingLeads === ds.provider;
    const isDisconnectingThis = isDisconnecting === ds.provider;
    const isConfigured = ds.isConfigured;
    const isDiscoveryUnsupported = ds.discoveryStatus === 'UNSUPPORTED' || !ds.capabilities?.includes('DISCOVERY');

    return (
      <div
        key={ds.provider}
        className="p-5 rounded-2xl bg-slate-950 border border-slate-800 hover:border-slate-700 transition shadow-sm space-y-4 flex flex-col justify-between"
      >
        <div className="space-y-3">
          {/* Header */}
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 text-indigo-400">
                <Icon className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-white">{ds.displayName}</h3>
                <div className="flex items-center gap-2 mt-0.5">
                  <span className="text-[11px] font-mono text-slate-400">
                    provider: {ds.provider}
                  </span>
                  <span
                    className={`text-[10px] uppercase font-bold px-1.5 py-0.5 rounded border ${
                      ds.costType === 'FREE'
                        ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                        : 'bg-amber-500/10 text-amber-400 border-amber-500/20'
                    }`}
                  >
                    {ds.costType}
                  </span>
                </div>
              </div>
            </div>

            {/* Status Badges */}
            <div className="flex flex-col items-end gap-1">
              {ds.provider === 'mock' && (
                <span className="text-[10px] font-bold px-2 py-0.5 rounded border bg-amber-500/15 text-amber-400 border-amber-500/30">
                  DEV / TEST ONLY
                </span>
              )}
              <span
                className={`text-xs font-semibold px-2.5 py-1 rounded-full border ${
                  ds.status === 'ACTIVE' || ds.status === 'CONNECTED'
                    ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                    : ds.status === 'DISABLED'
                    ? 'bg-slate-800 text-slate-400 border-slate-700'
                    : 'bg-amber-500/10 text-amber-400 border-amber-500/20'
                }`}
              >
                {ds.status}
              </span>

              {isDiscoveryUnsupported ? (
                <span className="text-[10px] font-bold px-2 py-0.5 rounded border bg-amber-500/10 text-amber-400 border-amber-500/20">
                  DISCOVERY: UNSUPPORTED
                </span>
              ) : (
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded border bg-emerald-500/10 text-emerald-300 border-emerald-500/20">
                  DISCOVERY: READY
                </span>
              )}
            </div>
          </div>

          {/* Capabilities Chips */}
          {ds.capabilities && ds.capabilities.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {ds.capabilities.map((cap) => (
                <span
                  key={cap}
                  className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-indigo-300"
                >
                  {cap}
                </span>
              ))}
            </div>
          )}

          {/* Required Permissions */}
          {ds.requiredPermissions && ds.requiredPermissions.length > 0 && (
            <div className="space-y-1">
              <span className="text-[10px] uppercase font-semibold text-slate-400">Required API Permissions:</span>
              <div className="flex flex-wrap gap-1">
                {ds.requiredPermissions.map((perm) => (
                  <span
                    key={perm}
                    className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-300"
                  >
                    {perm}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Description */}
          <p className="text-xs text-slate-400 leading-relaxed">
            {ds.description}
          </p>

          {ds.provider === 'mock' && (
            <p className="text-[11px] text-amber-400/90 italic">
              Notice: Mock data source is strictly for local dev/test simulations. It is disabled in production environments.
            </p>
          )}

          {isDiscoveryUnsupported && (
            <p className="text-[11px] text-amber-400/80 italic">
              Notice: Generic buyer keyword search is not supported by official API. Restricted to authorized accounts and inbound leads.
            </p>
          )}

          {/* Connected Asset & Multi-Asset Switcher */}
          {ds.connectedAsset && (
            <div className="p-3 rounded-xl bg-indigo-950/40 border border-indigo-500/30 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-indigo-300 flex items-center gap-1.5 font-medium">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0" />
                  Connected {ds.connectedAsset.type === 'PAGE' ? 'Facebook Page' : 'TikTok Advertiser'}:
                </span>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded border bg-emerald-500/15 text-emerald-300 border-emerald-500/30">
                  BOUND
                </span>
              </div>
              <div className="text-sm font-semibold text-white pl-5">
                {ds.connectedAsset.name || ds.connectedAsset.id}
                <span className="text-[11px] font-mono text-slate-400 block font-normal">
                  ID: {ds.connectedAsset.id}
                </span>
              </div>

              {/* Multiple Asset Dropdown */}
              {ds.availableAssets && ds.availableAssets.length > 1 && (
                <div className="pt-2 border-t border-indigo-500/20 flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-300 whitespace-nowrap">Switch Asset:</span>
                  <select
                    value={ds.connectedAsset.id}
                    onChange={(e) => handleSelectAsset(ds.provider, e.target.value)}
                    disabled={selectingAsset === ds.provider}
                    className="bg-slate-900 border border-indigo-500/40 rounded px-2 py-1 text-xs text-slate-200 focus:outline-none focus:ring-1 focus:ring-indigo-500 max-w-[200px]"
                  >
                    {ds.availableAssets.map((asset) => (
                      <option key={asset.id} value={asset.id}>
                        {asset.name ? `${asset.name} (${asset.id})` : asset.id}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}

          {/* Lead Ingestion Ready vs Blocked Indicators */}
          {ds.provider === 'tiktok-lead-gen' && (
            <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs flex items-center justify-between text-amber-300">
              <span className="font-medium flex items-center gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 text-amber-400" />
                Live Webhook Ingestion:
              </span>
              <span className="font-bold text-[10px] uppercase tracking-wider">
                BLOCKED (Pending Partner Review)
              </span>
            </div>
          )}

          {ds.provider === 'facebook-lead-ads' && isConfigured && (
            <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-xs flex items-center justify-between text-emerald-300">
              <span className="font-medium flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                Live Webhook Ingestion:
              </span>
              <span className="font-bold text-[10px] uppercase tracking-wider">
                READY
              </span>
            </div>
          )}

          {/* Credential & Tested Details */}
          <div className="p-3 rounded-xl bg-slate-900/60 border border-slate-800/80 space-y-1.5 text-xs">
            {ds.requiresCredential ? (
              <div className="flex items-center justify-between">
                <span className="text-slate-400 flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-slate-500" />
                  Stored Credential:
                </span>
                <span className="font-mono text-slate-200">
                  {ds.credentialMasked ? ds.credentialMasked : 'Not Configured'}
                </span>
              </div>
            ) : (
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Authentication:</span>
                <span className="text-emerald-400 font-medium">No Key Required (Free Public)</span>
              </div>
            )}

            {ds.connectStatus && (
              <div className="flex items-center justify-between text-slate-400">
                <span>Connect Status:</span>
                <span
                  className={`font-semibold ${
                    ds.connectStatus === 'CONNECTED'
                      ? 'text-emerald-400'
                      : ds.connectStatus === 'DISABLED'
                      ? 'text-slate-400'
                      : ds.connectStatus === 'ERROR'
                      ? 'text-rose-400'
                      : 'text-amber-400'
                  }`}
                >
                  {ds.connectStatus}
                </span>
              </div>
            )}

            {ds.lastTestedAt && (
              <div className="flex items-center justify-between text-slate-400">
                <span>Last Tested:</span>
                <span>{formatDate(ds.lastTestedAt)}</span>
              </div>
            )}

            {ds.lastSyncAt && (
              <div className="flex items-center justify-between text-slate-400">
                <span>Last Inbound Sync:</span>
                <span>{formatDate(ds.lastSyncAt)}</span>
              </div>
            )}

            {ds.lastError && (
              <div className="flex items-center justify-between text-rose-400 text-[11px]">
                <span>Last Error:</span>
                <span className="truncate max-w-[200px]" title={ds.lastError}>
                  {ds.lastError}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Actions */}
        <div className="pt-3 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <button
              onClick={() => handleTestConnection(ds.provider)}
              disabled={isTesting || (ds.requiresCredential && !isConfigured) || (ds.provider === 'mock' && ds.status === 'DISABLED')}
              className="px-3 py-1.5 text-xs font-medium rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-800 transition flex items-center gap-1.5 disabled:opacity-50"
            >
              <Activity className={`w-3.5 h-3.5 ${isTesting ? 'animate-spin' : ''}`} />
              {isTesting ? 'Testing...' : 'Test Connection'}
            </button>

            {/* OAuth Connect / Reconnect Button */}
            {ds.oauthSupported && (
              <button
                onClick={() => handleConnectOAuth(ds.provider)}
                disabled={isConnectingOAuth === ds.provider}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition flex items-center gap-1.5 ${
                  ds.provider.startsWith('facebook')
                    ? 'bg-blue-600/20 hover:bg-blue-600/30 text-blue-300 border-blue-500/30'
                    : 'bg-rose-600/20 hover:bg-rose-600/30 text-rose-300 border-rose-500/30'
                } disabled:opacity-50`}
              >
                <ExternalLink className={`w-3.5 h-3.5 ${isConnectingOAuth === ds.provider ? 'animate-spin' : ''}`} />
                {isConnectingOAuth === ds.provider
                  ? 'Connecting...'
                  : isConfigured
                  ? `Reconnect ${ds.provider.startsWith('facebook') ? 'Facebook' : 'TikTok'}`
                  : `Connect ${ds.provider.startsWith('facebook') ? 'Facebook' : 'TikTok'}`}
              </button>
            )}

            {ds.requiresCredential && (
              <button
                onClick={() => {
                  setModalProvider(ds.provider);
                  setApiKeyInput('');
                }}
                className="px-3 py-1.5 text-xs font-medium rounded-lg bg-indigo-600/20 hover:bg-indigo-600/30 text-indigo-300 border border-indigo-500/30 transition flex items-center gap-1.5"
              >
                <Key className="w-3.5 h-3.5" />
                {ds.oauthSupported
                  ? isConfigured ? 'Manual Token' : 'Manual Key'
                  : isConfigured ? 'Rotate Key' : 'Configure Key'}
              </button>
            )}

            {ds.capabilities?.includes('INBOUND_LEADS') && (
              <button
                onClick={() => handleSyncLeads(ds.provider)}
                disabled={isSyncing || !isConfigured || !ds.isEnabled}
                className="px-3 py-1.5 text-xs font-medium rounded-lg bg-cyan-600/20 hover:bg-cyan-600/30 text-cyan-300 border border-cyan-500/30 transition flex items-center gap-1.5 disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                {isSyncing ? 'Syncing...' : 'Sync Leads'}
              </button>
            )}

            {ds.requiresCredential && isConfigured && (
              <button
                onClick={() => setDisconnectConfirmProvider(ds.provider)}
                disabled={isDisconnectingThis}
                className="px-3 py-1.5 text-xs font-medium rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border border-rose-500/20 transition flex items-center gap-1.5 disabled:opacity-50"
              >
                <X className="w-3.5 h-3.5" />
                Disconnect
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => handleToggleEnabled(ds.provider, ds.isEnabled)}
              disabled={isToggling || (ds.provider === 'mock' && ds.status === 'DISABLED')}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition flex items-center gap-1.5 ${
                ds.isEnabled
                  ? 'bg-slate-900 hover:bg-slate-800 text-slate-300 border-slate-800'
                  : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20 hover:bg-emerald-500/20'
              } disabled:opacity-40 disabled:cursor-not-allowed`}
            >
              <Power className="w-3.5 h-3.5" />
              {ds.isEnabled ? 'Disable' : 'Enable'}
            </button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <AppShell>
      <div className="space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-indigo-500/10 border border-indigo-500/20 text-indigo-400">
                <Database className="w-6 h-6" />
              </div>
              <div>
                <h1 className="text-2xl font-bold tracking-tight text-white">Data Sources & Credentials</h1>
                <p className="text-sm text-slate-400">
                  Manage discovery providers, AES-256-GCM encrypted credentials, and search strategies.
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={fetchDataSources}
              disabled={isLoading}
              className="px-3.5 py-2 text-sm font-medium rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition flex items-center gap-2 disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        {/* Settings Sub-navigation Tabs */}
        <div className="flex border-b border-slate-800 gap-2">
          <a
            href="/settings/data-sources"
            className="px-4 py-2.5 text-sm font-medium border-b-2 border-indigo-500 text-indigo-400 flex items-center gap-2"
          >
            <Database className="w-4 h-4" />
            Data Sources & Places
          </a>
          <a
            href="/settings/ai-models"
            className="px-4 py-2.5 text-sm font-medium border-b-2 border-transparent text-slate-400 hover:text-slate-200 hover:border-slate-700 flex items-center gap-2 transition"
          >
            <Sparkles className="w-4 h-4 text-amber-400" />
            AI Models & Gemini
          </a>
        </div>

        {/* Security Invariant Banner */}
        <div className="p-4 rounded-xl bg-slate-900 border border-slate-800 text-slate-300 flex items-start gap-3">
          <Shield className="w-5 h-5 text-emerald-400 flex-shrink-0 mt-0.5" />
          <div className="text-xs space-y-1">
            <p className="font-semibold text-white">
              AES-256-GCM Server-Side Encryption Guarantee
            </p>
            <p className="text-slate-400">
              API keys are encrypted in-memory before storage with a random 12-byte IV and authenticated tag.
              Plaintext secrets are never stored, logged, or returned in HTTP responses.
            </p>
          </div>
        </div>

        {/* Feedback Alert */}
        {feedback && (
          <div
            className={`p-4 rounded-xl border flex items-center gap-3 ${
              feedback.type === 'success'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
            }`}
          >
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-5 h-5 flex-shrink-0" />
            ) : (
              <AlertCircle className="w-5 h-5 flex-shrink-0" />
            )}
            <p className="text-sm font-medium">{feedback.message}</p>
          </div>
        )}

        {/* Test Result Banner */}
        {testResult && (
          <div
            className={`p-4 rounded-xl border flex items-start gap-3 ${
              testResult.connected
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
            }`}
          >
            {testResult.connected ? (
              <CheckCircle2 className="w-5 h-5 flex-shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-5 h-5 flex-shrink-0 mt-0.5" />
            )}
            <div>
              <p className="text-sm font-semibold">
                Connection Test: {testResult.connected ? 'Successful' : 'Failed'} ({testResult.provider})
              </p>
              <p className="text-xs mt-0.5 opacity-90">{testResult.message}</p>
            </div>
          </div>
        )}

        {/* Provider Cards Grid */}
        {isLoading && dataSources.length === 0 ? (
          <div className="py-20 text-center">
            <RefreshCw className="w-8 h-8 animate-spin mx-auto text-indigo-400 mb-3" />
            <p className="text-sm text-slate-400">Loading data sources...</p>
          </div>
        ) : error ? (
          <div className="p-8 rounded-xl bg-rose-500/10 border border-rose-500/20 text-center">
            <AlertCircle className="w-8 h-8 mx-auto text-rose-400 mb-2" />
            <p className="text-sm text-rose-300">{error}</p>
          </div>
        ) : (
          <div className="space-y-10">
            {/* GROUP 1: Buyer Discovery Sources */}
            <div className="space-y-4">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <div>
                  <h2 className="text-base font-bold text-white flex items-center gap-2">
                    <Globe className="w-4 h-4 text-emerald-400" />
                    Buyer Discovery Sources
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Live providers with DISCOVERY capability searched automatically by Sales Missions to find wholesale buyers.
                  </p>
                </div>
                <span className="text-xs px-2.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-semibold">
                  {dataSources.filter((ds) => ds.group === 'DISCOVERY' || (ds.capabilities && ds.capabilities.includes('DISCOVERY'))).length} Sources
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                {dataSources
                  .filter((ds) => ds.group === 'DISCOVERY' || (ds.capabilities && ds.capabilities.includes('DISCOVERY')))
                  .map((ds) => renderCard(ds))}
              </div>
            </div>

            {/* GROUP 2: Inbound Lead Sources */}
            <div className="space-y-4">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <div>
                  <h2 className="text-base font-bold text-white flex items-center gap-2">
                    <Layers className="w-4 h-4 text-cyan-400" />
                    Inbound Lead Sources
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Authorized advertising lead forms and inbound buyer inquiries (INBOUND_LEADS). Ingested into missions via webhook/sync — NOT called as arbitrary keyword search engines.
                  </p>
                </div>
                <span className="text-xs px-2.5 py-0.5 rounded-full bg-cyan-500/10 text-cyan-400 border border-cyan-500/20 font-semibold">
                  {dataSources.filter((ds) => ds.group === 'INBOUND_LEADS' || (ds.capabilities?.includes('INBOUND_LEADS') && !ds.capabilities?.includes('DISCOVERY'))).length} Sources
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                {dataSources
                  .filter((ds) => ds.group === 'INBOUND_LEADS' || (ds.capabilities?.includes('INBOUND_LEADS') && !ds.capabilities?.includes('DISCOVERY')))
                  .map((ds) => renderCard(ds))}
              </div>
            </div>

            {/* GROUP 3: Enrichment / Authorized Account Sources */}
            <div className="space-y-4">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <div>
                  <h2 className="text-base font-bold text-white flex items-center gap-2">
                    <Share2 className="w-4 h-4 text-indigo-400" />
                    Enrichment / Authorized Account Sources
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Connected commercial accounts, owned business page assets, and website domain verification (OWNED_ASSET, ENRICHMENT).
                  </p>
                </div>
                <span className="text-xs px-2.5 py-0.5 rounded-full bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 font-semibold">
                  {dataSources.filter((ds) => ds.group === 'ENRICHMENT_ACCOUNT' || (!ds.capabilities?.includes('DISCOVERY') && !ds.capabilities?.includes('INBOUND_LEADS'))).length} Sources
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                {dataSources
                  .filter((ds) => ds.group === 'ENRICHMENT_ACCOUNT' || (!ds.capabilities?.includes('DISCOVERY') && !ds.capabilities?.includes('INBOUND_LEADS')))
                  .map((ds) => renderCard(ds))}
              </div>
            </div>
          </div>
        )}

        {/* Modal: Configure API Key */}
        {modalProvider && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm">
            <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl shadow-xl overflow-hidden p-6 space-y-5">
              <div className="flex items-center justify-between pb-3 border-b border-slate-800">
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <Lock className="w-4 h-4 text-indigo-400" />
                  Configure {modalProvider || 'Provider'} Credentials
                </h3>
                <button
                  onClick={() => setModalProvider(null)}
                  className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <form onSubmit={handleConfigureKey} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                    {modalProvider === 'facebook-business' || modalProvider === 'facebook-lead-ads'
                      ? 'Meta Page Access Token'
                      : modalProvider === 'tiktok-business' || modalProvider === 'tiktok-lead-gen'
                      ? 'TikTok Business Access Token'
                      : 'API Key / Token'}
                  </label>
                  <input
                    type="password"
                    required
                    placeholder={
                      modalProvider?.startsWith('facebook')
                        ? 'EAAB...'
                        : modalProvider?.startsWith('tiktok')
                        ? 'act_...'
                        : 'AIzaSy...'
                    }
                    value={apiKeyInput}
                    onChange={(e) => setApiKeyInput(e.target.value)}
                    className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-800 rounded-lg text-sm text-slate-100 placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-indigo-500 font-mono"
                  />
                  <p className="text-[11px] text-slate-400 mt-1.5">
                    Stored securely using server-side AES-256-GCM. Plaintext is never saved, logged, or exposed.
                  </p>
                </div>

                <div className="pt-3 border-t border-slate-800 flex items-center justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => setModalProvider(null)}
                    className="px-4 py-2 text-sm rounded-lg bg-slate-800 text-slate-300 hover:bg-slate-700 transition"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSavingKey || apiKeyInput.trim().length < 5}
                    className="px-4 py-2 text-sm font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white transition disabled:opacity-50 flex items-center gap-2"
                  >
                    {isSavingKey ? (
                      <>
                        <RefreshCw className="w-4 h-4 animate-spin" />
                        Encrypting...
                      </>
                    ) : (
                      'Save & Encrypt'
                    )}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Modal: Confirm Disconnect */}
        {disconnectConfirmProvider && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm">
            <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl shadow-xl overflow-hidden p-6 space-y-5">
              <div className="flex items-center justify-between pb-3 border-b border-slate-800">
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <AlertCircle className="w-5 h-5 text-rose-400" />
                  Disconnect {disconnectConfirmProvider}?
                </h3>
                <button
                  onClick={() => setDisconnectConfirmProvider(null)}
                  className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="text-xs text-slate-300 space-y-2">
                <p>
                  Are you sure you want to disconnect <strong className="text-white">{disconnectConfirmProvider}</strong>?
                </p>
                <p className="text-slate-400">
                  This will revoke provider access permissions, wipe all stored encrypted credentials from the database, and deactivate inbound lead processing for this tenant.
                </p>
              </div>

              <div className="pt-3 border-t border-slate-800 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setDisconnectConfirmProvider(null)}
                  className="px-4 py-2 text-sm rounded-lg bg-slate-800 text-slate-300 hover:bg-slate-700 transition"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const providerToDisconnect = disconnectConfirmProvider;
                    setDisconnectConfirmProvider(null);
                    handleDisconnect(providerToDisconnect);
                  }}
                  className="px-4 py-2 text-sm font-medium rounded-lg bg-rose-600 hover:bg-rose-500 text-white transition flex items-center gap-2"
                >
                  Confirm Disconnect
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}

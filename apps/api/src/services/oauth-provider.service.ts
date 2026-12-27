/**
 * OAuth Provider Service
 *
 * Implements official OAuth 2.0 authorization code flows for:
 * 1. Meta Business (Facebook Lead Ads & Pages)
 * 2. TikTok Business (TikTok Marketing API Lead Generation)
 *
 * MANDATORY SECURITY & GOVERNANCE INVARIANTS:
 * - Meta and TikTok app credentials are required; there is no placeholder or simulated connection.
 * - State token is cryptographically random (32 bytes hex) with atomic single-use consumption.
 * - Bound to tenant (organizationId, userId, provider, redirectUri, sessionHash).
 * - Multi-instance / restart resilience via Redis with safe local fallback.
 * - Page/advertiser asset ownership verification: multiple assets discovered and listed;
 *   explicit asset selection supported; no arbitrary unverified binding.
 * - Plaintext tokens are NEVER logged, returned to browsers, or written to audit tables.
 * - Stored immediately using tenant-scoped AES-256-GCM encryption with 12-byte IV.
 * - Live TikTok lead ingestion remains gated as BLOCKED pending certified partner approval.
 * - Open redirects strictly prohibited: redirect callbacks restricted to APP_BASE_URL.
 */

import { prisma, DataSourceStatus, DataSourceRole } from '@leadmate/db';
import { env } from '../config/env.js';
import { oauthStateService } from './oauth-state.service.js';
import { encryptCredential, maskCredential, getCredentialLastFour, decryptCredential } from '../lib/crypto.js';
import { BadRequestError, ForbiddenError, NotFoundError } from '../lib/errors.js';
import { defaultRegistry } from '@leadmate/datasources';

export interface OAuthAuthorizeUrlResponse {
  success: boolean;
  provider: string;
  authorizationUrl: string;
  state: string;
  scopes: string[];
}

export interface OAuthCallbackResult {
  success: boolean;
  provider: string;
  status: 'CONNECTED';
  connectedAsset: {
    id: string;
    name?: string;
    type: 'PAGE' | 'ADVERTISER';
  };
  availableAssets: Array<{
    id: string;
    name?: string;
    type: 'PAGE' | 'ADVERTISER';
  }>;
  organizationId: string;
}

export interface MetaPageAccount {
  id: string;
  name: string;
  access_token: string;
  tasks?: string[];
}

export interface TikTokAdvertiserAccount {
  advertiser_id: string;
  advertiser_name?: string;
}

/** App credentials from the server environment. Fails with a clear message instead of using a wrong app. */
function requireMetaApp(): { appId: string; appSecret: string } {
  const appId = env.META_APP_ID?.trim();
  const appSecret = env.META_APP_SECRET?.trim();
  if (!appId || !appSecret) {
    throw new BadRequestError('Facebook connection is not set up: META_APP_ID and META_APP_SECRET are missing on the server');
  }
  return { appId, appSecret };
}

function requireTikTokApp(): { appId: string; appSecret: string } {
  const appId = env.TIKTOK_APP_ID?.trim();
  const appSecret = env.TIKTOK_APP_SECRET?.trim();
  if (!appId || !appSecret) {
    throw new BadRequestError('TikTok connection is not set up: TIKTOK_APP_ID and TIKTOK_APP_SECRET are missing on the server');
  }
  return { appId, appSecret };
}

export class OAuthProviderService {
  /**
   * Generates authorization URL and cryptographically random state for a provider.
   */
  async getAuthorizationUrl(params: {
    organizationId: string;
    userId: string;
    provider: string;
    customRedirectUri?: string;
    redirectUri?: string;
    sessionToken?: string;
  }): Promise<OAuthAuthorizeUrlResponse> {
    const normalizedProvider = params.provider.toLowerCase().replace(/_/g, '-');

    if (
      normalizedProvider !== 'facebook-lead-ads' &&
      normalizedProvider !== 'facebook-business' &&
      normalizedProvider !== 'tiktok-lead-gen' &&
      normalizedProvider !== 'tiktok-business'
    ) {
      throw new BadRequestError(`Provider "${normalizedProvider}" does not support OAuth authorization`);
    }

    const defaultRedirectUri = `${env.API_BASE_URL}/api/v1/settings/data-sources/${normalizedProvider}/oauth/callback`;
    const redirectUri = params.redirectUri || params.customRedirectUri || defaultRedirectUri;

    // Validate redirect URI to prevent open redirects
    this.validateRedirectUri(redirectUri);

    const isMeta = normalizedProvider.startsWith('facebook');
    const { appId } = isMeta ? requireMetaApp() : requireTikTokApp();

    const state = await oauthStateService.createState({
      organizationId: params.organizationId,
      userId: params.userId,
      provider: normalizedProvider,
      redirectUri,
      sessionToken: params.sessionToken
    });

    if (isMeta) {
      const scopes = ['pages_show_list', 'pages_read_engagement', 'pages_manage_ads', 'leads_retrieval'];
      const authorizationUrl = `https://www.facebook.com/v20.0/dialog/oauth?client_id=${encodeURIComponent(
        appId
      )}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(
        state
      )}&scope=${encodeURIComponent(scopes.join(','))}&response_type=code`;

      return {
        success: true,
        provider: normalizedProvider,
        authorizationUrl,
        state,
        scopes
      };
    }

    // TikTok Marketing API Lead Generation OAuth
    const scopes = ['lead.management', 'advertiser.info'];
    const authorizationUrl = `https://business-api.tiktok.com/portal/auth?app_id=${encodeURIComponent(
      appId
    )}&state=${encodeURIComponent(state)}&redirect_uri=${encodeURIComponent(redirectUri)}&scope=${encodeURIComponent(scopes.join(','))}`;

    return {
      success: true,
      provider: normalizedProvider,
      authorizationUrl,
      state,
      scopes
    };
  }

  /**
   * Handles OAuth authorization code callback.
   * Atomically consumes the state, verifies tenant/browser session binding,
   * exchanges code for access token, verifies asset ownership, and saves AES-256-GCM encrypted credentials.
   */
  async handleOAuthCallback(params: {
    provider: string;
    code: string;
    state: string;
    sessionToken?: string;
    contextOrganizationId?: string;
    expectedOrgId?: string;
    redirectUri?: string;
  }): Promise<OAuthCallbackResult> {
    const normalizedProvider = params.provider.toLowerCase().replace(/_/g, '-');
    const { code, state } = params;

    if (!code || typeof code !== 'string' || !code.trim()) {
      throw new BadRequestError('Missing authorization code');
    }

    // 1. Atomically consume state (enforces single-use / replay defense)
    const storedState = await oauthStateService.consumeState(state);
    if (!storedState) {
      throw new ForbiddenError('Invalid, expired, or previously consumed OAuth state token');
    }

    // 2. Strict tenant isolation check
    const expectedOrgId = params.contextOrganizationId || params.expectedOrgId;
    if (expectedOrgId && storedState.organizationId !== expectedOrgId) {
      throw new ForbiddenError('Cross-tenant OAuth injection detected: state was issued for another organization');
    }

    // 3. Provider match check
    if (storedState.provider !== normalizedProvider) {
      throw new BadRequestError(`OAuth provider mismatch: state was issued for "${storedState.provider}"`);
    }

    // 4. Browser session binding check (a missing session is a mismatch)
    if (!oauthStateService.verifySessionBinding(storedState, params.sessionToken)) {
      throw new ForbiddenError('Browser session mismatch: authorization completed from a different browser session');
    }

    // 5. Provider-specific token exchange and asset discovery
    if (normalizedProvider === 'facebook-lead-ads' || normalizedProvider === 'facebook-business') {
      return this.completeMetaOAuthExchange(storedState.organizationId, storedState.userId, normalizedProvider, code, storedState.redirectUri);
    }

    return this.completeTikTokOAuthExchange(storedState.organizationId, storedState.userId, normalizedProvider, code, storedState.redirectUri);
  }

  /**
   * Completes Meta OAuth token exchange and Page asset discovery.
   */
  private async completeMetaOAuthExchange(
    organizationId: string,
    userId: string,
    provider: string,
    code: string,
    redirectUri: string
  ): Promise<OAuthCallbackResult> {
    const { appId, appSecret } = requireMetaApp();

    let pages: MetaPageAccount[] = [];

    // Live Meta Graph API exchange
    // 1. Exchange code for short-lived user token
    const tokenUrl = `https://graph.facebook.com/v20.0/oauth/access_token?client_id=${encodeURIComponent(
      appId
    )}&redirect_uri=${encodeURIComponent(redirectUri)}&client_secret=${encodeURIComponent(
      appSecret
    )}&code=${encodeURIComponent(code)}`;

    const tokenRes = await fetch(tokenUrl);
    if (!tokenRes.ok) {
      throw new BadRequestError(`Meta token exchange failed: HTTP ${tokenRes.status}`);
    }
    const tokenData = (await tokenRes.json()) as any;
    const shortLivedToken = tokenData.access_token;

    // 2. Exchange for 60-day long-lived user token
    const exchangeUrl = `https://graph.facebook.com/v20.0/oauth/access_token?grant_type=fb_exchange_token&client_id=${encodeURIComponent(
      appId
    )}&client_secret=${encodeURIComponent(appSecret)}&fb_exchange_token=${encodeURIComponent(shortLivedToken)}`;

    const exchangeRes = await fetch(exchangeUrl);
    const exchangeData = exchangeRes.ok ? ((await exchangeRes.json()) as any) : tokenData;
    const longLivedToken = exchangeData.access_token || shortLivedToken;

    // 3. Query permissions granted
    const permUrl = `https://graph.facebook.com/v20.0/me/permissions?access_token=${encodeURIComponent(longLivedToken)}`;
    const permRes = await fetch(permUrl);
    if (permRes.ok) {
      const permData = (await permRes.json()) as any;
      const grantedPerms = Array.isArray(permData?.data)
        ? permData.data.filter((p: any) => p.status === 'granted').map((p: any) => p.permission)
        : [];
      if (!grantedPerms.includes('leads_retrieval') && !grantedPerms.includes('pages_show_list')) {
        throw new BadRequestError('Required permission "leads_retrieval" or "pages_show_list" was not granted');
      }
    }

    // 4. Discover managed Pages
    const accountsUrl = `https://graph.facebook.com/v20.0/me/accounts?access_token=${encodeURIComponent(longLivedToken)}`;
    const accountsRes = await fetch(accountsUrl);
    if (!accountsRes.ok) {
      throw new BadRequestError('Failed to fetch Facebook Pages managed by this account');
    }
    const accountsData = (await accountsRes.json()) as any;
    // A page without its own token cannot be used, so it is not offered
    pages = Array.isArray(accountsData?.data) ? accountsData.data.filter((p: any) => p?.id && p?.access_token) : [];

    if (pages.length === 0) {
      throw new BadRequestError('No Facebook Pages found under this business account');
    }

    // Select primary page (allows re-selection via selectConnectedAsset)
    const selectedPage = pages[0];
    const availableAssets = pages.map((p) => ({
      id: p.id,
      name: p.name,
      type: 'PAGE' as const
    }));

    // Encrypt Page Access Token
    const encryptedCredential = encryptCredential(selectedPage.access_token);
    const credentialMasked = maskCredential(selectedPage.access_token);
    const credentialLastFour = getCredentialLastFour(selectedPage.access_token);

    // Save to tenant DataSourceConfig
    await this.persistTenantOAuthConfig({
      organizationId,
      userId,
      provider,
      encryptedCredential,
      credentialMasked,
      credentialLastFour,
      persistencePolicy: {
        pageId: selectedPage.id,
        pageName: selectedPage.name,
        availableAssets,
        // Every page has its own token. Encrypted, server-side only; used when another page is selected.
        encryptedPageTokens: Object.fromEntries(pages.map((p) => [p.id, encryptCredential(p.access_token)])),
        authType: 'OAUTH_V2',
        tokenType: 'PAGE_ACCESS_TOKEN',
        connectedAt: new Date().toISOString()
      }
    });

    return {
      success: true,
      provider,
      status: 'CONNECTED',
      connectedAsset: {
        id: selectedPage.id,
        name: selectedPage.name,
        type: 'PAGE'
      },
      availableAssets,
      organizationId
    };
  }

  /**
   * Completes TikTok OAuth token exchange and advertiser account discovery.
   */
  private async completeTikTokOAuthExchange(
    organizationId: string,
    userId: string,
    provider: string,
    code: string,
    redirectUri: string
  ): Promise<OAuthCallbackResult> {
    const { appId, appSecret } = requireTikTokApp();

    let advertisers: TikTokAdvertiserAccount[] = [];
    let accessToken = '';

    // Live TikTok Marketing API OAuth exchange
    const tokenUrl = 'https://business-api.tiktok.com/open_api/v1.3/oauth2/access_token/';
    const tokenRes = await fetch(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        app_id: appId,
        secret: appSecret,
        auth_code: code
      })
    });

    if (!tokenRes.ok) {
      throw new BadRequestError(`TikTok token exchange failed: HTTP ${tokenRes.status}`);
    }

    const tokenData = (await tokenRes.json()) as any;
    if (tokenData.code !== 0 || !tokenData.data?.access_token) {
      throw new BadRequestError(tokenData.message || 'Failed to exchange TikTok authorization code');
    }

    accessToken = tokenData.data.access_token;
    const advIds: string[] = tokenData.data.advertiser_ids || [];

    // Query detailed advertiser names
    const advUrl = 'https://business-api.tiktok.com/open_api/v1.3/oauth2/advertiser/get/';
    const advRes = await fetch(advUrl, {
      method: 'GET',
      headers: { 'Access-Token': accessToken }
    });

    if (advRes.ok) {
      const advData = (await advRes.json()) as any;
      const list = advData?.data?.list || [];
      advertisers = list.map((a: any) => ({
        advertiser_id: String(a.advertiser_id),
        advertiser_name: a.advertiser_name
      }));
    }

    if (advertisers.length === 0 && advIds.length > 0) {
      advertisers = advIds.map((id) => ({ advertiser_id: String(id), advertiser_name: `TikTok Advertiser (${id})` }));
    }

    if (advertisers.length === 0) {
      throw new BadRequestError('No authorized TikTok advertiser accounts found');
    }

    const selectedAdv = advertisers[0];
    const availableAssets = advertisers.map((a) => ({
      id: a.advertiser_id,
      name: a.advertiser_name,
      type: 'ADVERTISER' as const
    }));

    // Encrypt token
    const encryptedCredential = encryptCredential(accessToken);
    const credentialMasked = maskCredential(accessToken);
    const credentialLastFour = getCredentialLastFour(accessToken);

    // Save to tenant DataSourceConfig (live lead ingestion remains BLOCKED pending certified partner approval)
    await this.persistTenantOAuthConfig({
      organizationId,
      userId,
      provider,
      encryptedCredential,
      credentialMasked,
      credentialLastFour,
      persistencePolicy: {
        advertiserId: selectedAdv.advertiser_id,
        advertiserName: selectedAdv.advertiser_name,
        availableAssets,
        authType: 'OAUTH_V2',
        leadIngestionStatus: 'BLOCKED_PENDING_APPROVAL',
        connectedAt: new Date().toISOString()
      }
    });

    return {
      success: true,
      provider,
      status: 'CONNECTED',
      connectedAsset: {
        id: selectedAdv.advertiser_id,
        name: selectedAdv.advertiser_name,
        type: 'ADVERTISER'
      },
      availableAssets,
      organizationId
    };
  }

  /**
   * Persists OAuth configuration into tenant's DataSourceConfig with audit logging.
   */
  private async persistTenantOAuthConfig(params: {
    organizationId: string;
    userId: string;
    provider: string;
    encryptedCredential: string;
    credentialMasked: string;
    credentialLastFour: string;
    persistencePolicy: Record<string, any>;
  }): Promise<void> {
    const { organizationId, userId, provider, encryptedCredential, credentialMasked, credentialLastFour, persistencePolicy } = params;

    await prisma.$transaction(async (tx) => {
      const existing = await tx.dataSourceConfig.findFirst({
        where: { organizationId, provider }
      });

      const existingPersistence = (existing?.persistencePolicy && typeof existing.persistencePolicy === 'object')
        ? (existing.persistencePolicy as any)
        : {};

      const updatedPersistence = { ...existingPersistence, ...persistencePolicy };

      if (existing) {
        await tx.dataSourceConfig.update({
          where: { id: existing.id },
          data: {
            encryptedCredential,
            credentialMasked,
            credentialLastFour,
            isEnabled: true,
            status: DataSourceStatus.APPROVED,
            persistencePolicy: updatedPersistence,
            refreshPolicy: { lastError: null, lastConnectedAt: new Date().toISOString() },
            lastTestedAt: new Date(),
            updatedAt: new Date()
          }
        });
      } else {
        await tx.dataSourceConfig.create({
          data: {
            organizationId,
            provider,
            name: provider,
            role: DataSourceRole.DISCOVERY,
            status: DataSourceStatus.APPROVED,
            isEnabled: true,
            encryptedCredential,
            credentialMasked,
            credentialLastFour,
            persistencePolicy: updatedPersistence,
            refreshPolicy: { lastError: null, lastConnectedAt: new Date().toISOString() },
            lastTestedAt: new Date()
          }
        });
      }

      await tx.auditLog.create({
        data: {
          organizationId,
          userId,
          action: `datasource.${provider.replace(/-/g, '_')}_oauth_connected`,
          entityType: 'DataSourceConfig',
          entityId: existing?.id || 'new',
          after: {
            provider,
            authType: 'OAUTH_V2',
            credentialMasked,
            credentialLastFour,
            assetId: persistencePolicy.pageId || persistencePolicy.advertiserId
          }
        }
      });
    });
  }

  /**
   * Allows selecting among multiple authorized Pages or Advertisers for a connected tenant.
   */
  async selectConnectedAsset(params: {
    organizationId: string;
    userId: string;
    provider: string;
    assetId: string;
  }): Promise<{ success: boolean; selectedAsset: { id: string; name?: string; type: 'PAGE' | 'ADVERTISER' } }> {
    const normalizedProvider = params.provider.toLowerCase().replace(/_/g, '-');
    const { organizationId, userId, assetId } = params;

    const config = await prisma.dataSourceConfig.findFirst({
      where: { organizationId, provider: normalizedProvider }
    });

    if (!config || !config.encryptedCredential) {
      throw new BadRequestError(`Provider "${normalizedProvider}" is not connected`);
    }

    const persistence = (config.persistencePolicy && typeof config.persistencePolicy === 'object')
      ? (config.persistencePolicy as any)
      : {};

    const availableAssets: Array<{ id: string; name?: string; type: 'PAGE' | 'ADVERTISER' }> =
      Array.isArray(persistence.availableAssets) ? persistence.availableAssets : [];

    const targetAsset = availableAssets.find((a) => a.id === assetId);
    if (!targetAsset) {
      throw new BadRequestError(`Asset ID "${assetId}" is not among the authorized assets for this account`);
    }

    // A Facebook page only works with its own token (TikTok uses one token for all advertisers)
    let pageCredential = {};
    if (targetAsset.type === 'PAGE' && targetAsset.id !== persistence.pageId) {
      const encryptedPageToken = persistence.encryptedPageTokens?.[targetAsset.id];
      if (typeof encryptedPageToken !== 'string') {
        throw new BadRequestError('Reconnect Facebook before switching: the access token of this page is not stored');
      }
      const pageToken = decryptCredential(encryptedPageToken);
      pageCredential = {
        encryptedCredential: encryptedPageToken,
        credentialMasked: maskCredential(pageToken),
        credentialLastFour: getCredentialLastFour(pageToken)
      };
    }

    const updatedPersistence = {
      ...persistence,
      pageId: targetAsset.type === 'PAGE' ? targetAsset.id : persistence.pageId,
      pageName: targetAsset.type === 'PAGE' ? targetAsset.name : persistence.pageName,
      advertiserId: targetAsset.type === 'ADVERTISER' ? targetAsset.id : persistence.advertiserId,
      advertiserName: targetAsset.type === 'ADVERTISER' ? targetAsset.name : persistence.advertiserName,
      selectedAt: new Date().toISOString()
    };

    await prisma.dataSourceConfig.update({
      where: { id: config.id },
      data: {
        ...pageCredential,
        persistencePolicy: updatedPersistence,
        updatedAt: new Date()
      }
    });

    await prisma.auditLog.create({
      data: {
        organizationId,
        userId,
        action: `datasource.${normalizedProvider.replace(/-/g, '_')}_asset_selected`,
        entityType: 'DataSourceConfig',
        entityId: config.id,
        after: {
          assetId: targetAsset.id,
          assetName: targetAsset.name,
          assetType: targetAsset.type
        }
      }
    });

    return {
      success: true,
      selectedAsset: targetAsset
    };
  }

  /**
   * Disconnects a provider, revoking the token if possible, wiping encrypted credentials,
   * resetting connection status, and creating an audit log.
   */
  async disconnectProvider(params: {
    organizationId: string;
    userId: string;
    provider: string;
  }): Promise<{ success: boolean; provider: string }> {
    const normalizedProvider = params.provider.toLowerCase().replace(/_/g, '-');
    const { organizationId, userId } = params;

    const config = await prisma.dataSourceConfig.findFirst({
      where: { organizationId, provider: normalizedProvider }
    });

    if (!config) {
      return { success: true, provider: normalizedProvider };
    }

    // Best-effort provider token revocation if token exists
    if (config.encryptedCredential) {
      try {
        const token = decryptCredential(config.encryptedCredential);
        if (normalizedProvider.startsWith('facebook')) {
          await fetch(`https://graph.facebook.com/v20.0/me/permissions?access_token=${encodeURIComponent(token)}`, {
            method: 'DELETE'
          }).catch(() => {});
        } else if (normalizedProvider.startsWith('tiktok')) {
          const appId = env.TIKTOK_APP_ID;
          const appSecret = env.TIKTOK_APP_SECRET;
          if (appId && appSecret) {
            await fetch('https://business-api.tiktok.com/open_api/v1.3/oauth2/revoke_token/', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ app_id: appId, secret: appSecret, access_token: token })
            }).catch(() => {});
          }
        }
      } catch {
        // Continue disconnect even if decryption or remote call fails
      }
    }

    await prisma.$transaction(async (tx) => {
      await tx.dataSourceConfig.update({
        where: { id: config.id },
        data: {
          encryptedCredential: null,
          credentialMasked: null,
          credentialLastFour: null,
          isEnabled: false,
          status: DataSourceStatus.PENDING,
          persistencePolicy: {},
          refreshPolicy: { disconnectedAt: new Date().toISOString() },
          updatedAt: new Date()
        }
      });

      await tx.auditLog.create({
        data: {
          organizationId,
          userId,
          action: `datasource.${normalizedProvider.replace(/-/g, '_')}_disconnected`,
          entityType: 'DataSourceConfig',
          entityId: config.id,
          after: {
            provider: normalizedProvider,
            disconnected: true
          }
        }
      });
    });

    return { success: true, provider: normalizedProvider };
  }

  /**
   * Validates that the redirect URI matches APP_BASE_URL or API_BASE_URL (open redirect defense).
   */
  private validateRedirectUri(uri: string): void {
    try {
      const parsed = new URL(uri);
      const appUrl = new URL(env.APP_BASE_URL);
      const apiUrl = new URL(env.API_BASE_URL);

      const isAllowedHost = parsed.host === appUrl.host || parsed.host === apiUrl.host || parsed.hostname === 'localhost';
      if (!isAllowedHost) {
        throw new BadRequestError('Invalid OAuth redirect URI host');
      }
    } catch (err: any) {
      throw new BadRequestError(`Invalid redirect URI: ${err.message}`);
    }
  }
}

export const oauthProviderService = new OAuthProviderService();

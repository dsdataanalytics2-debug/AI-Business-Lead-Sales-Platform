import type { Request, Response, NextFunction } from 'express';
import { datasourceSettingsService } from '../services/datasource-settings.service.js';
import {
  configureGooglePlacesSchema,
  testGooglePlacesSchema,
  configureProviderCredentialSchema,
  hasPermission,
  Permissions,
  type Role
} from '@leadmate/shared';
import { BadRequestError, ForbiddenError } from '../lib/errors.js';
import { oauthProviderService } from '../services/oauth-provider.service.js';
import { env } from '../config/env.js';
import { SESSION_COOKIE_NAME, sessionService } from '../services/session.service.js';

export class DatasourceSettingsController {
  async listDataSources(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const organizationId = req.user!.organizationId;
      const data = await datasourceSettingsService.listDataSources(organizationId);
      res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  }

  async configureGooglePlaces(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const organizationId = req.user!.organizationId;
      const userId = req.user!.id;
      const parsed = configureGooglePlacesSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new BadRequestError(parsed.error.errors[0]?.message || 'Invalid request body');
      }

      const result = await datasourceSettingsService.configureGooglePlaces(
        organizationId,
        userId,
        parsed.data.apiKey
      );

      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }

  async testGooglePlaces(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const organizationId = req.user!.organizationId;
      const parsed = testGooglePlacesSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new BadRequestError(parsed.error.errors[0]?.message || 'Invalid request body');
      }

      const result = await datasourceSettingsService.testGooglePlaces(
        organizationId,
        parsed.data.apiKey
      );

      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }

  async configureProvider(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const organizationId = req.user!.organizationId;
      const userId = req.user!.id;
      const { provider } = req.params;
      const parsed = configureProviderCredentialSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new BadRequestError(parsed.error.errors[0]?.message || 'Invalid request body');
      }

      const result = await datasourceSettingsService.configureProvider(
        organizationId,
        userId,
        provider,
        parsed.data.apiKey
      );

      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }

  async testProvider(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const organizationId = req.user!.organizationId;
      const { provider } = req.params;
      const apiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey : undefined;

      const result = await datasourceSettingsService.testProvider(
        organizationId,
        provider,
        apiKey
      );

      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }

  async setActiveProvider(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const organizationId = req.user!.organizationId;
      const userId = req.user!.id;
      const { provider } = req.params;

      const result = await datasourceSettingsService.setActiveProvider(
        organizationId,
        userId,
        provider
      );

      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }

  async toggleProviderEnabled(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const organizationId = req.user!.organizationId;
      const userId = req.user!.id;
      const { provider } = req.params;
      const enabled = Boolean(req.body.enabled);

      const result = await datasourceSettingsService.setProviderEnabled(
        organizationId,
        userId,
        provider,
        enabled
      );

      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }

  async disconnectProvider(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const organizationId = req.user!.organizationId;
      const userId = req.user!.id;
      const { provider } = req.params;

      const result = await datasourceSettingsService.disconnectProvider(
        organizationId,
        userId,
        provider
      );

      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }

  async syncInboundLeads(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const organizationId = req.user!.organizationId;
      const userId = req.user!.id;
      const { provider } = req.params;
      const missionId = typeof req.body?.missionId === 'string' ? req.body.missionId : undefined;

      const result = await datasourceSettingsService.syncInboundLeads(
        organizationId,
        userId,
        provider,
        missionId
      );

      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }

  async getOAuthAuthorizeUrl(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const organizationId = req.user!.organizationId;
      const userId = req.user!.id;
      const { provider } = req.params;
      const redirectUri = typeof req.query.redirectUri === 'string'
        ? req.query.redirectUri
        : undefined;

      const sessionToken = req.cookies?.[SESSION_COOKIE_NAME];

      const result = await oauthProviderService.getAuthorizationUrl({
        organizationId,
        userId,
        provider,
        redirectUri,
        sessionToken
      });

      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }

  async handleOAuthCallbackGet(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const { provider } = req.params;
    const code = typeof req.query.code === 'string' ? req.query.code : undefined;
    const state = typeof req.query.state === 'string' ? req.query.state : undefined;
    const error = typeof req.query.error === 'string' ? req.query.error : undefined;
    const errorDescription = typeof req.query.error_description === 'string' ? req.query.error_description : undefined;
    const sessionToken = req.cookies?.[SESSION_COOKIE_NAME];

    const appBaseUrl = env.APP_BASE_URL.replace(/\/$/, '');

    if (error || !code || !state) {
      const message = errorDescription || error || 'OAuth authorization was cancelled or failed';
      return res.redirect(
        `${appBaseUrl}/settings/data-sources?status=error&provider=${encodeURIComponent(provider)}&message=${encodeURIComponent(message.slice(0, 100))}`
      );
    }

    try {
      // The provider redirects the browser here, so the login is checked now and not by middleware
      const validated = sessionToken ? await sessionService.validateSession(sessionToken) : null;
      if (!validated || !hasPermission(validated.user.role as Role, Permissions.USERS_MANAGE)) {
        throw new ForbiddenError('Sign in as an administrator in this browser and connect again');
      }

      const result = await oauthProviderService.handleOAuthCallback({
        provider,
        code,
        state,
        sessionToken,
        expectedOrgId: validated.user.organizationId
      });

      return res.redirect(
        `${appBaseUrl}/settings/data-sources?status=connected&provider=${encodeURIComponent(result.provider)}&assetName=${encodeURIComponent(result.connectedAsset?.name || '')}`
      );
    } catch (err: any) {
      const message = err?.message || 'OAuth authorization failed';
      return res.redirect(
        `${appBaseUrl}/settings/data-sources?status=error&provider=${encodeURIComponent(provider)}&message=${encodeURIComponent(message.slice(0, 100))}`
      );
    }
  }

  async handleOAuthCallbackPost(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { provider } = req.params;
      const { code, state, redirectUri } = req.body;
      const sessionToken = req.cookies?.[SESSION_COOKIE_NAME] ;

      if (!code || typeof code !== 'string') {
        throw new BadRequestError('Authorization code is required');
      }
      if (!state || typeof state !== 'string') {
        throw new BadRequestError('OAuth state is required');
      }

      const result = await oauthProviderService.handleOAuthCallback({
        provider,
        code,
        state,
        redirectUri,
        sessionToken,
        expectedOrgId: req.user?.organizationId
      });

      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }

  async selectConnectedAsset(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const organizationId = req.user!.organizationId;
      const userId = req.user!.id;
      const { provider } = req.params;
      const { assetId } = req.body;

      if (!assetId || typeof assetId !== 'string') {
        throw new BadRequestError('Asset ID is required');
      }

      const result = await oauthProviderService.selectConnectedAsset({
        organizationId,
        userId,
        provider,
        assetId
      });

      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }
}

export const datasourceSettingsController = new DatasourceSettingsController();

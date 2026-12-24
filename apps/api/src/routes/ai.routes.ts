/**
 * AI Routes
 *
 * Exposes endpoints for buyer target category suggestions and fit explanation under /api/v1/ai.
 */

import { Router } from 'express';
import { Permissions } from '@leadmate/shared';
import { requireAuth } from '../middleware/auth.js';
import { requirePermission } from '../middleware/rbac.js';
import { aiBuyerDiscoveryController } from '../controllers/ai-buyer-discovery.controller.js';

export const aiRouter = Router();

// AI calls cost money: read-only roles (VIEWER) cannot trigger them.

// POST /api/v1/ai/buyer-targets OR /api/v1/ai/buyer-discovery/suggest-targets
aiRouter.post(
  '/buyer-targets',
  requireAuth,
  requirePermission(Permissions.LEADS_WRITE),
  aiBuyerDiscoveryController.suggestBuyerTargets
);

aiRouter.post(
  '/buyer-discovery/suggest-targets',
  requireAuth,
  requirePermission(Permissions.LEADS_WRITE),
  aiBuyerDiscoveryController.suggestBuyerTargets
);

// POST /api/v1/ai/buyer-fit OR /api/v1/ai/buyer-discovery/explain-fit
aiRouter.post(
  '/buyer-fit',
  requireAuth,
  requirePermission(Permissions.LEADS_WRITE),
  aiBuyerDiscoveryController.explainBuyerFit
);

aiRouter.post(
  '/buyer-discovery/explain-fit',
  requireAuth,
  requirePermission(Permissions.LEADS_WRITE),
  aiBuyerDiscoveryController.explainBuyerFit
);

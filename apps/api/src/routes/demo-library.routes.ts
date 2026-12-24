import { Router } from 'express';
import { Permissions } from '@leadmate/shared';
import { requireAuth } from '../middleware/auth.js';
import { requirePermission } from '../middleware/rbac.js';
import { demoLibraryController } from '../controllers/demo-library.controller.js';

export const demoLibraryRouter = Router();

// GET /api/v1/demo-library -> list demos (filters: productId, industry, language, status, q)
demoLibraryRouter.get('/', requireAuth, requirePermission(Permissions.DEMOS_GENERATE), demoLibraryController.list);

// GET /api/v1/demo-library/match/:leadId -> demos that fit one lead
demoLibraryRouter.get(
  '/match/:leadId',
  requireAuth,
  requirePermission(Permissions.DEMOS_GENERATE),
  demoLibraryController.matchForLead
);

// POST /api/v1/demo-library -> add a demo
demoLibraryRouter.post('/', requireAuth, requirePermission(Permissions.DEMOS_MANAGE), demoLibraryController.create);

// PATCH /api/v1/demo-library/:id -> edit, archive (status ARCHIVED) or restore
demoLibraryRouter.patch('/:id', requireAuth, requirePermission(Permissions.DEMOS_MANAGE), demoLibraryController.update);

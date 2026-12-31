/** Saved Excel/CSV lists. Rows are added through POST /leads/import (savedList). */
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { Permissions, createContactListSchema, listContactListEntriesQuerySchema, renameContactListSchema } from '@leadmate/shared';
import { requireAuth } from '../middleware/auth.js';
import { requirePermission } from '../middleware/rbac.js';
import { campaignExportRateLimiter } from '../middleware/rate-limiter.js';
import { contactListService } from '../services/contact-list.service.js';

export const contactListRouter = Router();

const uuid = z.string().uuid();
const ctx = (req: Request) => ({ organizationId: req.user!.organizationId, userId: req.user!.id });
type Handler = (req: Request, res: Response) => Promise<void>;
const wrap = (handler: Handler) => (req: Request, res: Response, next: NextFunction) => void handler(req, res).catch(next);

contactListRouter.use(requireAuth, requirePermission(Permissions.CAMPAIGNS_MANAGE));

contactListRouter.get('/', wrap(async (req, res) => void res.json({ data: await contactListService.list(ctx(req)) })));
contactListRouter.post(
  '/',
  wrap(async (req, res) => void res.status(201).json({ data: await contactListService.create(createContactListSchema.parse(req.body), ctx(req)) }))
);
contactListRouter.get(
  '/:id',
  wrap(async (req, res) => void res.json({ data: await contactListService.get(uuid.parse(req.params.id), listContactListEntriesQuerySchema.parse(req.query), ctx(req)) }))
);
contactListRouter.get('/:id/sendable', wrap(async (req, res) => void res.json({ data: await contactListService.sendable(uuid.parse(req.params.id), ctx(req)) })));
contactListRouter.patch(
  '/:id',
  wrap(async (req, res) => {
    const id = uuid.parse(req.params.id);
    const { name } = renameContactListSchema.parse(req.body);
    await contactListService.rename(id, name, ctx(req));
    res.json({ data: { id, name } });
  })
);
contactListRouter.delete(
  '/:id',
  wrap(async (req, res) => {
    const id = uuid.parse(req.params.id);
    await contactListService.remove(id, ctx(req));
    res.json({ data: { id } });
  })
);
// Contact data leaves the app, so it needs the export permission too.
contactListRouter.get(
  '/:id/export.csv',
  requirePermission(Permissions.LEADS_EXPORT),
  campaignExportRateLimiter,
  wrap(async (req, res) => {
    const id = uuid.parse(req.params.id);
    const csv = await contactListService.exportCsv(id, ctx(req));
    res
      .set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="list-${id}.csv"`, 'Cache-Control': 'no-store' })
      .send(csv);
  })
);

/** Sending addresses: anyone who builds campaigns can see them, only an admin changes them. */
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { Permissions, createEmailSenderSchema, updateEmailSenderSchema } from '@leadmate/shared';
import { requireAuth } from '../middleware/auth.js';
import { requirePermission } from '../middleware/rbac.js';
import { emailSenderTestRateLimiter } from '../middleware/rate-limiter.js';
import { emailSenderService } from '../services/email-sender.service.js';

export const emailSenderRouter = Router();

const uuid = z.string().uuid();
const ctx = (req: Request) => ({ organizationId: req.user!.organizationId, userId: req.user!.id });
type Handler = (req: Request, res: Response) => Promise<void>;
const wrap = (handler: Handler) => (req: Request, res: Response, next: NextFunction) => void handler(req, res).catch(next);

const admin = [requireAuth, requirePermission(Permissions.USERS_MANAGE)];

emailSenderRouter.get(
  '/',
  requireAuth,
  requirePermission(Permissions.CAMPAIGNS_MANAGE),
  wrap(async (req, res) => void res.json({ data: await emailSenderService.list(ctx(req)) }))
);
emailSenderRouter.post(
  '/',
  ...admin,
  wrap(async (req, res) => void res.status(201).json({ data: await emailSenderService.create(createEmailSenderSchema.parse(req.body), ctx(req)) }))
);
emailSenderRouter.patch(
  '/:id',
  ...admin,
  wrap(async (req, res) => void res.json({ data: await emailSenderService.update(uuid.parse(req.params.id), updateEmailSenderSchema.parse(req.body), ctx(req)) }))
);
emailSenderRouter.post(
  '/:id/test',
  ...admin,
  emailSenderTestRateLimiter,
  wrap(async (req, res) => void res.status(202).json({ data: await emailSenderService.requestTest(uuid.parse(req.params.id), ctx(req)) }))
);

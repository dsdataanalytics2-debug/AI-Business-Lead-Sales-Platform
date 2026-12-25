/**
 * M10 step E: reply inbox. Reading, drafting and closing need campaigns:manage;
 * approving an answer (it will be sent) also needs outreach:send.
 */
import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import {
  approveCampaignAnswerSchema,
  emailCampaignActionSchema,
  listCampaignRepliesQuerySchema,
  Permissions,
  saveCampaignAnswerSchema
} from '@leadmate/shared';
import { requireAuth } from '../middleware/auth.js';
import { requirePermission } from '../middleware/rbac.js';
import { campaignReplyDraftRateLimiter } from '../middleware/rate-limiter.js';
import { campaignReplyService, type CampaignReplyContext } from '../services/campaign-reply.service.js';

export const campaignReplyRouter = Router();

const uuid = z.string().uuid();
const manage = [requireAuth, requirePermission(Permissions.CAMPAIGNS_MANAGE)];
const approve = [...manage, requirePermission(Permissions.OUTREACH_SEND)];

const handle =
  (fn: (req: Request, ctx: CampaignReplyContext, id: string) => Promise<unknown>, hasId = true) =>
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const ctx = { organizationId: req.user!.organizationId, userId: req.user!.id };
      res.status(200).json({ data: await fn(req, ctx, hasId ? uuid.parse(req.params.id) : '') });
    } catch (err) {
      next(err);
    }
  };

campaignReplyRouter.get('/', ...manage, handle((req, ctx) => campaignReplyService.list(listCampaignRepliesQuerySchema.parse(req.query), ctx), false));
campaignReplyRouter.get('/:id', ...manage, handle((_req, ctx, id) => campaignReplyService.get(id, ctx)));
campaignReplyRouter.post('/:id/draft', ...manage, campaignReplyDraftRateLimiter, handle((_req, ctx, id) => campaignReplyService.generateDraft(id, ctx)));
campaignReplyRouter.put('/:id/answer', ...manage, handle((req, ctx, id) => campaignReplyService.saveAnswer(id, saveCampaignAnswerSchema.parse(req.body), ctx)));
campaignReplyRouter.post('/:id/answer/approve', ...approve, handle((req, ctx, id) => campaignReplyService.approve(id, approveCampaignAnswerSchema.parse(req.body), ctx)));
campaignReplyRouter.post('/:id/answer/withdraw', ...manage, handle((_req, ctx, id) => campaignReplyService.withdraw(id, ctx)));
campaignReplyRouter.post(
  '/:id/close',
  ...manage,
  handle((req, ctx, id) => {
    emailCampaignActionSchema.parse(req.body);
    return campaignReplyService.setClosed(id, true, ctx);
  })
);
campaignReplyRouter.post('/:id/reopen', ...manage, handle((_req, ctx, id) => campaignReplyService.setClosed(id, false, ctx)));

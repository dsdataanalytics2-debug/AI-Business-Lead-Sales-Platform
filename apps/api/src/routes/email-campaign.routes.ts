/**
 * M10 Email campaign routes (step B: build, check, approve). Nothing here sends email.
 */
import { Router } from 'express';
import { Permissions } from '@leadmate/shared';
import { requireAuth } from '../middleware/auth.js';
import { requirePermission } from '../middleware/rbac.js';
import { emailCampaignController as c } from '../controllers/email-campaign.controller.js';

export const emailCampaignRouter = Router();

const manage = [requireAuth, requirePermission(Permissions.CAMPAIGNS_MANAGE)];

emailCampaignRouter.get('/', ...manage, c.list);
emailCampaignRouter.post('/', ...manage, c.create);
emailCampaignRouter.get('/:id', ...manage, c.get);
emailCampaignRouter.patch('/:id', ...manage, c.update);
emailCampaignRouter.get('/:id/recipients', ...manage, c.listRecipients);
emailCampaignRouter.post('/:id/recipients', ...manage, c.addRecipients);
emailCampaignRouter.delete('/:id/recipients/:recipientId', ...manage, c.removeRecipient);
emailCampaignRouter.get('/:id/recipients/:recipientId/preview', ...manage, c.preview);
// Runs every recipient check and returns the hash the approver must send back.
emailCampaignRouter.post('/:id/review', ...manage, c.review);

// Approval is a sales manager or admin decision (rule 2.1.7).
emailCampaignRouter.post(
  '/:id/approve',
  requireAuth,
  requirePermission(Permissions.CAMPAIGNS_MANAGE),
  requirePermission(Permissions.OUTREACH_MANAGE),
  c.approve
);

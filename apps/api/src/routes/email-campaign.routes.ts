/**
 * M10 Email campaign routes: build, check, approve (step B) and start / pause /
 * resume / cancel (step C). Nothing here sends email: the worker does.
 */
import express, { Router } from 'express';
import { EMAIL_CAMPAIGN_FILE_MAX_BYTES, Permissions } from '@leadmate/shared';
import { requireAuth } from '../middleware/auth.js';
import { requirePermission } from '../middleware/rbac.js';
import { campaignEmailDraftRateLimiter, campaignExportRateLimiter, campaignFileUploadRateLimiter } from '../middleware/rate-limiter.js';
import { emailCampaignController as c } from '../controllers/email-campaign.controller.js';

export const emailCampaignRouter = Router();

const manage = [requireAuth, requirePermission(Permissions.CAMPAIGNS_MANAGE)];

emailCampaignRouter.get('/', ...manage, c.list);
emailCampaignRouter.post('/', ...manage, c.create);
emailCampaignRouter.get('/sender-status', ...manage, c.senderStatus);
// Text only: nothing is saved or sent.
emailCampaignRouter.post('/ai-draft', ...manage, campaignEmailDraftRateLimiter, c.aiDraft);
// Opens, clicks, PDF views and replies of all campaigns, compared with the period before.
emailCampaignRouter.get('/results', ...manage, c.results);
emailCampaignRouter.post('/files', ...manage, campaignFileUploadRateLimiter, express.raw({ type: 'application/pdf', limit: EMAIL_CAMPAIGN_FILE_MAX_BYTES }), c.uploadFile);
emailCampaignRouter.get('/files/:fileId', ...manage, c.file);
emailCampaignRouter.get('/:id', ...manage, c.get);
emailCampaignRouter.patch('/:id', ...manage, c.update);
emailCampaignRouter.get('/:id/recipients', ...manage, c.listRecipients);
emailCampaignRouter.post('/:id/recipients', ...manage, c.addRecipients);
emailCampaignRouter.delete('/:id/recipients/:recipientId', ...manage, c.removeRecipient);
emailCampaignRouter.get('/:id/recipients/:recipientId/preview', ...manage, c.preview);
// Report (step F). The CSV holds contact data, so it needs the export permission too.
emailCampaignRouter.get('/:id/report', ...manage, c.report);
emailCampaignRouter.get('/:id/report.csv', ...manage, requirePermission(Permissions.LEADS_EXPORT), campaignExportRateLimiter, c.exportReport);
emailCampaignRouter.get('/:id/recipients/:recipientId/timeline', ...manage, c.timeline);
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

// Sending decisions are a sales manager or admin decision too. Pausing is open to anyone
// who can edit campaigns, so sending can always be stopped quickly.
const decide = [requireAuth, requirePermission(Permissions.CAMPAIGNS_MANAGE), requirePermission(Permissions.OUTREACH_MANAGE)];
emailCampaignRouter.post('/:id/start', ...decide, c.start);
emailCampaignRouter.post('/:id/resume', ...decide, c.resume);
emailCampaignRouter.post('/:id/cancel', ...decide, c.cancel);
emailCampaignRouter.post('/:id/pause', ...manage, c.pause);

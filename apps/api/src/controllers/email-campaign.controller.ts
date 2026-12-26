import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import {
  campaignEmailDraftSchema,
  createEmailCampaignSchema,
  emailResultsQuerySchema,
  updateEmailCampaignSchema,
  addEmailCampaignRecipientsSchema,
  approveEmailCampaignSchema,
  listEmailCampaignRecipientsQuerySchema,
  emailCampaignActionSchema,
  pauseEmailCampaignSchema
} from '@leadmate/shared';
import { campaignEmailDraftService } from '../services/campaign-email-draft.service.js';
import { getCampaignSenderStatus } from '../services/campaign-sender-status.service.js';
import { sendPdf } from '../routes/campaign-tracking.routes.js';
import { emailCampaignFileService } from '../services/email-campaign-file.service.js';
import { isTrackingReady } from '../services/campaign-tracking-config.js';
import { emailCampaignReportService } from '../services/email-campaign-report.service.js';
import { emailCampaignService, type EmailCampaignContext } from '../services/email-campaign.service.js';

const uuid = z.string().uuid();

function ctx(req: Request): EmailCampaignContext {
  return { organizationId: req.user!.organizationId, userId: req.user!.id };
}

type Handler = (req: Request, res: Response) => Promise<void>;
const wrap =
  (handler: Handler) =>
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await handler(req, res);
    } catch (err) {
      next(err);
    }
  };

export const emailCampaignController = {
  list: wrap(async (req, res) => {
    res.status(200).json({ data: await emailCampaignService.list(ctx(req)) });
  }),

  create: wrap(async (req, res) => {
    const input = createEmailCampaignSchema.parse(req.body);
    res.status(201).json({ data: await emailCampaignService.create(input, ctx(req)) });
  }),

  senderStatus: wrap(async (_req, res) => {
    res.status(200).json({ data: { status: await getCampaignSenderStatus(), trackingReady: isTrackingReady() } });
  }),

  aiDraft: wrap(async (req, res) => {
    const input = campaignEmailDraftSchema.parse(req.body);
    res.status(200).json({ data: await campaignEmailDraftService.draft(input, ctx(req)) });
  }),

  results: wrap(async (req, res) => {
    const { days } = emailResultsQuerySchema.parse(req.query);
    res.status(200).json({ data: await emailCampaignReportService.results(days, ctx(req)) });
  }),

  uploadFile: wrap(async (req, res) => {
    const name = z.string().max(300).catch('').parse(req.query.name);
    res.status(201).json({ data: await emailCampaignFileService.upload(req.body, name, ctx(req)) });
  }),

  file: wrap(async (req, res) => {
    sendPdf(res, await emailCampaignFileService.content(uuid.parse(req.params.fileId), ctx(req)));
  }),

  get: wrap(async (req, res) => {
    res.status(200).json({ data: await emailCampaignService.get(uuid.parse(req.params.id), ctx(req)) });
  }),

  update: wrap(async (req, res) => {
    const input = updateEmailCampaignSchema.parse(req.body);
    res.status(200).json({ data: await emailCampaignService.update(uuid.parse(req.params.id), input, ctx(req)) });
  }),

  listRecipients: wrap(async (req, res) => {
    const query = listEmailCampaignRecipientsQuerySchema.parse(req.query);
    const result = await emailCampaignService.listRecipients(uuid.parse(req.params.id), query, ctx(req));
    res.status(200).json({
      data: result.recipients,
      meta: { total: result.total, page: result.page, totalPages: result.totalPages }
    });
  }),

  addRecipients: wrap(async (req, res) => {
    const input = addEmailCampaignRecipientsSchema.parse(req.body);
    res.status(200).json({ data: await emailCampaignService.addRecipients(uuid.parse(req.params.id), input.leadIds, ctx(req)) });
  }),

  removeRecipient: wrap(async (req, res) => {
    const id = uuid.parse(req.params.id);
    const recipientId = uuid.parse(req.params.recipientId);
    res.status(200).json({ data: await emailCampaignService.removeRecipient(id, recipientId, ctx(req)) });
  }),

  preview: wrap(async (req, res) => {
    const id = uuid.parse(req.params.id);
    const recipientId = uuid.parse(req.params.recipientId);
    res.status(200).json({ data: await emailCampaignService.preview(id, recipientId, ctx(req)) });
  }),

  report: wrap(async (req, res) => {
    res.status(200).json({ data: await emailCampaignReportService.report(uuid.parse(req.params.id), ctx(req)) });
  }),

  timeline: wrap(async (req, res) => {
    const id = uuid.parse(req.params.id);
    const recipientId = uuid.parse(req.params.recipientId);
    res.status(200).json({ data: await emailCampaignReportService.timeline(id, recipientId, ctx(req)) });
  }),

  exportReport: wrap(async (req, res) => {
    const id = uuid.parse(req.params.id);
    const chunks = emailCampaignReportService.exportCsv(id, ctx(req));
    const first = await chunks.next(); // a missing campaign still answers 404 as JSON
    res.status(200).set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="campaign-${id}.csv"`,
      'Cache-Control': 'no-store'
    });
    if (!first.done) res.write(first.value);
    try {
      for await (const chunk of chunks) {
        if (res.destroyed) return;
        res.write(chunk);
      }
      res.end();
    } catch (err) {
      // Headers are out: break the download instead of ending a half file as if it were complete.
      res.destroy(err as Error);
    }
  }),

  review: wrap(async (req, res) => {
    res.status(200).json({ data: await emailCampaignService.review(uuid.parse(req.params.id), ctx(req)) });
  }),

  approve: wrap(async (req, res) => {
    const input = approveEmailCampaignSchema.parse(req.body);
    res.status(200).json({ data: await emailCampaignService.approve(uuid.parse(req.params.id), input, ctx(req)) });
  }),

  start: wrap(async (req, res) => {
    emailCampaignActionSchema.parse(req.body);
    res.status(200).json({ data: await emailCampaignService.start(uuid.parse(req.params.id), ctx(req)) });
  }),

  pause: wrap(async (req, res) => {
    const input = pauseEmailCampaignSchema.parse(req.body ?? {});
    res.status(200).json({ data: await emailCampaignService.pause(uuid.parse(req.params.id), input, ctx(req)) });
  }),

  resume: wrap(async (req, res) => {
    emailCampaignActionSchema.parse(req.body);
    res.status(200).json({ data: await emailCampaignService.resume(uuid.parse(req.params.id), ctx(req)) });
  }),

  cancel: wrap(async (req, res) => {
    emailCampaignActionSchema.parse(req.body);
    res.status(200).json({ data: await emailCampaignService.cancel(uuid.parse(req.params.id), ctx(req)) });
  })
};

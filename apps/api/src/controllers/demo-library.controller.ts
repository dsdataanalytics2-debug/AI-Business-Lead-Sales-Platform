import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import {
  createDemoLibraryItemSchema,
  updateDemoLibraryItemSchema,
  listDemoLibraryQuerySchema
} from '@leadmate/shared';
import { demoLibraryService, type DemoLibraryContext } from '../services/demo-library.service.js';

const idSchema = z.string().uuid();

function ctx(req: Request): DemoLibraryContext {
  return { organizationId: req.user!.organizationId, userId: req.user!.id, role: req.user!.role };
}

export const demoLibraryController = {
  async list(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = listDemoLibraryQuerySchema.parse(req.query);
      res.status(200).json({ data: await demoLibraryService.list(query, ctx(req)) });
    } catch (err) {
      next(err);
    }
  },

  async create(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const input = createDemoLibraryItemSchema.parse(req.body);
      res.status(201).json({ data: await demoLibraryService.create(input, ctx(req)) });
    } catch (err) {
      next(err);
    }
  },

  async update(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const id = idSchema.parse(req.params.id);
      const input = updateDemoLibraryItemSchema.parse(req.body);
      res.status(200).json({ data: await demoLibraryService.update(id, input, ctx(req)) });
    } catch (err) {
      next(err);
    }
  },

  async matchForLead(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const leadId = idSchema.parse(req.params.leadId);
      res.status(200).json({ data: await demoLibraryService.matchForLead(leadId, ctx(req)) });
    } catch (err) {
      next(err);
    }
  }
};

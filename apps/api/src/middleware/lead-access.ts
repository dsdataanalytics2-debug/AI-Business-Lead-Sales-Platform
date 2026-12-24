import { Request, Response, NextFunction } from 'express';
import { Role } from '@leadmate/shared';
import { prisma } from '@leadmate/db';
import { ForbiddenError, UnauthorizedError } from '../lib/errors.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Sales executives may only reach leads assigned to them.
 *
 * Runs after requireAuth on every `/leads/:id/...` route. Managers, admins and
 * viewers keep tenant-wide access; their permissions are checked separately.
 * A tenant lead assigned to someone else answers 403, matching the M6 Sales
 * Executive authorization decision. Malformed ids and leads outside the
 * tenant pass through so the route keeps its own 422 / 404 responses.
 */
export async function requireAssignedLeadAccess(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    if (!req.user) {
      return next(new UnauthorizedError('Authentication required'));
    }

    if (req.user.role !== Role.SALES_EXECUTIVE) {
      return next();
    }

    const leadId = req.params.id;
    if (!leadId || !UUID_PATTERN.test(leadId)) {
      return next();
    }

    const lead = await prisma.lead.findFirst({
      where: { id: leadId, organizationId: req.user.organizationId },
      select: { assignedUserId: true }
    });

    if (!lead) {
      return next();
    }

    if (lead.assignedUserId !== req.user.id) {
      return next(new ForbiddenError('Sales executives can only access leads assigned to them'));
    }

    next();
  } catch (err) {
    next(err);
  }
}

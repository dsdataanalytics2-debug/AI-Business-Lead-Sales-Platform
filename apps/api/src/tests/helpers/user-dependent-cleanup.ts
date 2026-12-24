/**
 * Test-only cleanup for rows that block deleting users.
 *
 * These tables reference `users` (or each other) with ON DELETE RESTRICT, so a
 * leftover row from any suite made `prisma.user.deleteMany()` fail in every later
 * suite. Deleting them first, in dependency order, keeps suites independent.
 *
 * Pass an organizationId to clean one tenant; omit it to clean the whole test DB.
 * Refuses to run unless the connected database name ends with `_test`.
 */
import type { PrismaClient } from '@leadmate/db';
import { ensureTestDatabase } from '@leadmate/db/test-guard';

export async function deleteUserDependentRows(prisma: PrismaClient, organizationId?: string): Promise<void> {
  await ensureTestDatabase(prisma);
  const where = organizationId ? { organizationId } : {};

  // outreach_deliveries -> sales_assistant_drafts, so deliveries go first.
  await prisma.outreachDelivery.deleteMany({ where });
  await prisma.salesAssistantDraft.deleteMany({ where });
  await prisma.outreachDraft.deleteMany({ where });
  await prisma.conversionEvent.deleteMany({ where });
  await prisma.crmActivity.deleteMany({ where });
  await prisma.crmNote.deleteMany({ where });
  await prisma.followUpTask.deleteMany({ where });
  await prisma.demoWebsite.deleteMany({ where });
  await prisma.lead.deleteMany({ where });
}

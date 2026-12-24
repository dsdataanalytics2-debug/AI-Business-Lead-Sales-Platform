// One-off, idempotent: copy existing sales-mission opt-outs (suppression_records)
// into the canonical suppression_lists table that the outreach send gates read.
// Usage: npm run db:backfill-suppression [-- --org <organizationId>]
// Uses DATABASE_URL from .env. Safe to re-run; it only adds missing rows.
const orgFlag = process.argv.indexOf('--org');
const organizationId = orgFlag > -1 ? process.argv[orgFlag + 1] : undefined;

const { suppressionService } = await import('../apps/api/src/services/suppression.service.js');
const { default: prisma } = await import('@leadmate/db');

try {
  const result = await suppressionService.backfillSuppressionList({ organizationId });
  console.log(`[backfill-suppression] scanned ${result.recordsScanned} records, created ${result.entriesCreated} suppression list entries`);
} catch (err) {
  console.error('[backfill-suppression] failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}

-- Lead provenance and lawful-basis fields for manual add / CSV import.
-- Additive only: existing rows get lawful_basis = 'UNKNOWN' and NULLs.
--
-- Rollback (manual):
--   DROP INDEX IF EXISTS "leads_organization_id_primary_email_idx";
--   ALTER TABLE "leads" DROP COLUMN "consent_recorded_at", DROP COLUMN "consent_note",
--     DROP COLUMN "lawful_basis", DROP COLUMN "source_note";
--   DROP TYPE "LawfulBasis";

-- CreateEnum
CREATE TYPE "LawfulBasis" AS ENUM ('UNKNOWN', 'CONSENT', 'LEGITIMATE_INTEREST', 'EXISTING_CUSTOMER');

-- AlterTable
ALTER TABLE "leads" ADD COLUMN     "consent_note" TEXT,
ADD COLUMN     "consent_recorded_at" TIMESTAMP(3),
ADD COLUMN     "lawful_basis" "LawfulBasis" NOT NULL DEFAULT 'UNKNOWN',
ADD COLUMN     "source_note" TEXT;

-- CreateIndex
CREATE INDEX "leads_organization_id_primary_email_idx" ON "leads"("organization_id", "primary_email");

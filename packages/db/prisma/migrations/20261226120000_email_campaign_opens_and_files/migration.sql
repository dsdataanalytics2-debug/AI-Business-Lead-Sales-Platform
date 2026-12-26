-- AlterTable
ALTER TABLE "email_campaigns" ADD COLUMN     "file_id" TEXT,
ADD COLUMN     "track_opens" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "email_campaign_recipients" ADD COLUMN     "file_view_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "first_file_viewed_at" TIMESTAMP(3),
ADD COLUMN     "first_opened_at" TIMESTAMP(3),
ADD COLUMN     "open_count" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "email_campaign_messages" ADD COLUMN     "file_linked" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "file_view_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "first_file_viewed_at" TIMESTAMP(3),
ADD COLUMN     "first_opened_at" TIMESTAMP(3),
ADD COLUMN     "open_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "opens_tracked" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "email_campaign_files" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "content" BYTEA NOT NULL,
    "uploaded_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_campaign_files_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "email_campaign_files_organization_id_sha256_idx" ON "email_campaign_files"("organization_id", "sha256");

-- AddForeignKey
ALTER TABLE "email_campaigns" ADD CONSTRAINT "email_campaigns_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "email_campaign_files"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_campaign_files" ADD CONSTRAINT "email_campaign_files_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_campaign_files" ADD CONSTRAINT "email_campaign_files_uploaded_by_user_id_fkey" FOREIGN KEY ("uploaded_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


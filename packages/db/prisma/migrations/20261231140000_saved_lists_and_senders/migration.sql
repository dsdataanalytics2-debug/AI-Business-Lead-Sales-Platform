-- AlterTable
ALTER TABLE "email_campaigns" ADD COLUMN     "sender_id" TEXT;

-- CreateTable
CREATE TABLE "email_senders" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "display_name" TEXT,
    "daily_limit" INTEGER NOT NULL DEFAULT 200,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "verified_at" TIMESTAMP(3),
    "test_status" TEXT,
    "test_to_email" TEXT,
    "test_requested_at" TIMESTAMP(3),
    "test_error" TEXT,
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "email_senders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contact_lists" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "file_name" TEXT,
    "columns" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "lawful_basis" TEXT NOT NULL,
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "contact_lists_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contact_list_entries" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "list_id" TEXT NOT NULL,
    "row_number" INTEGER NOT NULL,
    "cells" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "email" TEXT,
    "lead_id" TEXT,
    "skip_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contact_list_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "email_senders_email_key" ON "email_senders"("email");

-- CreateIndex
CREATE INDEX "email_senders_organization_id_idx" ON "email_senders"("organization_id");

-- CreateIndex
CREATE INDEX "email_senders_test_status_idx" ON "email_senders"("test_status");

-- CreateIndex
CREATE INDEX "contact_lists_organization_id_created_at_idx" ON "contact_lists"("organization_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "contact_lists_id_organization_id_key" ON "contact_lists"("id", "organization_id");

-- CreateIndex
CREATE INDEX "contact_list_entries_lead_id_idx" ON "contact_list_entries"("lead_id");

-- CreateIndex
CREATE UNIQUE INDEX "contact_list_entries_list_id_row_number_key" ON "contact_list_entries"("list_id", "row_number");

-- CreateIndex
CREATE INDEX "email_campaigns_sender_id_idx" ON "email_campaigns"("sender_id");

-- AddForeignKey
ALTER TABLE "email_campaigns" ADD CONSTRAINT "email_campaigns_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "email_senders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_senders" ADD CONSTRAINT "email_senders_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_senders" ADD CONSTRAINT "email_senders_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contact_lists" ADD CONSTRAINT "contact_lists_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contact_lists" ADD CONSTRAINT "contact_lists_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contact_list_entries" ADD CONSTRAINT "contact_list_entries_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contact_list_entries" ADD CONSTRAINT "contact_list_entries_list_id_organization_id_fkey" FOREIGN KEY ("list_id", "organization_id") REFERENCES "contact_lists"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contact_list_entries" ADD CONSTRAINT "contact_list_entries_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE SET NULL ON UPDATE CASCADE;


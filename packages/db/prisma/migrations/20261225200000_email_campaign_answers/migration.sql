-- AlterTable
ALTER TABLE "email_campaign_replies" ADD COLUMN     "classification" TEXT,
ADD COLUMN     "closed_at" TIMESTAMP(3),
ADD COLUMN     "reference_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'OPEN';

-- CreateTable
CREATE TABLE "email_campaign_answers" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "reply_id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "source" TEXT NOT NULL,
    "model" TEXT,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "warnings" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "to_email" TEXT NOT NULL,
    "created_by_user_id" TEXT,
    "approved_by_user_id" TEXT,
    "approved_at" TIMESTAMP(3),
    "provider_name" TEXT,
    "provider_message_id" TEXT,
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "retry_at" TIMESTAMP(3),
    "error_code" TEXT,
    "safe_error" TEXT,
    "sending_at" TIMESTAMP(3),
    "sent_at" TIMESTAMP(3),
    "delivered_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "email_campaign_answers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "email_campaign_answers_status_retry_at_idx" ON "email_campaign_answers"("status", "retry_at");

-- CreateIndex
CREATE INDEX "email_campaign_answers_organization_id_status_idx" ON "email_campaign_answers"("organization_id", "status");

-- CreateIndex
CREATE INDEX "email_campaign_answers_provider_message_id_idx" ON "email_campaign_answers"("provider_message_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_campaign_answers_reply_id_key" ON "email_campaign_answers"("reply_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_campaign_answers_reply_id_organization_id_key" ON "email_campaign_answers"("reply_id", "organization_id");

-- CreateIndex
CREATE INDEX "email_campaign_replies_organization_id_status_received_at_idx" ON "email_campaign_replies"("organization_id", "status", "received_at");

-- CreateIndex
CREATE UNIQUE INDEX "email_campaign_replies_id_organization_id_key" ON "email_campaign_replies"("id", "organization_id");

-- AddForeignKey
ALTER TABLE "email_campaign_answers" ADD CONSTRAINT "email_campaign_answers_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_campaign_answers" ADD CONSTRAINT "email_campaign_answers_reply_id_organization_id_fkey" FOREIGN KEY ("reply_id", "organization_id") REFERENCES "email_campaign_replies"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_campaign_answers" ADD CONSTRAINT "email_campaign_answers_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_campaign_answers" ADD CONSTRAINT "email_campaign_answers_approved_by_user_id_fkey" FOREIGN KEY ("approved_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


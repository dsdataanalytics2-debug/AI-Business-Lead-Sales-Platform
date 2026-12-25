-- AlterTable
ALTER TABLE "email_campaigns" ADD COLUMN     "pause_reason" TEXT,
ADD COLUMN     "send_days" INTEGER[] DEFAULT ARRAY[1, 2, 3, 4, 5]::INTEGER[],
ADD COLUMN     "send_window_end" TEXT NOT NULL DEFAULT '17:00',
ADD COLUMN     "send_window_start" TEXT NOT NULL DEFAULT '09:00',
ADD COLUMN     "timezone" TEXT NOT NULL DEFAULT 'Europe/Berlin';

-- AlterTable
ALTER TABLE "email_campaign_recipients" ADD COLUMN     "current_step" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "finished_at" TIMESTAMP(3),
ADD COLUMN     "last_sent_at" TIMESTAMP(3),
ADD COLUMN     "next_send_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "email_campaign_messages" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "campaign_id" TEXT NOT NULL,
    "recipient_id" TEXT NOT NULL,
    "step_number" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "to_email" TEXT NOT NULL,
    "from_email" TEXT NOT NULL,
    "subject" TEXT,
    "body" TEXT,
    "provider_name" TEXT,
    "provider_message_id" TEXT,
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "retry_at" TIMESTAMP(3),
    "error_code" TEXT,
    "safe_error" TEXT,
    "queued_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sending_at" TIMESTAMP(3),
    "sent_at" TIMESTAMP(3),
    "delivered_at" TIMESTAMP(3),
    "bounced_at" TIMESTAMP(3),
    "complained_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "email_campaign_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "email_campaign_messages_campaign_id_status_idx" ON "email_campaign_messages"("campaign_id", "status");

-- CreateIndex
CREATE INDEX "email_campaign_messages_campaign_id_queued_at_idx" ON "email_campaign_messages"("campaign_id", "queued_at");

-- CreateIndex
CREATE INDEX "email_campaign_messages_from_email_queued_at_idx" ON "email_campaign_messages"("from_email", "queued_at");

-- CreateIndex
CREATE INDEX "email_campaign_messages_status_retry_at_idx" ON "email_campaign_messages"("status", "retry_at");

-- CreateIndex
CREATE INDEX "email_campaign_messages_provider_message_id_idx" ON "email_campaign_messages"("provider_message_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_campaign_messages_recipient_id_step_number_key" ON "email_campaign_messages"("recipient_id", "step_number");

-- CreateIndex
CREATE INDEX "email_campaign_recipients_campaign_id_status_next_send_at_idx" ON "email_campaign_recipients"("campaign_id", "status", "next_send_at");

-- CreateIndex
CREATE UNIQUE INDEX "email_campaign_recipients_id_organization_id_key" ON "email_campaign_recipients"("id", "organization_id");

-- AddForeignKey
ALTER TABLE "email_campaign_messages" ADD CONSTRAINT "email_campaign_messages_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_campaign_messages" ADD CONSTRAINT "email_campaign_messages_campaign_id_organization_id_fkey" FOREIGN KEY ("campaign_id", "organization_id") REFERENCES "email_campaigns"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_campaign_messages" ADD CONSTRAINT "email_campaign_messages_recipient_id_organization_id_fkey" FOREIGN KEY ("recipient_id", "organization_id") REFERENCES "email_campaign_recipients"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;


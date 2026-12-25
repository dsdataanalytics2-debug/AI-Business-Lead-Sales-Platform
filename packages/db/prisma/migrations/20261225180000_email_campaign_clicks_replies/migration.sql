-- AlterTable
ALTER TABLE "email_campaigns" ADD COLUMN     "track_clicks" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "email_campaign_recipients" ADD COLUMN     "click_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "first_clicked_at" TIMESTAMP(3),
ADD COLUMN     "replied_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "email_campaign_messages" ADD COLUMN     "click_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "first_clicked_at" TIMESTAMP(3),
ADD COLUMN     "replied_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "email_campaign_links" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "campaign_id" TEXT NOT NULL,
    "message_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "url" TEXT NOT NULL,
    "click_count" INTEGER NOT NULL DEFAULT 0,
    "first_clicked_at" TIMESTAMP(3),
    "last_clicked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_campaign_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_campaign_replies" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "campaign_id" TEXT NOT NULL,
    "recipient_id" TEXT NOT NULL,
    "message_id" TEXT,
    "mail_message_id" TEXT NOT NULL,
    "from_email" TEXT NOT NULL,
    "subject" TEXT,
    "body_text" TEXT,
    "is_auto_reply" BOOLEAN NOT NULL DEFAULT false,
    "matched_by" TEXT NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_campaign_replies_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "email_campaign_links_campaign_id_idx" ON "email_campaign_links"("campaign_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_campaign_links_message_id_position_key" ON "email_campaign_links"("message_id", "position");

-- CreateIndex
CREATE INDEX "email_campaign_replies_campaign_id_received_at_idx" ON "email_campaign_replies"("campaign_id", "received_at");

-- CreateIndex
CREATE INDEX "email_campaign_replies_recipient_id_idx" ON "email_campaign_replies"("recipient_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_campaign_replies_organization_id_mail_message_id_key" ON "email_campaign_replies"("organization_id", "mail_message_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_campaign_messages_id_organization_id_key" ON "email_campaign_messages"("id", "organization_id");

-- AddForeignKey
ALTER TABLE "email_campaign_links" ADD CONSTRAINT "email_campaign_links_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_campaign_links" ADD CONSTRAINT "email_campaign_links_campaign_id_organization_id_fkey" FOREIGN KEY ("campaign_id", "organization_id") REFERENCES "email_campaigns"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_campaign_links" ADD CONSTRAINT "email_campaign_links_message_id_organization_id_fkey" FOREIGN KEY ("message_id", "organization_id") REFERENCES "email_campaign_messages"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_campaign_replies" ADD CONSTRAINT "email_campaign_replies_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_campaign_replies" ADD CONSTRAINT "email_campaign_replies_campaign_id_organization_id_fkey" FOREIGN KEY ("campaign_id", "organization_id") REFERENCES "email_campaigns"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_campaign_replies" ADD CONSTRAINT "email_campaign_replies_recipient_id_organization_id_fkey" FOREIGN KEY ("recipient_id", "organization_id") REFERENCES "email_campaign_recipients"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_campaign_replies" ADD CONSTRAINT "email_campaign_replies_message_id_organization_id_fkey" FOREIGN KEY ("message_id", "organization_id") REFERENCES "email_campaign_messages"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;


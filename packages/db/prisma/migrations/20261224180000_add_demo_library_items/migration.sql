-- CreateTable
CREATE TABLE "demo_library_items" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "product_id" TEXT,
    "created_by_user_id" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "demo_url" TEXT NOT NULL,
    "media_url" TEXT,
    "industries" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "language" TEXT NOT NULL DEFAULT 'en',
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "demo_library_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "demo_library_items_organization_id_status_sort_order_idx" ON "demo_library_items"("organization_id", "status", "sort_order");

-- CreateIndex
CREATE INDEX "demo_library_items_organization_id_product_id_idx" ON "demo_library_items"("organization_id", "product_id");

-- AddForeignKey
ALTER TABLE "demo_library_items" ADD CONSTRAINT "demo_library_items_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "demo_library_items" ADD CONSTRAINT "demo_library_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "demo_library_items" ADD CONSTRAINT "demo_library_items_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


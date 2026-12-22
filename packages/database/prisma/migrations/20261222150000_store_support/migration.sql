-- Tables of the store-support domain. Additive: no healthcare table changes.
--
-- Rollback (deploy the previous release first):
--   DELETE FROM "pending_actions" WHERE "domain" = 'store';
--   DROP TABLE "store_return_requests", "store_order_items", "store_orders", "store_products";
--   DROP TYPE "StoreOrderStatus";
-- PostgreSQL cannot remove a value from an enum. 'RETURN' stays and is never used.

ALTER TYPE "PendingActionKind" ADD VALUE 'RETURN';

CREATE TYPE "StoreOrderStatus" AS ENUM ('PROCESSING', 'SHIPPED', 'DELIVERED');

CREATE TABLE "store_products" (
    "id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "description_vi" TEXT NOT NULL,
    "description_en" TEXT NOT NULL,
    "price_vnd" INTEGER NOT NULL,
    "wireless" BOOLEAN,
    "noise_cancelling" BOOLEAN,
    "battery_hours" INTEGER,
    "weight_grams" INTEGER NOT NULL,
    "warranty_months" INTEGER NOT NULL,
    "stock" INTEGER,
    CONSTRAINT "store_products_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "store_products_price_positive" CHECK ("price_vnd" > 0),
    CONSTRAINT "store_products_stock_not_negative" CHECK ("stock" >= 0)
);

CREATE TABLE "store_orders" (
    "id" UUID NOT NULL,
    "reference" TEXT NOT NULL,
    "user_id" UUID NOT NULL,
    "template_key" TEXT NOT NULL,
    "status" "StoreOrderStatus" NOT NULL,
    "placed_at" TIMESTAMPTZ(3) NOT NULL,
    "shipped_at" TIMESTAMPTZ(3),
    "estimated_delivery" TEXT,
    "delivered_at" TIMESTAMPTZ(3),
    "carrier" TEXT,
    "last_update_vi" TEXT NOT NULL,
    "last_update_en" TEXT NOT NULL,
    CONSTRAINT "store_orders_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "store_order_items" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "product_id" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unit_price_vnd" INTEGER NOT NULL,
    CONSTRAINT "store_order_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "store_order_items_quantity_positive" CHECK ("quantity" > 0)
);

CREATE TABLE "store_return_requests" (
    "id" UUID NOT NULL,
    "reference" TEXT NOT NULL,
    "order_item_id" UUID NOT NULL,
    "idempotency_key" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "store_return_requests_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "store_orders_reference_key" ON "store_orders"("reference");
CREATE UNIQUE INDEX "store_orders_user_id_template_key_key" ON "store_orders"("user_id", "template_key");
CREATE UNIQUE INDEX "store_order_items_order_id_product_id_key" ON "store_order_items"("order_id", "product_id");
CREATE UNIQUE INDEX "store_return_requests_reference_key" ON "store_return_requests"("reference");
-- One return request per item, whatever the application does.
CREATE UNIQUE INDEX "store_return_requests_order_item_id_key" ON "store_return_requests"("order_item_id");
CREATE UNIQUE INDEX "store_return_requests_idempotency_key_key" ON "store_return_requests"("idempotency_key");

ALTER TABLE "store_orders" ADD CONSTRAINT "store_orders_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "demo_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "store_order_items" ADD CONSTRAINT "store_order_items_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "store_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "store_order_items" ADD CONSTRAINT "store_order_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "store_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "store_return_requests" ADD CONSTRAINT "store_return_requests_order_item_id_fkey" FOREIGN KEY ("order_item_id") REFERENCES "store_order_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

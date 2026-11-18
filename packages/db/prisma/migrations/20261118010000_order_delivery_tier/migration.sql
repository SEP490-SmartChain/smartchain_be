ALTER TABLE "orders"
  ADD COLUMN "delivery_tier" TEXT NOT NULL DEFAULT 'ECONOMY';

ALTER TABLE "orders"
  ADD CONSTRAINT "orders_delivery_tier_check"
  CHECK ("delivery_tier" IN ('ECONOMY', 'EXPRESS'));

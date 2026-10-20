BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
ALTER TABLE orders ADD COLUMN collection_mode TEXT;
ALTER TABLE orders ADD CONSTRAINT orders_direct_collection_check CHECK (
  collection_mode IS NULL OR
  (collection_mode = 'DIRECT' AND shipping_fee_payer = 'SENDER'
   AND customer_shipping_fee = 0 AND discount_amount IS NULL
   AND goods_paid_amount IS NULL AND shipping_charge_amount IS NULL
   AND shipping_paid_amount IS NULL)
);
COMMIT;

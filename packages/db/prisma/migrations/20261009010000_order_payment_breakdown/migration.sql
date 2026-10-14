-- Additive: unknown historical discounts/payments remain NULL, never inferred.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
ALTER TABLE orders
  ADD COLUMN discount_amount NUMERIC(20,0),
  ADD COLUMN goods_paid_amount NUMERIC(20,0),
  ADD COLUMN shipping_charge_amount NUMERIC(20,0),
  ADD COLUMN shipping_paid_amount NUMERIC(20,0),
  ADD CONSTRAINT orders_payment_breakdown_check CHECK (
    (discount_amount IS NULL AND goods_paid_amount IS NULL AND shipping_charge_amount IS NULL AND shipping_paid_amount IS NULL)
    OR
    (discount_amount IS NOT NULL AND goods_paid_amount IS NOT NULL AND shipping_charge_amount IS NOT NULL AND shipping_paid_amount IS NOT NULL
     AND discount_amount BETWEEN 0 AND total_amount
     AND goods_paid_amount BETWEEN 0 AND total_amount - discount_amount
     AND shipping_charge_amount BETWEEN 0 AND 999999999999
     AND shipping_paid_amount BETWEEN 0 AND shipping_charge_amount
     AND (shipping_fee_payer = 'RECIPIENT' OR (shipping_charge_amount = 0 AND shipping_paid_amount = 0))
     AND cod_amount = total_amount - discount_amount - goods_paid_amount
     AND customer_shipping_fee = shipping_charge_amount - shipping_paid_amount
     AND cod_amount + customer_shipping_fee <= 999999999999)
  );
COMMIT;

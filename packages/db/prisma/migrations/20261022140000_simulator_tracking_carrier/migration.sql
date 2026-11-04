-- SS-1266 / SS-1294: Mock 3PL simulator callbacks share the durable carrier receipt path. Viettel Post
-- has no live adapter, so its callbacks only come from the simulator; GHN/GHTK rules are unchanged.
BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE carrier_webhook_receipts DROP CONSTRAINT carrier_receipt_carrier_check;
ALTER TABLE carrier_webhook_receipts ADD CONSTRAINT carrier_receipt_carrier_check
  CHECK (carrier_code IN ('GHN','GHTK','VIETTEL_POST'));
COMMIT;

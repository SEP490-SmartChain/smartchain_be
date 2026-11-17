-- Mobile inbound Standard V2. Additive only; review before applying.
-- C05 writes one ReceiptCount/ReceivingRecord per SKU line while the frozen
-- domain model uses one request operationKey. Store the request key separately
-- and keep the existing per-row operation_key unique (row keys are generated).
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE "receipt_counts"
  ADD COLUMN "request_operation_key" UUID;

ALTER TABLE "receiving_records"
  ADD COLUMN "request_operation_key" UUID;

ALTER TABLE "putaway_tasks"
  ADD COLUMN "request_operation_key" UUID;

CREATE INDEX "receipt_counts_tenant_request_operation_key_idx"
  ON "receipt_counts" ("tenant_id", "request_operation_key");

CREATE INDEX "receiving_records_tenant_request_operation_key_idx"
  ON "receiving_records" ("tenant_id", "request_operation_key");

CREATE INDEX "putaway_tasks_tenant_request_operation_key_idx"
  ON "putaway_tasks" ("tenant_id", "request_operation_key");

COMMIT;

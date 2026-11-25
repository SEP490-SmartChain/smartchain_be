-- The on-demand service persists its idempotency receipt in the same transaction as the
-- statement. Preserve the existing operation allowlist and admit this explicit new command.
BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE payout_operations DROP CONSTRAINT payout_operations_kind_check;
ALTER TABLE payout_operations ADD CONSTRAINT payout_operations_kind_check
 CHECK(kind IN ('SEND','CONFIRM','DISPUTE','RESOLVE','APPROVE','PAY','OFFSET','REFUND','ON_DEMAND_CREATE'));
COMMIT;

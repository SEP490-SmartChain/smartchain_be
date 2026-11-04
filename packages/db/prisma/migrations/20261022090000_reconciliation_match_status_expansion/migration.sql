-- SS-1288: settlement rows for returned parcels and rows that fail validation are kept as evidence.
-- Additive enum values in their own migration so later migrations may use them.
BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TYPE "ReconciliationMatchStatus" ADD VALUE IF NOT EXISTS 'RETURN';
ALTER TYPE "ReconciliationMatchStatus" ADD VALUE IF NOT EXISTS 'INVALID';
COMMIT;

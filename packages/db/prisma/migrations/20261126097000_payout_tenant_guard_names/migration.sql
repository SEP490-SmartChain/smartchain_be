-- The split payout tenant guard must not reuse the legacy name tenant_isolation, which the RLS
-- regression suite forbids on ORCA tables. Rename only; policy expressions are unchanged.
BEGIN;
SET LOCAL lock_timeout='10s';

ALTER POLICY tenant_isolation ON payout_statements RENAME TO payout_tenant_select;
ALTER POLICY tenant_isolation_insert ON payout_statements RENAME TO payout_tenant_insert;
ALTER POLICY tenant_isolation_update ON payout_statements RENAME TO payout_tenant_update;
ALTER POLICY tenant_isolation_delete ON payout_statements RENAME TO payout_tenant_delete;

COMMIT;

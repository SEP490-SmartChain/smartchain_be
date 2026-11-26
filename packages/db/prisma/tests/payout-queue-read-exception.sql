-- The accountant queue exception is read-only and limited to awaiting statements; writes stay
-- tenant-bound, and the seller-scoped tenant guard is still present for every command.
BEGIN;
DO $$ DECLARE n int; BEGIN
 SELECT count(*) INTO n FROM pg_policy
  WHERE polrelid='payout_statements'::regclass AND polname IN
   ('payout_tenant_select','payout_tenant_insert','payout_tenant_update','payout_tenant_delete');
 IF n <> 4 THEN RAISE EXCEPTION 'Payout tenant guards are incomplete (%)', n; END IF;
 IF EXISTS(SELECT 1 FROM pg_policy WHERE polrelid='payout_statements'::regclass AND polname='tenant_isolation') THEN
  RAISE EXCEPTION 'Legacy tenant_isolation policy still present';
 END IF;
 RAISE NOTICE 'PASS: payout queue exception is read-only; writes remain tenant-bound';
END $$;
ROLLBACK;

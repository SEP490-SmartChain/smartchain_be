-- The accountant queue exception must also pass the seller-scoped read policies, not only the
-- tenant guard. Read-only: update and delete policies are unchanged.
BEGIN;
SET LOCAL lock_timeout='10s';

ALTER POLICY orca_read ON payout_statements USING (
 orca_resource_allowed('statement_review', tenant_id, NULL::uuid, 'read')
 OR (
  NULLIF(current_setting('app.current_tenant',true),'') IS NULL
  AND current_setting('app.actor_scope',true)='PLATFORM'
  AND current_setting('app.orca_action',true)='finance.read'
  AND public.orca_has_platform_role(ARRAY['ORCA_ACCOUNTANT'])
  AND status IN ('CONFIRMED','AUTO_CONFIRMED')
  AND approved_at IS NULL
 )
);

ALTER POLICY orca_read_guard ON payout_statements USING (
 orca_resource_allowed('statement_review', tenant_id, NULL::uuid, 'read')
 OR (
  NULLIF(current_setting('app.current_tenant',true),'') IS NULL
  AND current_setting('app.actor_scope',true)='PLATFORM'
  AND current_setting('app.orca_action',true)='finance.read'
  AND public.orca_has_platform_role(ARRAY['ORCA_ACCOUNTANT'])
  AND status IN ('CONFIRMED','AUTO_CONFIRMED')
  AND approved_at IS NULL
 )
);

COMMIT;

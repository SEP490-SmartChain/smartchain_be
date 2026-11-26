-- ORCA Accountant may read, without a seller context, the frozen payout statements waiting for
-- approval (CONFIRMED/AUTO_CONFIRMED, not yet approved). Reads only: writes stay tenant-bound, and
-- every other read still needs the seller context. The restrictive tenant guard is split into
-- per-command policies so the exception cannot widen updates or deletes.
BEGIN;
SET LOCAL lock_timeout='10s';

DROP POLICY IF EXISTS tenant_isolation ON payout_statements;

CREATE POLICY tenant_isolation ON payout_statements AS RESTRICTIVE FOR SELECT
 USING (
  tenant_id = (NULLIF(current_setting('app.current_tenant',true),''))::uuid
  OR (
   NULLIF(current_setting('app.current_tenant',true),'') IS NULL
   AND current_setting('app.actor_scope',true)='PLATFORM'
   AND current_setting('app.orca_action',true)='finance.read'
   AND public.orca_has_platform_role(ARRAY['ORCA_ACCOUNTANT'])
   AND status IN ('CONFIRMED','AUTO_CONFIRMED')
   AND approved_at IS NULL
  )
 );

CREATE POLICY tenant_isolation_insert ON payout_statements AS RESTRICTIVE FOR INSERT
 WITH CHECK (tenant_id = (NULLIF(current_setting('app.current_tenant',true),''))::uuid);

CREATE POLICY tenant_isolation_update ON payout_statements AS RESTRICTIVE FOR UPDATE
 USING (tenant_id = (NULLIF(current_setting('app.current_tenant',true),''))::uuid)
 WITH CHECK (tenant_id = (NULLIF(current_setting('app.current_tenant',true),''))::uuid);

CREATE POLICY tenant_isolation_delete ON payout_statements AS RESTRICTIVE FOR DELETE
 USING (tenant_id = (NULLIF(current_setting('app.current_tenant',true),''))::uuid);

COMMIT;

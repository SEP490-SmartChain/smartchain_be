BEGIN;
SET LOCAL lock_timeout = '5s';

-- The existing restrictive channel guard still applies. Keep both INSERT
-- RETURNING and replay working independently of the legacy tenant policy.
CREATE POLICY order_idempotency_select ON public.idempotency_keys
  AS PERMISSIVE FOR SELECT TO app_user
  USING (
    tenant_id::text = current_setting('app.current_tenant', true)
    AND CASE scope
      WHEN 'orders:ingest:v1' THEN
        current_setting('app.actor_scope', true) IN ('TENANT', 'CHANNEL')
        AND current_setting('app.orca_action', true) = 'orders.create'
        AND public.orca_resource_allowed('orders', tenant_id, NULL, 'create')
      WHEN 'orders:withdrawal:v1' THEN
        current_setting('app.orca_action', true) = 'withdrawal.create'
        AND public.orca_withdrawal_scope(tenant_id)
      ELSE false
    END
  );

CREATE POLICY order_idempotency_insert ON public.idempotency_keys
  AS PERMISSIVE FOR INSERT TO app_user
  WITH CHECK (
    tenant_id::text = current_setting('app.current_tenant', true)
    AND CASE scope
      WHEN 'orders:ingest:v1' THEN
        current_setting('app.actor_scope', true) IN ('TENANT', 'CHANNEL')
        AND current_setting('app.orca_action', true) = 'orders.create'
        AND public.orca_resource_allowed('orders', tenant_id, NULL, 'create')
      WHEN 'orders:withdrawal:v1' THEN
        current_setting('app.orca_action', true) = 'withdrawal.create'
        AND public.orca_withdrawal_scope(tenant_id)
      ELSE false
    END
  );

COMMIT;

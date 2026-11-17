BEGIN;
SET LOCAL lock_timeout = '5s';

-- Other outbox writers do not have access to inbound discrepancy records.
-- Return before planning that query when this predicate cannot authorize the event.
CREATE OR REPLACE FUNCTION public.orca_mobile_inbound_discrepancy_outbox_allowed(
  event_type text,
  aggregate_type text,
  aggregate uuid,
  seller uuid,
  warehouse uuid,
  owner_scope text
) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog, public AS $$
BEGIN
  IF event_type IS DISTINCT FROM 'inbound.discrepancy.seller_notified'
    OR aggregate_type IS DISTINCT FROM 'inbound_discrepancy'
    OR owner_scope IS DISTINCT FROM 'TENANT'
    OR current_setting('app.actor_scope', true) IS DISTINCT FROM 'PLATFORM'
    OR nullif(current_setting('app.seller_user', true), '') IS NOT NULL
    OR current_setting('app.orca_action', true) IS DISTINCT FROM 'asn_discrepancy.create'
    OR warehouse IS NULL
    OR warehouse IS DISTINCT FROM nullif(current_setting('app.warehouse', true), '')::uuid
    OR NOT coalesce(public.orca_warehouse_allowed(warehouse), false)
  THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1 FROM public.inbound_discrepancies d
    WHERE d.id = aggregate
      AND d.tenant_id = seller
      AND d.warehouse_id = warehouse
      AND d.status = 'OPEN'
      AND d.seller_acknowledged_at IS NULL
      AND d.reported_by_platform_user_id = nullif(current_setting('app.platform_user', true), '')::uuid
  );
END $$;

COMMIT;

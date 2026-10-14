-- Inline policy subqueries require table privileges even for unrelated order worker inserts.
-- Keep the same warehouse evidence checks behind a scoped boolean helper instead of granting
-- the order_normalize worker SELECT on warehouse_zones/bin_locations.
BEGIN;
SET LOCAL lock_timeout='5s';

CREATE FUNCTION orca_warehouse_outbox_evidence_allowed(
  event_type text, aggregate text, aggregate_id uuid, warehouse uuid, evidence jsonb, scope text
) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE action text := current_setting('app.orca_action',true);
BEGIN
  IF coalesce(action,'') NOT IN ('warehouse.create','warehouse.update','warehouse_status.update',
    'warehouse_layout.create','warehouse_layout.update','warehouse_downtime.create') THEN RETURN true; END IF;
  IF current_setting('app.actor_scope',true) IS DISTINCT FROM 'PLATFORM'
    OR scope IS DISTINCT FROM 'PLATFORM' OR warehouse IS NULL
    OR evidence->>'actorPlatformUserId' IS DISTINCT FROM current_setting('app.platform_user',true)
    OR NOT public.orca_resource_allowed(split_part(action,'.',1),NULL,warehouse,split_part(action,'.',2))
    THEN RETURN false; END IF;
  RETURN (action='warehouse.create' AND event_type='warehouse.created' AND aggregate='warehouse' AND aggregate_id=warehouse)
    OR (action='warehouse.update' AND event_type='warehouse.updated' AND aggregate='warehouse' AND aggregate_id=warehouse)
    OR (action='warehouse_status.update' AND event_type='warehouse.status_changed' AND aggregate='warehouse' AND aggregate_id=warehouse)
    OR (action='warehouse_downtime.create' AND event_type='warehouse.downtime_scheduled' AND aggregate='warehouse' AND aggregate_id=warehouse)
    OR (action IN ('warehouse_layout.create','warehouse_layout.update') AND (
      (event_type='warehouse.zone_changed' AND aggregate='warehouse_zone' AND EXISTS(
        SELECT 1 FROM public.warehouse_zones z WHERE z.id=aggregate_id AND z.warehouse_id=warehouse))
      OR (event_type='warehouse.bin_changed' AND aggregate='warehouse_bin' AND EXISTS(
        SELECT 1 FROM public.bin_locations b WHERE b.id=aggregate_id AND b.warehouse_id=warehouse))
    ));
END $$;
REVOKE ALL ON FUNCTION orca_warehouse_outbox_evidence_allowed(text,text,uuid,uuid,jsonb,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_warehouse_outbox_evidence_allowed(text,text,uuid,uuid,jsonb,text) TO orca_worker_app;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN
  GRANT EXECUTE ON FUNCTION orca_warehouse_outbox_evidence_allowed(text,text,uuid,uuid,jsonb,text) TO app_user;
 END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='smartchain_app') THEN
  GRANT EXECUTE ON FUNCTION orca_warehouse_outbox_evidence_allowed(text,text,uuid,uuid,jsonb,text) TO smartchain_app;
 END IF;
END $$;
DROP POLICY orca_warehouse_outbox_evidence ON outbox_events;
CREATE POLICY orca_warehouse_outbox_evidence ON outbox_events AS RESTRICTIVE FOR INSERT
 WITH CHECK (public.orca_warehouse_outbox_evidence_allowed(type,aggregate_type,aggregate_id,warehouse_id,payload,owner_scope::text));
COMMIT;

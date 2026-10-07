BEGIN;
SET LOCAL lock_timeout='10s';

CREATE OR REPLACE FUNCTION orca_warehouse_metadata_write_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE warehouse uuid; action text:=current_setting('app.orca_action',true); counts record;
BEGIN
 -- Unset context is NULL on owner fixture connections; application writes still pass RLS.
 IF coalesce(current_setting('app.actor_scope',true),'') NOT IN ('TENANT','PLATFORM') THEN
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
 END IF;
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Warehouse and location history cannot be deleted' USING ERRCODE='42501'; END IF;
 warehouse=CASE WHEN TG_TABLE_NAME='warehouses' THEN (to_jsonb(NEW)->>'id')::uuid ELSE (to_jsonb(NEW)->>'warehouse_id')::uuid END;
 IF TG_TABLE_NAME<>'warehouses' THEN
  IF NOT public.orca_resource_allowed('warehouse_layout',NULL::uuid,warehouse,'update') THEN
   RAISE EXCEPTION 'Layout mutation requires assigned Manager' USING ERRCODE='42501';
  END IF;
 ELSIF action='warehouse_status.update' AND public.orca_has_platform_role(ARRAY['ORCA_ADMIN']) THEN
  IF (to_jsonb(NEW)-ARRAY['status','status_reason','version','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','status_reason','version','updated_at']) THEN
   RAISE EXCEPTION 'Admin may only change warehouse status' USING ERRCODE='42501';
  END IF;
  IF OLD.status IS DISTINCT FROM NEW.status THEN
   IF length(trim(coalesce(NEW.status_reason,'')))<3 THEN RAISE EXCEPTION 'Warehouse status requires reason' USING ERRCODE='23514'; END IF;
   IF NEW.status='INACTIVE' THEN
    SELECT * INTO counts FROM public.orca_warehouse_outstanding(NEW.id);
    IF counts."stockUnits">0 OR counts."openTasks">0 OR counts."openWaves">0 THEN RAISE EXCEPTION 'Warehouse has stock or open work' USING ERRCODE='23514'; END IF;
   END IF;
  END IF;
 ELSIF action='warehouse.update' AND public.orca_resource_allowed('warehouse',NULL::uuid,warehouse,'update') THEN
  IF (NEW.id,NEW.tenant_id,NEW.ownership_scope,NEW.code,NEW.region,NEW.status,NEW.deleted_at,NEW.status_reason) IS DISTINCT FROM (OLD.id,OLD.tenant_id,OLD.ownership_scope,OLD.code,OLD.region,OLD.status,OLD.deleted_at,OLD.status_reason) THEN
   RAISE EXCEPTION 'Manager may only change future operating metadata' USING ERRCODE='42501';
  END IF;
 ELSIF action='warehouse_downtime.create' AND public.orca_resource_allowed('warehouse_downtime',NULL::uuid,warehouse,'create') THEN
  IF (to_jsonb(NEW)-ARRAY['version','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['version','updated_at']) THEN RAISE EXCEPTION 'Downtime cannot rewrite warehouse metadata' USING ERRCODE='42501'; END IF;
 ELSE RAISE EXCEPTION 'Warehouse mutation outside authenticated action' USING ERRCODE='42501';
 END IF;
 IF TG_TABLE_NAME='warehouses' AND (to_jsonb(NEW)->>'version')::integer<>(to_jsonb(OLD)->>'version')::integer+1 THEN RAISE EXCEPTION 'Warehouse version must advance once' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION orca_warehouse_metadata_write_guard() FROM PUBLIC;
COMMIT;

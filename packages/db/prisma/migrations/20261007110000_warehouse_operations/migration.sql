BEGIN;
SET LOCAL lock_timeout='10s';
ALTER TABLE warehouses ADD COLUMN region text NOT NULL DEFAULT 'SOUTH', ADD COLUMN operating_start_minute integer NOT NULL DEFAULT 480, ADD COLUMN operating_end_minute integer NOT NULL DEFAULT 1080, ADD COLUMN version integer NOT NULL DEFAULT 1, ADD COLUMN status_reason text;
UPDATE warehouses SET operating_start_minute=0,operating_end_minute=1440,region=CASE WHEN province_code='01' THEN 'NORTH' WHEN province_code='48' THEN 'CENTRAL' ELSE 'SOUTH' END;
ALTER TABLE warehouses ADD CONSTRAINT warehouse_operating_information CHECK(region IN ('NORTH','CENTRAL','SOUTH') AND operating_start_minute>=0 AND operating_end_minute<=1440 AND operating_end_minute>operating_start_minute AND cutoff_minute>=operating_start_minute AND cutoff_minute<operating_end_minute AND version>0);
ALTER TABLE warehouse_blackouts ADD COLUMN operation_key uuid;
CREATE UNIQUE INDEX warehouse_blackouts_warehouse_id_operation_key_key ON warehouse_blackouts(warehouse_id,operation_key);
ALTER TABLE warehouse_blackouts ADD CONSTRAINT warehouse_downtime_interval CHECK(end_at>start_at AND length(trim(reason)) BETWEEN 3 AND 500) NOT VALID;

-- The Manager write grant stays assignment-bound even if the principal also holds Admin.
CREATE FUNCTION orca_manager_assignment(warehouse uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT current_setting('app.actor_scope',true)='PLATFORM'
 AND nullif(current_setting('app.seller_user',true),'') IS NULL
 AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER'])
 AND EXISTS(SELECT 1 FROM public.platform_user_warehouses a WHERE a.warehouse_id=warehouse
   AND a.platform_user_id=nullif(current_setting('app.platform_user',true),'')::uuid AND a.revoked_at IS NULL)
$$;
REVOKE ALL ON FUNCTION orca_manager_assignment(uuid) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN GRANT EXECUTE ON FUNCTION orca_manager_assignment(uuid) TO app_user; END IF; END $$;
CREATE OR REPLACE FUNCTION orca_resource_allowed(resource text, seller uuid, warehouse uuid, operation text)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $$
DECLARE is_read boolean := operation='read'; seller_match boolean; action text;
  actor_scope text; related_read boolean; related_write boolean;
  p_admin boolean; p_ops boolean; p_manager boolean; p_staff boolean; p_accountant boolean;
  s_owner boolean; s_staff boolean; w_allowed boolean;
BEGIN
  action=current_setting('app.orca_action',true);
  actor_scope=current_setting('app.actor_scope',true);
  IF actor_scope='TENANT' THEN
    IF nullif(current_setting('app.seller_user',true),'') IS NULL OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL THEN RETURN false; END IF;
  ELSIF actor_scope='PLATFORM' THEN
    IF nullif(current_setting('app.platform_user',true),'') IS NULL OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL THEN RETURN false; END IF;
  ELSIF actor_scope='SYSTEM' THEN
    -- RÀNG BUỘC SỐNG CÒN 1: Chỉ chấp nhận khi kết nối từ database role orca_worker_app
    IF current_user <> 'orca_worker_app' THEN
      IF NOT is_read THEN RAISE EXCEPTION 'Cannot write under SYSTEM scope as %', current_user USING ERRCODE = '42501'; END IF;
      RETURN false;
    END IF;
    -- RÀNG BUỘC SỐNG CÒN 2: Bắt buộc cả seller_user và platform_user đều phải rỗng
    IF nullif(current_setting('app.seller_user',true),'') IS NOT NULL OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL THEN
      IF NOT is_read THEN RAISE EXCEPTION 'Cannot write under SYSTEM scope with dirty user context' USING ERRCODE = '42501'; END IF;
      RETURN false;
    END IF;
    -- RÀNG BUỘC 3: Action phải tương thích với resource và operation (cho phép read khi đang update)
    IF NOT coalesce(action = resource || '.' || operation OR (is_read AND action = resource || '.update'), false) THEN
      IF NOT is_read THEN RAISE EXCEPTION 'Action % does not match %.%', action, resource, operation USING ERRCODE = '42501'; END IF;
      RETURN false;
    END IF;
    -- RÀNG BUỘC 4: Kiểm tra job allowlist
    IF NOT public.orca_system_job_allowed(
      current_setting('app.system_job', true),
      resource,
      operation
    ) THEN
      IF NOT is_read THEN RAISE EXCEPTION 'Job % is not allowed to % %', current_setting('app.system_job', true), operation, resource USING ERRCODE = '42501'; END IF;
      RETURN false;
    END IF;
    RETURN true;
  ELSE RETURN false;
  END IF;
  -- A physical transaction touches parent metadata and occupancy as well as stock.
  -- These explicit dependencies still go through each resource's role/warehouse check.
  related_read=is_read AND resource IN ('warehouse','bin_occupancy','inventory','lot','execution','execution_internal','count_internal','asn','returns','disposition')
    AND split_part(action,'.',1) IN ('inventory','lot','execution','execution_internal','count_internal','asn','returns','disposition','shipment');
  -- The seller reservation read model shows the parent order code (SRS §3.10.2). That read is gated by the
  -- orders policy itself: sellers read their own orders; warehouse roles have no orders access (no warehouse column).
  related_read=related_read OR (is_read AND resource='orders' AND split_part(action,'.',1)='inventory');
  related_read=related_read OR (is_read AND resource='warehouse' AND split_part(action,'.',1) IN ('warehouse_status','warehouse_layout','warehouse_downtime'));
  related_write=resource IN ('inventory','bin_occupancy') AND operation<>'read'
    AND split_part(action,'.',1) IN ('inventory','execution','execution_internal','returns','disposition')
    AND split_part(action,'.',2) IN ('create','update','delete');
  related_write=related_write OR (resource='warehouse' AND operation='update'
    AND split_part(action,'.',1) IN ('inventory','execution','execution_internal','returns','disposition')
    AND split_part(action,'.',2) IN ('create','update','delete'));
  related_write=related_write OR (resource='warehouse' AND operation='update' AND split_part(action,'.',1) IN ('warehouse_status','warehouse_layout','warehouse_downtime') AND split_part(action,'.',2) IN ('create','update'));
  related_write=related_write OR (resource='execution' AND operation='update'
    AND split_part(action,'.',1)='shipment' AND split_part(action,'.',2) IN ('create','update'));
  related_write=related_write OR (resource IN ('finance','tariff','execution') AND operation='update'
    AND action=resource||'.create'); -- Parent locks during line/allocation creation.
  related_write=related_write OR (resource='outbox' AND operation='create'
    AND split_part(action,'.',1) IN ('inventory','lot','execution','execution_internal','asn','orders','shipment',
      'returns','disposition','claim','contract','finance','statement_review','payout_review','tariff','rule','exception',
      'staff','api_key','workspace','seller_status','warehouse','warehouse_status','warehouse_layout','warehouse_downtime','profile','catalog')
    AND split_part(action,'.',2) IN ('create','update','delete'));
  IF NOT coalesce(action=resource||'.'||operation OR related_read OR related_write
    OR (is_read AND action=ANY(ARRAY[resource||'.create',resource||'.update',resource||'.delete'])),false) THEN RETURN false; END IF;
  seller_match=seller IS NOT NULL AND seller=nullif(current_setting('app.current_tenant',true),'')::uuid;
  s_owner=public.orca_has_seller_role(ARRAY['SELLER_OWNER']);
  s_staff=public.orca_has_seller_role(ARRAY['SELLER_STAFF']);
  p_admin=public.orca_has_platform_role(ARRAY['ORCA_ADMIN']);
  p_ops=public.orca_has_platform_role(ARRAY['OPS_DISPATCHER']);
  p_manager=public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']);
  p_staff=public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF']);
  p_accountant=public.orca_has_platform_role(ARRAY['ORCA_ACCOUNTANT']);
  w_allowed=public.orca_warehouse_allowed(warehouse);
  CASE resource
    WHEN 'catalog' THEN RETURN seller_match AND s_owner;
    WHEN 'staff' THEN RETURN (seller_match AND s_owner) OR p_admin;
    WHEN 'api_key' THEN RETURN seller_match AND s_owner;
    WHEN 'workspace' THEN RETURN seller_match AND s_owner;
    WHEN 'seller_status' THEN RETURN p_admin;
    -- Own-profile edit (UC-16): any Seller role may audit a change to its own profile. The row-level
    -- "own profile only" rule is enforced by orca_outbox_profile_scope_guard on outbox_events.
    WHEN 'profile' THEN RETURN seller_match AND (s_owner OR s_staff);
    WHEN 'warehouse_status' THEN RETURN w_allowed AND ((is_read AND (p_admin OR p_manager OR p_ops)) OR (operation='update' AND p_admin));
    WHEN 'warehouse_layout' THEN RETURN (is_read AND w_allowed AND (p_admin OR p_manager)) OR (operation IN ('create','update') AND public.orca_manager_assignment(warehouse));
    WHEN 'warehouse_downtime' THEN RETURN (is_read AND w_allowed AND (p_admin OR p_manager OR p_ops)) OR (operation='create' AND public.orca_manager_assignment(warehouse));
    WHEN 'warehouse' THEN RETURN (is_read AND ((s_owner OR s_staff) OR (w_allowed AND (p_admin OR p_ops OR p_manager OR p_staff))))
      OR (operation='create' AND p_admin)
      OR (operation='update' AND (public.orca_manager_assignment(warehouse) OR (related_write AND w_allowed AND (p_admin OR p_staff))));
    WHEN 'bin_occupancy' THEN RETURN w_allowed AND (p_admin AND is_read OR p_ops AND is_read OR p_manager OR p_staff);
    WHEN 'inventory' THEN RETURN (is_read AND seller_match AND (s_owner OR s_staff)) OR (w_allowed AND ((is_read AND (p_admin OR p_ops OR p_accountant)) OR p_manager OR p_staff));
    WHEN 'lot' THEN RETURN (is_read AND seller_match AND (s_owner OR s_staff)) OR
      (public.orca_warehouse_allowed(nullif(current_setting('app.warehouse',true),'')::uuid)
        AND ((is_read AND (p_admin OR p_ops OR p_manager OR p_staff)) OR p_ops OR p_manager OR (operation='create' AND p_staff)));
    WHEN 'asn' THEN RETURN (seller_match AND (s_owner OR s_staff)) OR (is_read AND w_allowed AND (p_admin OR p_ops OR p_manager OR p_staff));
    WHEN 'execution' THEN RETURN (is_read AND seller_match AND (s_owner OR s_staff)) OR (w_allowed AND ((is_read AND (p_admin OR p_ops)) OR (related_write AND p_ops) OR p_manager OR p_staff));
    WHEN 'execution_internal' THEN RETURN w_allowed AND ((is_read AND (p_admin OR p_ops)) OR p_manager OR p_staff);
    WHEN 'count_internal' THEN RETURN w_allowed AND (p_manager OR p_staff OR (is_read AND p_admin));
    WHEN 'returns' THEN RETURN (seller_match AND s_owner AND (is_read OR operation='create')) OR (w_allowed AND ((is_read AND (p_admin OR p_ops)) OR p_manager OR p_staff));
    WHEN 'disposition' THEN RETURN (seller_match AND s_owner AND (is_read OR operation='create')) OR (w_allowed AND ((is_read AND (p_admin OR p_ops)) OR p_manager OR p_staff));
    WHEN 'claim' THEN RETURN (seller_match AND s_owner AND (is_read OR operation='create')) OR p_accountant OR (w_allowed AND p_ops) OR (is_read AND p_admin);
    WHEN 'contract' THEN RETURN (seller_match AND s_owner AND (is_read OR operation IN ('create','update'))) OR p_admin OR p_accountant OR (is_read AND p_ops);
    WHEN 'finance' THEN RETURN (is_read AND seller_match AND s_owner) OR p_accountant OR (is_read AND p_admin);
    WHEN 'payout_review' THEN RETURN (seller_match AND s_owner AND (is_read OR operation='create')) OR p_accountant OR (is_read AND p_admin);
    WHEN 'statement_review' THEN RETURN (seller_match AND s_owner AND (is_read OR operation='update')) OR p_accountant OR (is_read AND p_admin);
    WHEN 'tariff' THEN RETURN p_admin OR p_accountant OR (is_read AND s_owner);
    WHEN 'carrier' THEN RETURN p_admin OR (is_read AND p_accountant);
    WHEN 'carrier_purchase' THEN RETURN p_admin OR p_accountant;
    WHEN 'rule' THEN RETURN p_admin OR (p_ops AND (warehouse IS NULL OR w_allowed));
    WHEN 'orders' THEN RETURN (seller_match AND s_owner) OR (is_read AND seller_match AND s_staff) OR (is_read AND (p_admin OR p_accountant)) OR
      (warehouse IS NOT NULL AND w_allowed AND ((is_read AND (p_admin OR p_accountant OR p_staff)) OR p_ops OR p_manager));
    WHEN 'shipment' THEN RETURN (is_read AND seller_match AND (s_owner OR s_staff)) OR
      (w_allowed AND (p_ops OR (is_read AND (p_admin OR p_manager OR p_staff OR p_accountant))));
    WHEN 'reconciliation' THEN RETURN p_accountant OR (is_read AND p_admin);
    WHEN 'outbox' THEN
      IF related_write THEN RETURN public.orca_resource_allowed(split_part(action,'.',1),seller,warehouse,split_part(action,'.',2)); END IF;
      RETURN is_read AND p_admin;
    WHEN 'exception' THEN RETURN w_allowed AND (p_ops OR p_manager OR (is_read AND p_admin));
    WHEN 'ai' THEN RETURN (seller_match AND s_owner) OR p_admin OR p_accountant OR (w_allowed AND (p_ops OR p_manager));
    ELSE RETURN false;
  END CASE;
END $$;


-- Change only layout writes: physical-operation parent locks retain the original warehouse dependency.
DO $$ DECLARE t text; op text; expr text; BEGIN
 FOREACH t IN ARRAY ARRAY['warehouse_zones','bin_locations','warehouse_blackouts'] LOOP
  FOREACH op IN ARRAY ARRAY['create','update','delete'] LOOP
   EXECUTE format('DROP POLICY orca_%s ON %I',op,t);
   EXECUTE format('DROP POLICY orca_%s_guard ON %I',op,t);
   expr=format('public.orca_resource_allowed(%L,NULL::uuid,warehouse_id,%L)',CASE WHEN t='warehouse_blackouts' THEN 'warehouse_downtime' ELSE 'warehouse_layout' END,op);
   IF t<>'warehouse_blackouts' AND op='update' THEN
    expr=expr||' OR (split_part(current_setting(''app.orca_action'',true),''.'',1) IN (''inventory'',''execution'',''execution_internal'',''returns'',''disposition'') AND public.orca_resource_allowed(''warehouse'',NULL::uuid,warehouse_id,''update''))';
   END IF;
   IF op='create' THEN
    EXECUTE format('CREATE POLICY orca_create ON %I FOR INSERT WITH CHECK (%s)',t,expr);
    EXECUTE format('CREATE POLICY orca_create_guard ON %I AS RESTRICTIVE FOR INSERT WITH CHECK (%s)',t,expr);
   ELSIF op='update' THEN
    EXECUTE format('CREATE POLICY orca_update ON %I FOR UPDATE USING (%s) WITH CHECK (%s)',t,expr,expr);
    EXECUTE format('CREATE POLICY orca_update_guard ON %I AS RESTRICTIVE FOR UPDATE USING (%s) WITH CHECK (%s)',t,expr,expr);
   ELSE
    EXECUTE format('CREATE POLICY orca_delete ON %I FOR DELETE USING (false)',t);
    EXECUTE format('CREATE POLICY orca_delete_guard ON %I AS RESTRICTIVE FOR DELETE USING (false)',t);
   END IF;
  END LOOP;
 END LOOP;
 DROP POLICY orca_read ON warehouse_blackouts;
 DROP POLICY orca_read_guard ON warehouse_blackouts;
 CREATE POLICY orca_read ON warehouse_blackouts FOR SELECT USING(public.orca_resource_allowed('warehouse_downtime',NULL::uuid,warehouse_id,'read'));
 CREATE POLICY orca_read_guard ON warehouse_blackouts AS RESTRICTIVE FOR SELECT USING(public.orca_resource_allowed('warehouse_downtime',NULL::uuid,warehouse_id,'read'));
END $$;

-- Explicit authorized operational read model. Return totals only, never seller records or money.
CREATE FUNCTION orca_warehouse_outstanding(warehouse uuid) RETURNS TABLE("stockUnits" integer,"openTasks" integer,"openWaves" integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT (public.orca_resource_allowed('warehouse_status',NULL::uuid,warehouse,'read') OR public.orca_resource_allowed('warehouse_downtime',NULL::uuid,warehouse,'read'))
  OR NOT EXISTS(SELECT 1 FROM public.warehouses WHERE id=warehouse AND ownership_scope='PLATFORM' AND deleted_at IS NULL) THEN
  RAISE EXCEPTION 'Warehouse aggregate outside authenticated scope' USING ERRCODE='42501';
 END IF;
 RETURN QUERY SELECT
  coalesce((SELECT sum(on_hand_qty) FROM public.inventory_stocks WHERE warehouse_id=warehouse),0)::integer,
  ((SELECT count(*) FROM public.putaway_tasks WHERE warehouse_id=warehouse AND status IN ('OPEN','ASSIGNED'))+
   (SELECT count(*) FROM public.fulfillment_orders WHERE warehouse_id=warehouse AND status NOT IN ('CANCELLED','HANDED_OVER'))+
   (SELECT count(*) FROM public.inventory_reservations WHERE warehouse_id=warehouse AND status IN ('ACTIVE','PICK_ASSIGNED'))+
   (SELECT count(*) FROM public.inbound_shipments WHERE warehouse_id=warehouse AND status NOT IN ('DRAFT','COMPLETED','CANCELLED'))
  )::integer,
  (SELECT count(*) FROM public.pick_waves WHERE warehouse_id=warehouse AND status<>'COMPLETED')::integer;
END $$;
REVOKE ALL ON FUNCTION orca_warehouse_outstanding(uuid) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN GRANT EXECUTE ON FUNCTION orca_warehouse_outstanding(uuid) TO app_user; END IF; END $$;

CREATE OR REPLACE FUNCTION orca_warehouse_metadata_write_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE warehouse uuid; action text:=current_setting('app.orca_action',true); counts record;
BEGIN
 IF current_setting('app.actor_scope',true) NOT IN ('TENANT','PLATFORM') THEN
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

DROP POLICY IF EXISTS orca_warehouse_outbox_evidence ON outbox_events;
CREATE POLICY orca_warehouse_outbox_evidence ON outbox_events AS RESTRICTIVE FOR INSERT WITH CHECK (
 split_part(current_setting('app.orca_action',true),'.',1) NOT IN ('warehouse','warehouse_status','warehouse_layout','warehouse_downtime') OR (
 owner_scope='PLATFORM' AND tenant_id IS NULL AND current_setting('app.actor_scope',true)='PLATFORM'
 AND payload->>'actorPlatformUserId'=current_setting('app.platform_user',true)
 AND (
  (current_setting('app.orca_action',true)='warehouse.create' AND type='warehouse.created' AND aggregate_type='warehouse' AND aggregate_id=warehouse_id)
  OR (current_setting('app.orca_action',true)='warehouse.update' AND type='warehouse.updated' AND aggregate_type='warehouse' AND aggregate_id=warehouse_id)
  OR (current_setting('app.orca_action',true)='warehouse_status.update' AND type='warehouse.status_changed' AND aggregate_type='warehouse' AND aggregate_id=warehouse_id)
  OR (current_setting('app.orca_action',true)='warehouse_downtime.create' AND type='warehouse.downtime_scheduled' AND aggregate_type='warehouse' AND aggregate_id=warehouse_id)
  OR (current_setting('app.orca_action',true) IN ('warehouse_layout.create','warehouse_layout.update') AND (
    (type='warehouse.zone_changed' AND aggregate_type='warehouse_zone' AND EXISTS(SELECT 1 FROM warehouse_zones z WHERE z.id=aggregate_id AND z.warehouse_id=outbox_events.warehouse_id))
    OR (type='warehouse.bin_changed' AND aggregate_type='warehouse_bin' AND EXISTS(SELECT 1 FROM bin_locations b WHERE b.id=aggregate_id AND b.warehouse_id=outbox_events.warehouse_id))
  ))
 )
));
CREATE FUNCTION orca_warehouse_audit() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE w uuid; event text; aggregate text;
BEGIN
 IF current_setting('app.actor_scope',true) IS DISTINCT FROM 'PLATFORM' THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='warehouses' THEN
  IF TG_OP='UPDATE' AND current_setting('app.orca_action',true)='warehouse_downtime.create' THEN RETURN NEW; END IF;
  w=NEW.id; aggregate='warehouse';
  event=CASE WHEN TG_OP='INSERT' THEN 'warehouse.created' WHEN OLD.status IS DISTINCT FROM NEW.status THEN 'warehouse.status_changed' ELSE 'warehouse.updated' END;
 ELSIF TG_TABLE_NAME='warehouse_blackouts' THEN w=NEW.warehouse_id; aggregate='warehouse';event='warehouse.downtime_scheduled';
 ELSIF TG_TABLE_NAME='warehouse_zones' THEN w=NEW.warehouse_id; aggregate='warehouse_zone';event='warehouse.zone_changed';
 ELSE w=NEW.warehouse_id; aggregate='warehouse_bin';event='warehouse.bin_changed'; END IF;
 INSERT INTO public.outbox_events(id,tenant_id,owner_scope,warehouse_id,aggregate_type,aggregate_id,type,payload,updated_at)
 VALUES(gen_random_uuid(),NULL,'PLATFORM',w,aggregate,CASE WHEN aggregate='warehouse' THEN w ELSE NEW.id END,event,
 jsonb_build_object('actorPlatformUserId',current_setting('app.platform_user',true),'recordId',NEW.id,'after',jsonb_build_object('status',to_jsonb(NEW)->'status','status_reason',to_jsonb(NEW)->'status_reason','version',to_jsonb(NEW)->'version','startAt',to_jsonb(NEW)->'start_at','endAt',to_jsonb(NEW)->'end_at','reason',to_jsonb(NEW)->'reason'),'beforeStatus',CASE WHEN TG_TABLE_NAME='warehouses' AND TG_OP='UPDATE' THEN to_jsonb(OLD)->>'status' ELSE NULL END,'afterStatus',CASE WHEN TG_TABLE_NAME='warehouses' THEN to_jsonb(NEW)->>'status' ELSE NULL END),CURRENT_TIMESTAMP);
 RETURN NEW;
END $$;
CREATE TRIGGER orca_warehouse_audit AFTER INSERT OR UPDATE ON warehouses FOR EACH ROW EXECUTE FUNCTION orca_warehouse_audit();
CREATE TRIGGER orca_zone_audit AFTER INSERT OR UPDATE ON warehouse_zones FOR EACH ROW EXECUTE FUNCTION orca_warehouse_audit();
CREATE TRIGGER orca_bin_audit AFTER INSERT OR UPDATE ON bin_locations FOR EACH ROW EXECUTE FUNCTION orca_warehouse_audit();
CREATE TRIGGER orca_downtime_audit AFTER INSERT ON warehouse_blackouts FOR EACH ROW EXECUTE FUNCTION orca_warehouse_audit();


CREATE FUNCTION orca_downtime_parent_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE active boolean;
BEGIN
 SELECT status='ACTIVE' AND deleted_at IS NULL INTO active FROM public.warehouses WHERE id=NEW.warehouse_id FOR UPDATE;
 IF active IS DISTINCT FROM true THEN RAISE EXCEPTION 'Downtime requires active warehouse' USING ERRCODE='23514'; END IF;
 IF current_setting('app.actor_scope',true)='PLATFORM' AND (NEW.operation_key IS NULL OR NEW.tenant_id IS NOT NULL OR NEW.ownership_scope<>'PLATFORM') THEN RAISE EXCEPTION 'Downtime requires stable key and platform ownership' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION orca_downtime_parent_guard() FROM PUBLIC;
CREATE TRIGGER orca_downtime_parent_guard BEFORE INSERT ON warehouse_blackouts FOR EACH ROW EXECUTE FUNCTION orca_downtime_parent_guard();
CREATE FUNCTION orca_allocation_warehouse_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE w public.warehouses;
BEGIN
 SELECT * INTO w FROM public.warehouses WHERE id=NEW.warehouse_id FOR UPDATE;
 IF w.status IS DISTINCT FROM 'ACTIVE' OR w.deleted_at IS NOT NULL OR EXISTS(SELECT 1 FROM public.warehouse_blackouts WHERE warehouse_id=w.id AND start_at<=CURRENT_TIMESTAMP AND end_at>CURRENT_TIMESTAMP) THEN
  RAISE EXCEPTION 'Warehouse is inactive or in downtime' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION orca_allocation_warehouse_guard() FROM PUBLIC;
CREATE TRIGGER orca_fulfillment_warehouse_guard BEFORE INSERT ON fulfillment_orders FOR EACH ROW EXECUTE FUNCTION orca_allocation_warehouse_guard();
CREATE TRIGGER orca_reservation_warehouse_guard BEFORE INSERT ON inventory_reservations FOR EACH ROW EXECUTE FUNCTION orca_allocation_warehouse_guard();

-- Serialize physical stock increases with controlled closure; downtime only pauses allocation.
CREATE FUNCTION orca_stock_warehouse_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE active boolean;
BEGIN
 IF NEW.position_kind='LEGACY_UNMAPPED' OR (TG_OP='UPDATE' AND NEW.on_hand_qty<=OLD.on_hand_qty AND NEW.reserved_qty<=OLD.reserved_qty AND (NEW.warehouse_id,NEW.bin_id) IS NOT DISTINCT FROM (OLD.warehouse_id,OLD.bin_id)) THEN RETURN NEW; END IF;
 SELECT status='ACTIVE' AND deleted_at IS NULL INTO active FROM public.warehouses WHERE id=NEW.warehouse_id FOR UPDATE;
 IF NOT EXISTS(SELECT 1 FROM public.bin_locations b JOIN public.warehouse_zones z ON z.id=b.zone_id WHERE b.id=NEW.bin_id AND b.warehouse_id=NEW.warehouse_id AND b.is_active AND z.is_active) THEN RAISE EXCEPTION 'New stock requires an active bin and zone' USING ERRCODE='23514'; END IF;
 IF active IS DISTINCT FROM true THEN RAISE EXCEPTION 'Inactive warehouse cannot receive new stock or reservations' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' AND NEW.reserved_qty>OLD.reserved_qty AND EXISTS(SELECT 1 FROM public.warehouse_blackouts WHERE warehouse_id=NEW.warehouse_id AND start_at<=CURRENT_TIMESTAMP AND end_at>CURRENT_TIMESTAMP) THEN RAISE EXCEPTION 'Downtime blocks new reservation' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION orca_stock_warehouse_guard() FROM PUBLIC;
CREATE TRIGGER orca_a_stock_warehouse_guard BEFORE INSERT OR UPDATE ON inventory_stocks FOR EACH ROW EXECUTE FUNCTION orca_stock_warehouse_guard();
CREATE OR REPLACE FUNCTION orca_stock_storage_eligible(stock uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT 1 FROM public.inventory_stocks s JOIN public.bin_locations b ON b.id=s.bin_id AND b.warehouse_id=s.warehouse_id JOIN public.warehouse_zones z ON z.id=b.zone_id JOIN public.warehouses w ON w.id=s.warehouse_id
 WHERE s.id=stock AND public.orca_resource_allowed('inventory',s.tenant_id,s.warehouse_id,'read') AND b.is_active AND z.is_active AND z.zone_type='STORAGE' AND w.status='ACTIVE' AND w.deleted_at IS NULL
 AND NOT EXISTS(SELECT 1 FROM public.warehouse_blackouts d WHERE d.warehouse_id=w.id AND d.start_at<=CURRENT_TIMESTAMP AND d.end_at>CURRENT_TIMESTAMP))
$$;
REVOKE ALL ON FUNCTION orca_stock_storage_eligible(uuid) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN GRANT EXECUTE ON FUNCTION orca_stock_storage_eligible(uuid) TO app_user; END IF; END $$;
COMMIT;

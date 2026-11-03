BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE allocation_event_targets(event_id uuid NOT NULL REFERENCES outbox_events(id),order_id uuid NOT NULL,tenant_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(event_id,order_id),FOREIGN KEY(tenant_id,order_id) REFERENCES orders(tenant_id,id));
ALTER TABLE allocation_event_targets ENABLE ROW LEVEL SECURITY;
ALTER TABLE allocation_event_targets FORCE ROW LEVEL SECURITY;
CREATE TABLE pick_operations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid REFERENCES tenants(id),
 warehouse_id uuid NOT NULL REFERENCES warehouses(id), actor_id uuid NOT NULL REFERENCES platform_users(id),
 operation_key uuid NOT NULL, request_hash text NOT NULL CHECK(request_hash~'^[a-f0-9]{64}$'),
 kind text NOT NULL CHECK(kind IN ('WAVE','SCAN','SHORT','REPLACE')), result jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(warehouse_id,operation_key)
);
ALTER TABLE pick_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE pick_operations FORCE ROW LEVEL SECURITY;
CREATE FUNCTION orca_pick_actor(warehouse uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT current_setting('app.actor_scope',true)='PLATFORM'
 AND nullif(current_setting('app.current_tenant',true),'') IS NULL
 AND nullif(current_setting('app.seller_user',true),'') IS NULL
 AND warehouse=nullif(current_setting('app.warehouse',true),'')::uuid
 AND public.orca_warehouse_allowed(warehouse)
 AND ((current_setting('app.orca_action',true) IN ('execution.read','execution.create','execution.update')
       AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER','WAREHOUSE_STAFF']))
   OR (current_setting('app.orca_action',true)='inventory.update'
       AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER','WAREHOUSE_STAFF'])))
$$;
CREATE POLICY pick_operation_read ON pick_operations FOR SELECT USING(orca_pick_actor(warehouse_id));
CREATE POLICY orca_read_guard ON pick_operations AS RESTRICTIVE FOR SELECT USING(orca_pick_actor(warehouse_id));
CREATE POLICY orca_create_guard ON pick_operations AS RESTRICTIVE FOR INSERT WITH CHECK(orca_pick_actor(warehouse_id) AND actor_id=nullif(current_setting('app.platform_user',true),'')::uuid);
CREATE POLICY pick_operation_create ON pick_operations FOR INSERT WITH CHECK(
 orca_pick_actor(warehouse_id) AND actor_id=nullif(current_setting('app.platform_user',true),'')::uuid
 AND ((kind='WAVE' AND current_setting('app.orca_action',true)='execution.create' AND orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']))
 OR (kind IN ('SCAN','SHORT') AND current_setting('app.orca_action',true)='inventory.update' AND orca_has_platform_role(ARRAY['WAREHOUSE_STAFF']))
 OR (kind='REPLACE' AND current_setting('app.orca_action',true)='inventory.update' AND orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']))));
GRANT SELECT,INSERT ON pick_operations TO orca_worker_app;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN GRANT SELECT,INSERT ON pick_operations TO app_user; END IF; END $$;

CREATE FUNCTION orca_allocation_scope(seller uuid,warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT current_user IS NOT NULL AND session_user='orca_worker_app'
 AND current_setting('app.actor_scope',true)='SYSTEM'
 AND current_setting('app.system_job',true)='order_allocation'
 AND current_setting('app.orca_action',true)='inventory.update'
 AND nullif(current_setting('app.seller_user',true),'') IS NULL
 AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND EXISTS(SELECT 1 FROM public.orders o WHERE o.id::text=current_setting('app.job_id',true)
   AND o.tenant_id::text=current_setting('app.current_tenant',true)
   AND (seller IS NULL OR seller=o.tenant_id))
 AND (warehouse IS NULL OR EXISTS(SELECT 1 FROM public.warehouses w WHERE w.id=warehouse AND w.ownership_scope='PLATFORM'))
$$;
CREATE FUNCTION orca_allocation_seller_eligible(seller uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT public.orca_allocation_scope(seller,NULL) AND EXISTS(SELECT 1 FROM public.tenants t
 WHERE t.id=seller AND t.status='ACTIVE' AND t.deleted_at IS NULL AND t.service_status='ACTIVE'
 AND t.intake_hold_reason IS NULL AND t.current_contract_id IS NOT NULL)
$$;
-- Existing ALL policies and evidence triggers also call the central resource
-- function. Keep unrelated actors/jobs delegated to the exact previous policy.
DO $$ DECLARE definition text; BEGIN
 definition=pg_get_functiondef('public.orca_resource_allowed(text,uuid,uuid,text)'::regprocedure);
 EXECUTE replace(definition,'CREATE OR REPLACE FUNCTION public.orca_resource_allowed(','CREATE FUNCTION public.orca_resource_allowed_before_sprint5(');
END $$;
CREATE OR REPLACE FUNCTION orca_resource_allowed(resource text,seller uuid,warehouse uuid,operation text) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
BEGIN
 IF current_setting('app.system_job',true)='order_allocation' THEN
  RETURN public.orca_allocation_scope(seller,warehouse) AND (
   (resource IN ('orders','inventory','execution','bin_occupancy','outbox') AND operation IN ('read','create','update'))
   OR (resource IN ('warehouse','lot','catalog') AND operation IN ('read','update'))
   OR (resource='rule' AND operation='read'));
 END IF;
 RETURN public.orca_resource_allowed_before_sprint5(resource,seller,warehouse,operation);
END $$;
CREATE FUNCTION orca_allocation_warehouse_eligible(warehouse uuid,at_time timestamptz) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT public.orca_allocation_scope(NULL,warehouse) AND EXISTS(SELECT 1 FROM public.warehouses w
 WHERE w.id=warehouse AND w.status='ACTIVE' AND w.deleted_at IS NULL
 AND extract(isodow FROM at_time AT TIME ZONE w.time_zone)::integer=ANY(w.working_days)
 AND NOT ((at_time AT TIME ZONE w.time_zone)::date::text=ANY(w.closed_dates))
 AND NOT EXISTS(SELECT 1 FROM public.warehouse_blackouts b WHERE b.warehouse_id=w.id AND b.start_at<=at_time AND b.end_at>at_time)
 AND (SELECT count(*) FROM public.fulfillment_orders f WHERE f.warehouse_id=w.id AND f.status<>'CANCELLED'
   AND (f.created_at AT TIME ZONE w.time_zone)::date=(at_time AT TIME ZONE w.time_zone)::date)<w.daily_capacity)
$$;

-- Only the parent order bound by job_id can be read/written. Read-only reference
-- metadata is the minimum dependency of FEFO/routing; identity/credentials are absent.
DO $$ DECLARE r record;p record;scope text;qual text;checks text; BEGIN
 FOR r IN SELECT * FROM (VALUES
 ('orders','tenant_id','NULL::uuid','rw'),('order_items','tenant_id','NULL::uuid','r'),
 ('order_status_history','tenant_id','NULL::uuid','ra'),
 ('fulfillment_orders','tenant_id','warehouse_id','raw'),('fulfillment_order_items','tenant_id','warehouse_id','ra'),
 ('fulfillment_item_lots','tenant_id','warehouse_id','raw'),('inventory_reservations','tenant_id','warehouse_id','raw'),
 ('inventory_stocks','tenant_id','warehouse_id','rw'),('inventory_transactions','tenant_id','warehouse_id','ra'),
 ('inventory_operation_records','tenant_id','warehouse_id','ra'),('bin_occupancies','tenant_id','warehouse_id','raw'),
 ('bin_locations','NULL::uuid','warehouse_id','rw'),('warehouse_zones','NULL::uuid','warehouse_id','r'),
 ('warehouses','NULL::uuid','id','r'),('warehouse_blackouts','tenant_id','warehouse_id','r'),
 ('product_lots','tenant_id','NULL::uuid','r'),('products','tenant_id','NULL::uuid','r'),
 ('routing_rules','tenant_id','warehouse_id','r'),('routing_rule_versions','tenant_id','NULL::uuid','r'),
 ('dispatch_decisions','tenant_id','warehouse_id','ra'),('outbox_events','tenant_id','warehouse_id','raw')
 ) AS t(table_name,seller_column,warehouse_column,commands) LOOP
  scope=format('public.orca_allocation_scope(%s,%s)',r.seller_column,r.warehouse_column);
  IF r.table_name='orders' THEN scope=scope||' AND id::text=current_setting(''app.job_id'',true)'; END IF;
  IF r.table_name='order_items' THEN scope=scope||' AND order_id::text=current_setting(''app.job_id'',true)'; END IF;
  IF r.table_name='order_status_history' THEN scope=scope||' AND order_id::text=current_setting(''app.job_id'',true)'; END IF;
  IF r.table_name='fulfillment_orders' THEN scope=scope||' AND parent_order_id::text=current_setting(''app.job_id'',true)'; END IF;
  IF r.table_name='fulfillment_order_items' THEN scope=scope||' AND EXISTS(SELECT 1 FROM fulfillment_orders f WHERE f.id=fulfillment_order_id AND f.parent_order_id::text=current_setting(''app.job_id'',true))'; END IF;
  FOR p IN SELECT polname,polcmd,pg_get_expr(polqual,polrelid) qual,pg_get_expr(polwithcheck,polrelid) check_qual FROM pg_policy WHERE polrelid=r.table_name::regclass LOOP
   IF strpos(r.commands,p.polcmd::text)=0 THEN CONTINUE; END IF;
   qual=format('CASE WHEN current_setting(''app.system_job'',true)=''order_allocation'' THEN (%s) ELSE (%s) END',scope,coalesce(p.qual,'false'));
   checks=format('CASE WHEN current_setting(''app.system_job'',true)=''order_allocation'' THEN (%s) ELSE (%s) END',scope,coalesce(p.check_qual,p.qual,'false'));
   IF p.polcmd='r' THEN EXECUTE format('ALTER POLICY %I ON %I USING (%s)',p.polname,r.table_name,qual);
   ELSIF p.polcmd='a' THEN EXECUTE format('ALTER POLICY %I ON %I WITH CHECK (%s)',p.polname,r.table_name,checks);
   ELSE EXECUTE format('ALTER POLICY %I ON %I USING (%s) WITH CHECK (%s)',p.polname,r.table_name,qual,checks); END IF;
  END LOOP;
 END LOOP;
END $$;
GRANT SELECT ON orders,order_items,order_status_history,fulfillment_orders,fulfillment_order_items,fulfillment_item_lots,inventory_reservations,
 inventory_stocks,inventory_transactions,inventory_operation_records,bin_occupancies,bin_locations,warehouse_zones,warehouses,warehouse_blackouts,
 product_lots,products,routing_rules,routing_rule_versions,dispatch_decisions,outbox_events TO orca_worker_app;
GRANT INSERT ON fulfillment_orders,fulfillment_order_items,fulfillment_item_lots,inventory_reservations,inventory_transactions,inventory_operation_records,
 bin_occupancies,dispatch_decisions,order_status_history,outbox_events TO orca_worker_app;
GRANT UPDATE(status,hold_reason,backorder_since,version,updated_at) ON orders TO orca_worker_app;
GRANT UPDATE(status,pick_assigned_at,picked_at,version,updated_at) ON fulfillment_orders TO orca_worker_app;
GRANT UPDATE(pick_wave_id,picked_qty,version,updated_at) ON fulfillment_item_lots TO orca_worker_app;

-- Worker discovery exposes only order IDs tied to a committed stock event or validated order.
CREATE FUNCTION orca_allocation_events() RETURNS TABLE(id uuid,tenant_id uuid,order_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT e.id,e.tenant_id,o.id FROM public.outbox_events e JOIN public.orders o ON o.tenant_id=e.tenant_id
 WHERE session_user='orca_worker_app' AND current_setting('app.actor_scope',true)='SYSTEM'
 AND current_setting('app.system_job',true)='allocation_relay' AND current_setting('app.orca_action',true)='outbox.read'
 AND nullif(current_setting('app.seller_user',true),'') IS NULL AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND e.status='PENDING' AND e.available_at<=now()
 AND NOT EXISTS(SELECT 1 FROM public.allocation_event_targets sent WHERE sent.event_id=e.id AND sent.order_id=o.id)
 AND ((e.type='order.validated' AND e.aggregate_id=o.id AND o.status='VALIDATED')
 OR (e.type IN ('inventory.move_committed','inventory.return_in_committed') AND o.status='BACKORDER'
   AND EXISTS(SELECT 1 FROM public.order_items i JOIN public.inventory_stocks s ON s.product_id=i.product_id AND s.tenant_id=i.tenant_id
     WHERE i.order_id=o.id AND s.stock_state='SELLABLE' AND s.available_qty>0 AND e.payload->'stockIds' ? s.id::text)))
 ORDER BY o.created_at,o.id,e.created_at,e.id LIMIT 100
$$;
CREATE FUNCTION orca_allocation_ack(event_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'SYSTEM'
 OR current_setting('app.system_job',true) IS DISTINCT FROM 'allocation_relay' OR current_setting('app.orca_action',true) IS DISTINCT FROM 'outbox.read'
 THEN RAISE EXCEPTION 'Invalid allocation relay' USING ERRCODE='42501'; END IF;
 -- Only acknowledge when every affected parent was enqueued: relay calls this once per full event batch.
 UPDATE public.outbox_events SET status='PUBLISHED',published_at=now(),updated_at=now()
 WHERE id=event_id AND type IN ('order.validated','inventory.move_committed','inventory.return_in_committed') AND status='PENDING';
END $$;
CREATE FUNCTION orca_allocation_target_sent(event_ref uuid,parent_ref uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'SYSTEM'
 OR current_setting('app.system_job',true) IS DISTINCT FROM 'allocation_relay' OR current_setting('app.orca_action',true) IS DISTINCT FROM 'outbox.read'
 THEN RAISE EXCEPTION 'Invalid target relay context' USING ERRCODE='42501'; END IF;
 INSERT INTO public.allocation_event_targets(event_id,order_id,tenant_id)
 SELECT e.id,o.id,o.tenant_id FROM public.outbox_events e JOIN public.orders o ON o.tenant_id=e.tenant_id
 WHERE e.id=event_ref AND o.id=parent_ref AND e.type IN ('order.validated','inventory.move_committed','inventory.return_in_committed')
 ON CONFLICT DO NOTHING;
END $$;

CREATE FUNCTION orca_backorder_reminders(max_days integer DEFAULT 7) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE affected integer;
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'SYSTEM'
 OR current_setting('app.system_job',true) IS DISTINCT FROM 'allocation_relay' OR current_setting('app.orca_action',true) IS DISTINCT FROM 'outbox.read'
 THEN RAISE EXCEPTION 'Invalid reminder context' USING ERRCODE='42501'; END IF;
 IF max_days<1 OR max_days>365 OR max_days IS NULL THEN RAISE EXCEPTION 'Invalid reminder interval' USING ERRCODE='22023'; END IF;
 INSERT INTO public.outbox_events(id,tenant_id,owner_scope,aggregate_type,aggregate_id,type,payload,updated_at)
 SELECT md5(o.id::text||':backorder-reminder:'||o.backorder_since::text)::uuid,o.tenant_id,'TENANT','order',o.id,'order.backorder_reminder',
 jsonb_build_object('version',1,'orderId',o.id,'tenantId',o.tenant_id,'reason','WAIT_OR_REQUEST_CANCELLATION'),now()
 FROM public.orders o WHERE o.status='BACKORDER' AND o.backorder_since<=now()-make_interval(days=>max_days)
 ON CONFLICT(id) DO NOTHING;
 GET DIAGNOSTICS affected=ROW_COUNT; RETURN affected;
END $$;
REVOKE ALL ON FUNCTION orca_allocation_events(),orca_allocation_ack(uuid),orca_backorder_reminders(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_allocation_events(),orca_allocation_ack(uuid),orca_backorder_reminders(integer) TO orca_worker_app;
REVOKE ALL ON FUNCTION orca_allocation_target_sent(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_allocation_target_sent(uuid,uuid) TO orca_worker_app;
REVOKE ALL ON FUNCTION orca_allocation_scope(uuid,uuid),orca_allocation_seller_eligible(uuid),orca_allocation_warehouse_eligible(uuid,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_allocation_scope(uuid,uuid),orca_allocation_seller_eligible(uuid),orca_allocation_warehouse_eligible(uuid,timestamptz) TO orca_worker_app;
-- Row policies evaluate this boolean for every actor; non-worker sessions always get false.
GRANT EXECUTE ON FUNCTION orca_allocation_scope(uuid,uuid) TO PUBLIC;
COMMIT;

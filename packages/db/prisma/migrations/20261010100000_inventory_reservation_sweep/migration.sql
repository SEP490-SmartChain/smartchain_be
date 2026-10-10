-- SS-1123: separate worker login; exact reservation -> seller/warehouse scope.
BEGIN;
SET LOCAL lock_timeout='3s';
CREATE FUNCTION orca_reservation_sweep_scope(seller uuid, warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT session_user='orca_worker_app'
  AND current_setting('app.actor_scope',true)='SYSTEM'
  AND current_setting('app.system_job',true)='reservation_sweep'
  AND current_setting('app.orca_action',true)='inventory.update'
  AND nullif(current_setting('app.seller_user',true),'') IS NULL
  AND nullif(current_setting('app.platform_user',true),'') IS NULL
  AND EXISTS(SELECT 1 FROM public.inventory_reservations r
    WHERE r.id::text=current_setting('app.job_id',true)
    AND r.tenant_id::text=current_setting('app.current_tenant',true)
    AND (seller IS NULL OR r.tenant_id=seller)
    AND (warehouse IS NULL OR r.warehouse_id=warehouse))
$$;
REVOKE ALL ON FUNCTION orca_reservation_sweep_scope(uuid,uuid) FROM PUBLIC;
-- PostgreSQL checks expression privileges even on the normal CASE branch. Any DB role
-- may evaluate this boolean predicate; session_user makes it false outside the worker login.
GRANT EXECUTE ON FUNCTION orca_reservation_sweep_scope(uuid,uuid) TO PUBLIC;

-- Keep every existing policy intact for other callers. A dedicated CASE prevents the
-- legacy SYSTEM deny/raise from being evaluated for this explicitly scoped job.
DO $$ DECLARE row record; p record; scope text; expr text; check_expr text; discovery text; BEGIN
 FOR row IN SELECT * FROM (VALUES
  ('inventory_stocks','tenant_id','warehouse_id','rw'),
  ('inventory_reservations','tenant_id','warehouse_id','rw'),
  ('inventory_transactions','tenant_id','warehouse_id','ra'),
  ('inventory_operation_records','tenant_id','warehouse_id','ra'),
  ('outbox_events','tenant_id','warehouse_id','a'),
  ('bin_locations','NULL::uuid','warehouse_id','rw'),
  ('warehouse_zones','NULL::uuid','warehouse_id','r'),
  ('warehouses','NULL::uuid','id','r'),
  ('product_lots','tenant_id','NULL::uuid','r'),
  ('bin_occupancies','tenant_id','warehouse_id','rwa'),
  ('fulfillment_item_lots','tenant_id','warehouse_id','r'),
  ('fulfillment_order_items','tenant_id','warehouse_id','r')
 ) AS list(table_name,seller_column,warehouse_column,commands) LOOP
  scope=format('public.orca_reservation_sweep_scope(%s,%s)',row.seller_column,row.warehouse_column);
  FOR p IN SELECT polname,polcmd,pg_get_expr(polqual,polrelid) AS qual,
    pg_get_expr(polwithcheck,polrelid) AS check_qual FROM pg_policy WHERE polrelid=row.table_name::regclass LOOP
   IF strpos(row.commands,p.polcmd::text)=0 THEN CONTINUE; END IF;
   discovery='false';
   IF row.table_name='inventory_reservations' AND p.polcmd='r' THEN
    discovery='(session_user=''orca_worker_app'' AND current_setting(''app.actor_scope'',true)=''SYSTEM'' AND current_setting(''app.orca_action'',true)=''inventory.read'' AND nullif(current_setting(''app.job_id'',true),'''') IS NULL AND nullif(current_setting(''app.current_tenant'',true),'''') IS NULL AND nullif(current_setting(''app.seller_user'',true),'''') IS NULL AND nullif(current_setting(''app.platform_user'',true),'''') IS NULL AND status=''ACTIVE'' AND assigned_at IS NULL AND consumed_qty=0 AND expires_at<=CURRENT_TIMESTAMP AND stock_id IS NOT NULL)';
   END IF;
   expr=format('CASE WHEN current_setting(''app.system_job'',true)=''reservation_sweep'' THEN (%s OR %s) ELSE (%s) END',scope,discovery,coalesce(p.qual,'false'));
   check_expr=format('CASE WHEN current_setting(''app.system_job'',true)=''reservation_sweep'' THEN %s ELSE (%s) END',scope,coalesce(p.check_qual,p.qual,'false'));
   IF p.polcmd='r' THEN
    EXECUTE format('ALTER POLICY %I ON %I USING (%s)',p.polname,row.table_name,expr);
   ELSIF p.polcmd='a' THEN
    EXECUTE format('ALTER POLICY %I ON %I WITH CHECK (%s)',p.polname,row.table_name,check_expr);
   ELSE
    EXECUTE format('ALTER POLICY %I ON %I USING (%s) WITH CHECK (%s)',p.polname,row.table_name,expr,check_expr);
   END IF;
  END LOOP;
 END LOOP;
END $$;

-- Locks of layout/occupancy are dependencies, not permission to edit them. Worker may
-- only reduce this reservation's held units; physical quantity/provenance remain unchanged.
CREATE FUNCTION orca_reservation_sweep_write_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target public.inventory_reservations;
BEGIN
 IF current_setting('app.system_job',true) IS DISTINCT FROM 'reservation_sweep' THEN RETURN NEW; END IF;
 SELECT * INTO target FROM public.inventory_reservations WHERE id::text=current_setting('app.job_id',true);
 IF NOT public.orca_reservation_sweep_scope(target.tenant_id,target.warehouse_id) THEN
  RAISE EXCEPTION 'Invalid reservation sweep scope' USING ERRCODE='42501';
 END IF;
 IF TG_TABLE_NAME='inventory_stocks' THEN
  IF target.status='ACTIVE' AND target.assigned_at IS NULL AND target.consumed_qty=0 AND target.expires_at<=CURRENT_TIMESTAMP
   AND NEW.id=target.stock_id AND NEW.reserved_qty=OLD.reserved_qty-target.qty
   AND (to_jsonb(NEW)-ARRAY['reserved_qty','available_qty','version','updated_at'])=(to_jsonb(OLD)-ARRAY['reserved_qty','available_qty','version','updated_at']) THEN RETURN NEW; END IF;
 ELSIF TG_TABLE_NAME='inventory_reservations' THEN
  IF NEW.id=target.id AND OLD.status='ACTIVE' AND OLD.assigned_at IS NULL AND OLD.consumed_qty=0
   AND OLD.expires_at<=CURRENT_TIMESTAMP AND NEW.status='EXPIRED'
   AND (to_jsonb(NEW)-ARRAY['status','version','updated_at'])=(to_jsonb(OLD)-ARRAY['status','version','updated_at']) THEN RETURN NEW; END IF;
 ELSIF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW;
 END IF;
 RAISE EXCEPTION 'Reservation sweep cannot alter unrelated fields' USING ERRCODE='42501';
END $$;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['inventory_stocks','inventory_reservations','bin_locations','bin_occupancies'] LOOP
  EXECUTE format('CREATE TRIGGER orca_reservation_sweep_write_guard BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION orca_reservation_sweep_write_guard()',t);
 END LOOP;
END $$;
CREATE FUNCTION orca_reservation_sweep_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target public.inventory_reservations;
BEGIN
 IF current_setting('app.system_job',true) IS DISTINCT FROM 'reservation_sweep' THEN RETURN NEW; END IF;
 SELECT * INTO target FROM public.inventory_reservations WHERE id::text=current_setting('app.job_id',true);
 IF target.status IS DISTINCT FROM 'EXPIRED' OR NOT public.orca_reservation_sweep_scope(target.tenant_id,target.warehouse_id) THEN
  RAISE EXCEPTION 'Sweep evidence requires this expired reservation' USING ERRCODE='42501';
 END IF;
 IF TG_TABLE_NAME='inventory_transactions' THEN
  IF NEW.type='RELEASE' AND NEW.ref_type='inventory_reservation' AND NEW.ref_id=target.id
   AND NEW.stock_id=target.stock_id AND NEW.on_hand_delta=0 AND NEW.reserved_delta=-target.qty
   AND NEW.actor_scope='SYSTEM' AND NEW.system_reference=target.id::text THEN RETURN NEW; END IF;
 ELSIF TG_TABLE_NAME='inventory_operation_records' THEN
  IF NEW.operation_key='ttl:'||target.id::text THEN RETURN NEW; END IF;
 ELSIF TG_TABLE_NAME='outbox_events' THEN
  IF NEW.type='inventory.release_committed' AND NEW.aggregate_type='inventory' AND NEW.aggregate_id=target.warehouse_id
   AND NEW.owner_scope='TENANT' THEN RETURN NEW; END IF;
 END IF;
 RAISE EXCEPTION 'Sweep cannot create unrelated evidence' USING ERRCODE='42501';
END $$;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['inventory_transactions','inventory_operation_records','outbox_events'] LOOP
  EXECUTE format('CREATE TRIGGER orca_reservation_sweep_insert_guard BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION orca_reservation_sweep_insert_guard()',t);
 END LOOP;
END $$;
GRANT SELECT ON inventory_reservations,inventory_stocks,inventory_transactions,inventory_operation_records,
 bin_locations,warehouse_zones,warehouses,product_lots,bin_occupancies,fulfillment_item_lots,fulfillment_order_items TO orca_worker_app;
GRANT UPDATE ON inventory_reservations,inventory_stocks,bin_locations,bin_occupancies TO orca_worker_app;
GRANT INSERT ON inventory_transactions,inventory_operation_records,bin_occupancies,outbox_events TO orca_worker_app;
COMMIT;

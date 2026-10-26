BEGIN;
SET LOCAL lock_timeout='5s';
CREATE FUNCTION orca_stock_pickable(stock uuid,seller uuid,warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT (public.orca_allocation_scope(seller,warehouse) OR
  (current_setting('app.actor_scope',true)='PLATFORM' AND current_setting('app.orca_action',true)='inventory.update'
   AND warehouse=nullif(current_setting('app.warehouse',true),'')::uuid AND public.orca_warehouse_allowed(warehouse)
   AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER','WAREHOUSE_STAFF'])))
 AND EXISTS(SELECT 1 FROM public.inventory_stocks s WHERE s.id=stock AND s.tenant_id=seller AND s.warehouse_id=warehouse)
 AND NOT EXISTS(SELECT 1 FROM public.cycle_count_lines line JOIN public.cycle_counts c ON c.id=line.cycle_count_id
  WHERE line.stock_id=stock AND line.tenant_id=seller AND line.warehouse_id=warehouse AND c.status<>'POSTED' AND c.movement_cutoff_ref LIKE 'pick-short:%')
$$;
-- Extend existing row guards only for the explicit pick dependency tables.
DO $$ DECLARE r record;p record;expr text;qual text;checks text; BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('pick_waves','warehouse_id','raw'),('pick_confirmations','warehouse_id','ra'),
  ('fulfillment_orders','warehouse_id','rw'),('fulfillment_order_items','warehouse_id','r'),
  ('fulfillment_item_lots','warehouse_id','rw'),('inventory_reservations','warehouse_id','rw'),
  ('cycle_counts','warehouse_id','ra'),('cycle_count_lines','warehouse_id','ra'),
  ('operational_exceptions','warehouse_id','raw'),('outbox_events','warehouse_id','a')
 ) AS t(table_name,warehouse_column,commands) LOOP
  expr=format('public.orca_pick_actor(%s)',r.warehouse_column);
  IF r.table_name IN ('cycle_counts','cycle_count_lines') THEN expr=expr||' AND current_setting(''app.orca_action'',true)=''inventory.update'' AND public.orca_has_platform_role(ARRAY[''WAREHOUSE_STAFF''])'; END IF;
  FOR p IN SELECT polname,polcmd,pg_get_expr(polqual,polrelid) qual,pg_get_expr(polwithcheck,polrelid) check_qual FROM pg_policy WHERE polrelid=r.table_name::regclass LOOP
   IF strpos(r.commands,p.polcmd::text)=0 THEN CONTINUE; END IF;
   qual=format('(%s) OR (%s)',coalesce(p.qual,'false'),expr);
   checks=format('(%s) OR (%s)',coalesce(p.check_qual,p.qual,'false'),expr);
   IF p.polcmd='r' THEN EXECUTE format('ALTER POLICY %I ON %I USING (%s)',p.polname,r.table_name,qual);
   ELSIF p.polcmd='a' THEN EXECUTE format('ALTER POLICY %I ON %I WITH CHECK (%s)',p.polname,r.table_name,checks);
   ELSE EXECUTE format('ALTER POLICY %I ON %I USING (%s) WITH CHECK (%s)',p.polname,r.table_name,qual,checks); END IF;
  END LOOP;
 END LOOP;
END $$;
-- Product metadata is read-only reference data, limited to allocated work in this warehouse.
CREATE FUNCTION orca_pick_product(seller uuid,product uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT public.orca_pick_actor(nullif(current_setting('app.warehouse',true),'')::uuid)
 AND EXISTS(SELECT 1 FROM public.fulfillment_item_lots l WHERE l.tenant_id=seller AND l.product_id=product
 AND l.warehouse_id=nullif(current_setting('app.warehouse',true),'')::uuid)
$$;
-- Products intentionally retain legacy ALL policies. SELECT FOR SHARE also
-- needs an UPDATE USING policy; the existing inventory metadata trigger rejects
-- every actual product edit under inventory.update.
CREATE POLICY orca_pick_product_lock ON products FOR UPDATE
 USING(current_setting('app.orca_action',true)='inventory.update' AND public.orca_pick_product(tenant_id,id))
 WITH CHECK(current_setting('app.orca_action',true)='inventory.update' AND public.orca_pick_product(tenant_id,id));
DO $$ DECLARE p record;expr text; BEGIN
 FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) qual FROM pg_policy WHERE polrelid='products'::regclass AND polcmd IN ('r','w') LOOP
  expr=format('(%s) OR public.orca_pick_product(tenant_id,id)',coalesce(p.qual,'false'));
  EXECUTE format('ALTER POLICY %I ON products USING (%s)',p.polname,expr);
 END LOOP;
END $$;
DO $$ DECLARE p record;expr text; BEGIN
 FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) qual FROM pg_policy WHERE polrelid='product_lots'::regclass AND polcmd IN ('r','w') LOOP
  expr=format('(%s) OR public.orca_pick_product(tenant_id,product_id)',coalesce(p.qual,'false'));
  EXECUTE format('ALTER POLICY %I ON product_lots USING (%s)',p.polname,expr);
 END LOOP;
END $$;

-- A completed parent's metering intent is independent of the number of parcels.
-- The billing worker alone calls BillingFacade.record; this function returns no money/PII.
CREATE FUNCTION orca_pick_billing_intent(parcel uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE own public.fulfillment_orders;parent public.orders;contract uuid;
BEGIN
 SELECT * INTO own FROM public.fulfillment_orders WHERE id=parcel;
 IF own.id IS NULL OR NOT public.orca_pick_actor(own.warehouse_id)
 OR current_setting('app.orca_action',true) IS DISTINCT FROM 'inventory.update'
 OR NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF'])
 OR NOT EXISTS(SELECT 1 FROM public.fulfillment_order_items i JOIN public.fulfillment_item_lots l ON l.fulfillment_item_id=i.id
  JOIN public.pick_waves w ON w.id=l.pick_wave_id WHERE i.fulfillment_order_id=own.id
  AND w.assigned_to_platform_user_id=nullif(current_setting('app.platform_user',true),'')::uuid)
 THEN RAISE EXCEPTION 'Assigned picker completion is required' USING ERRCODE='42501'; END IF;
 SELECT * INTO parent FROM public.orders WHERE id=own.parent_order_id FOR UPDATE;
 IF EXISTS(SELECT 1 FROM public.fulfillment_orders f WHERE f.parent_order_id=parent.id AND f.status::text NOT IN ('PICKED','PACKED','PACKED_AWAITING_LABEL','LABEL_CREATED','HANDED_OVER','DISPATCHED','IN_TRANSIT','DELIVERED'))
 THEN RETURN; END IF;
 SELECT current_contract_id INTO contract FROM public.tenants WHERE id=parent.tenant_id;
 IF contract IS NULL THEN RAISE EXCEPTION 'Completed service requires a contract' USING ERRCODE='23514'; END IF;
 INSERT INTO public.outbox_events(id,tenant_id,owner_scope,aggregate_type,aggregate_id,type,payload,updated_at)
 VALUES(md5(parent.id::text||':pick-pack-completed')::uuid,parent.tenant_id,'TENANT','order',parent.id,'order.pick_completed',
 jsonb_build_object('tenantId',parent.tenant_id,'type','PICK_PACK_ORDER','qty','1','refType','ORDER','refId',parent.id,'contractId',contract,'orderKind',parent.kind,'eventAt',to_char(transaction_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),clock_timestamp())
 ON CONFLICT(id) DO NOTHING;
END $$;
REVOKE ALL ON FUNCTION orca_pick_billing_intent(uuid) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN GRANT EXECUTE ON FUNCTION orca_pick_billing_intent(uuid) TO app_user; END IF; END $$;
-- Worker allocation also needs metadata locks for the FEFO product/lot recheck.
DO $$ DECLARE t text;p record;expr text; BEGIN
 FOREACH t IN ARRAY ARRAY['products','product_lots'] LOOP
  FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) qual,pg_get_expr(polwithcheck,polrelid) checks FROM pg_policy WHERE polrelid=t::regclass AND polcmd='w' LOOP
   expr=format('CASE WHEN current_setting(''app.system_job'',true)=''order_allocation'' THEN public.orca_allocation_scope(tenant_id,NULL) ELSE (%s) END',coalesce(p.qual,'false'));
   EXECUTE format('ALTER POLICY %I ON %I USING (%s) WITH CHECK (%s)',p.polname,t,expr,expr);
  END LOOP;
 END LOOP;
END $$;
GRANT UPDATE(id) ON products,product_lots TO orca_worker_app;
COMMIT;

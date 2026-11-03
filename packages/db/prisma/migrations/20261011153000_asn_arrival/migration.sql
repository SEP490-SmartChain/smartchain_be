BEGIN;
SET LOCAL lock_timeout='3s';

-- UC-37 grants only arrival, not seller ASN edits or Manager QC decisions.
CREATE FUNCTION orca_asn_arrival_allowed(warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT current_setting('app.actor_scope',true)='PLATFORM'
  AND current_setting('app.orca_action',true)='asn_arrival.create'
  AND nullif(current_setting('app.seller_user',true),'') IS NULL
  AND warehouse=nullif(current_setting('app.warehouse',true),'')::uuid
  AND public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF'])
  AND public.orca_warehouse_allowed(warehouse);
$$;

DO $$ DECLARE p record; t text; predicate text; read_predicate text; BEGIN
 FOREACH t IN ARRAY ARRAY['inbound_shipments','inbound_receipts','outbox_events'] LOOP
  read_predicate='public.orca_asn_arrival_allowed(warehouse_id)';
  IF t='inbound_shipments' THEN read_predicate=read_predicate||' AND status<>''DRAFT'''; END IF;
  IF t='outbox_events' THEN read_predicate=read_predicate||' AND type=''asn.arrived'' AND aggregate_type=''asn'''; END IF;
  FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) AS expression FROM pg_policy WHERE polrelid=t::regclass AND polcmd='r' LOOP
   EXECUTE format('ALTER POLICY %I ON %I USING ((%s) OR (%s))',p.polname,t,p.expression,read_predicate);
  END LOOP;
 END LOOP;
 FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) AS expression,pg_get_expr(polwithcheck,polrelid) AS checked FROM pg_policy WHERE polrelid='inbound_shipments'::regclass AND polcmd='w' LOOP
  EXECUTE format('ALTER POLICY %I ON inbound_shipments USING ((%s) OR public.orca_asn_arrival_allowed(warehouse_id)) WITH CHECK ((%s) OR public.orca_asn_arrival_allowed(warehouse_id))',p.polname,p.expression,p.checked);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['inbound_receipts','outbox_events'] LOOP
  predicate='public.orca_asn_arrival_allowed(warehouse_id)';
  IF t='outbox_events' THEN predicate=predicate||' AND type=''asn.arrived'' AND aggregate_type=''asn'' AND owner_scope=''TENANT'' AND EXISTS (SELECT 1 FROM inbound_shipments s WHERE s.id=aggregate_id AND s.tenant_id=outbox_events.tenant_id AND s.warehouse_id=outbox_events.warehouse_id AND s.status=''ARRIVED'')'; END IF;
  FOR p IN SELECT polname,pg_get_expr(polwithcheck,polrelid) AS checked FROM pg_policy WHERE polrelid=t::regclass AND polcmd='a' LOOP
   EXECUTE format('ALTER POLICY %I ON %I WITH CHECK ((%s) OR (%s))',p.polname,t,p.checked,predicate);
  END LOOP;
 END LOOP;
END $$;

CREATE FUNCTION orca_asn_arrival_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE shipment public.inbound_shipments; actor uuid:=nullif(current_setting('app.platform_user',true),'')::uuid;
BEGIN
 IF current_setting('app.orca_action',true) IS DISTINCT FROM 'asn_arrival.create' THEN RETURN NEW; END IF;
 IF NOT public.orca_asn_arrival_allowed(NEW.warehouse_id) THEN RAISE EXCEPTION 'Assigned Staff arrival required' USING ERRCODE='42501'; END IF;
 IF TG_TABLE_NAME='inbound_shipments' THEN
  IF TG_OP<>'UPDATE' OR OLD.status<>'SUBMITTED' OR NEW.status<>'ARRIVED' OR OLD.arrived_at IS NOT NULL OR NEW.arrived_at IS NULL OR NEW.version<>OLD.version+1
   OR (to_jsonb(NEW)-ARRAY['status','arrived_at','version','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','arrived_at','version','updated_at']) THEN
   RAISE EXCEPTION 'Arrival may only transition SUBMITTED to ARRIVED' USING ERRCODE='23514';
  END IF;
 ELSE
  SELECT * INTO shipment FROM public.inbound_shipments WHERE id=NEW.inbound_shipment_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
  IF TG_OP<>'INSERT' OR shipment.status IS DISTINCT FROM 'ARRIVED' OR NEW.status<>'RECEIVING' OR NEW.completed_at IS NOT NULL OR NEW.version<>1
   OR NEW.received_by_platform_user_id IS DISTINCT FROM actor OR NEW.started_at IS DISTINCT FROM shipment.arrived_at
   OR NEW.operation_key IS DISTINCT FROM 'asn-arrival:'||NEW.inbound_shipment_id::text THEN
   RAISE EXCEPTION 'Arrival receipt must reference current physical arrival' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_asn_arrival_guard BEFORE INSERT OR UPDATE ON inbound_shipments FOR EACH ROW EXECUTE FUNCTION orca_asn_arrival_guard();
CREATE TRIGGER orca_asn_arrival_receipt_guard BEFORE INSERT OR UPDATE ON inbound_receipts FOR EACH ROW EXECUTE FUNCTION orca_asn_arrival_guard();
COMMIT;

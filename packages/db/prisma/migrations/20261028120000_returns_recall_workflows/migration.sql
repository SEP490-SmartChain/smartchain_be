BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE return_orders ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK(version>0), ADD COLUMN reason text, ADD COLUMN pickup_address jsonb;
ALTER TABLE return_lines ADD COLUMN evidence_metadata jsonb, ADD COLUMN review_reason text,
 ADD CONSTRAINT return_received_cap CHECK(received_qty<=requested_qty);
-- Existing external references are historical and not assumed unique. New workflow identities are namespaced.
CREATE UNIQUE INDEX return_workflow_source_key ON return_orders(tenant_id,external_return_ref)
 WHERE external_return_ref LIKE 'post:%' OR external_return_ref LIKE 'failed:%';
CREATE INDEX return_origin_cursor ON return_orders(origin_warehouse_id,id);
CREATE INDEX return_source_quantity ON return_lines(tenant_id,fulfillment_item_lot_id);
CREATE INDEX return_event_ingest_source ON outbox_events(created_at,id) WHERE type='shipment.returned' AND owner_scope='TENANT';

CREATE FUNCTION orca_p3_actor(seller uuid,warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT CASE WHEN current_setting('app.actor_scope',true)='TENANT' THEN
 seller=nullif(current_setting('app.current_tenant',true),'')::uuid AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
 AND current_setting('app.orca_action',true) IN ('returns.read','returns.create')
 ELSE current_setting('app.actor_scope',true)='PLATFORM' AND public.orca_warehouse_allowed(warehouse)
 AND (warehouse=nullif(current_setting('app.warehouse',true),'')::uuid OR current_setting('app.orca_action',true)='recall.update')
 AND CASE current_setting('app.orca_action',true)
 WHEN 'returns.read' THEN public.orca_has_platform_role(ARRAY['OPS_DISPATCHER','WAREHOUSE_MANAGER','WAREHOUSE_STAFF'])
 WHEN 'returns.create' THEN public.orca_has_platform_role(ARRAY['OPS_DISPATCHER'])
 WHEN 'returns.update' THEN public.orca_has_platform_role(ARRAY['OPS_DISPATCHER'])
 WHEN 'return_receipt.update' THEN public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF'])
 WHEN 'return_qc.update' THEN public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF'])
 WHEN 'return_review.update' THEN public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER'])
 WHEN 'inventory.update' THEN public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF'])
 WHEN 'trace.read' THEN public.orca_has_platform_role(ARRAY['OPS_DISPATCHER','WAREHOUSE_MANAGER'])
 WHEN 'recall.update' THEN public.orca_has_platform_role(ARRAY['OPS_DISPATCHER']) ELSE false END END
$$;
CREATE FUNCTION orca_p3_product(seller uuid,product uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT 1 FROM public.inventory_stocks s WHERE s.tenant_id=seller AND s.product_id=product AND public.orca_p3_actor(seller,s.warehouse_id))
 OR EXISTS(SELECT 1 FROM public.fulfillment_item_lots s WHERE s.tenant_id=seller AND s.product_id=product AND public.orca_p3_actor(seller,s.warehouse_id))
$$;
CREATE FUNCTION orca_recall_scope(lot uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT current_setting('app.actor_scope',true)='PLATFORM' AND current_setting('app.orca_action',true)='recall.update'
 AND public.orca_has_platform_role(ARRAY['OPS_DISPATCHER'])
 AND EXISTS(SELECT 1 FROM public.inventory_stocks s WHERE s.lot_id=lot AND s.warehouse_id=nullif(current_setting('app.warehouse',true),'')::uuid AND public.orca_p3_actor(s.tenant_id,s.warehouse_id))
 AND NOT EXISTS(SELECT 1 FROM (SELECT warehouse_id FROM public.inventory_stocks WHERE lot_id=lot UNION SELECT warehouse_id FROM public.fulfillment_item_lots WHERE lot_id=lot) w WHERE NOT public.orca_warehouse_allowed(w.warehouse_id))
$$;
DO $$ DECLARE r record;p record;e text;q text;c text; BEGIN
 FOR r IN SELECT * FROM (VALUES
 ('return_orders','tenant_id','origin_warehouse_id','raw'),('return_lines','tenant_id','warehouse_id','raw'),
 ('fulfillment_orders','tenant_id','warehouse_id','rw'),('fulfillment_order_items','tenant_id','warehouse_id','r'),
 ('fulfillment_item_lots','tenant_id','warehouse_id','raw'),('pick_confirmations','tenant_id','warehouse_id','r'),
 ('inventory_reservations','tenant_id','warehouse_id','raw'),('inventory_stocks','tenant_id','warehouse_id','rw'),
 ('inventory_transactions','tenant_id','warehouse_id','ra'),('inventory_operation_records','tenant_id','warehouse_id','ra'),
 ('shipments','tenant_id','warehouse_id','r'),('bin_locations','NULL','warehouse_id','rw'),
 ('warehouse_zones','NULL','warehouse_id','r'),('warehouses','NULL','id','rw'),('bin_occupancies','tenant_id','warehouse_id','raw'),
 ('operational_exceptions','tenant_id','warehouse_id','ra'),('outbox_events','tenant_id','warehouse_id','a')
 ) AS t(tab,seller,wh,commands) LOOP
  e=format('public.orca_p3_actor(%s,%s)',r.seller,r.wh);
  IF r.tab IN ('inventory_reservations','inventory_stocks','inventory_transactions','operational_exceptions') THEN
   IF r.tab='inventory_transactions' THEN e=e||' AND current_setting(''app.orca_action'',true) IN (''recall.update'',''inventory.update'',''trace.read'',''returns.create'',''returns.read'')';
   ELSIF r.tab='operational_exceptions' THEN e=e||' AND current_setting(''app.orca_action'',true)=''recall.update'''; END IF;
  END IF;
  IF r.tab='inventory_operation_records' THEN e=e||' AND operation_key LIKE ''workflow:%'''; END IF;
  FOR p IN SELECT polname,polcmd,pg_get_expr(polqual,polrelid) qual,pg_get_expr(polwithcheck,polrelid) checks FROM pg_policy WHERE polrelid=r.tab::regclass LOOP
   IF strpos(r.commands,p.polcmd::text)=0 AND p.polcmd<>'*' THEN CONTINUE; END IF;
   c=e;
   IF p.polcmd<>'r' AND r.tab IN ('inventory_reservations','inventory_stocks','inventory_transactions','fulfillment_item_lots','operational_exceptions') THEN
    c=c||' AND current_setting(''app.orca_action'',true) IN (''recall.update'',''inventory.update'')';
   END IF;
   q=format('(%s) OR (%s)',coalesce(p.qual,'false'),c); c=format('(%s) OR (%s)',coalesce(p.checks,p.qual,'false'),c);
   IF p.polcmd='r' THEN EXECUTE format('ALTER POLICY %I ON %I USING (%s)',p.polname,r.tab,q);
   ELSIF p.polcmd='a' THEN EXECUTE format('ALTER POLICY %I ON %I WITH CHECK (%s)',p.polname,r.tab,c);
   ELSE EXECUTE format('ALTER POLICY %I ON %I USING (%s) WITH CHECK (%s)',p.polname,r.tab,q,c); END IF;
  END LOOP;
 END LOOP;
 FOR r IN SELECT * FROM (VALUES ('products','id'),('product_lots','product_id')) t(tab,product) LOOP
  FOR p IN SELECT polname,polcmd,pg_get_expr(polqual,polrelid) qual,pg_get_expr(polwithcheck,polrelid) checks FROM pg_policy WHERE polrelid=r.tab::regclass AND polcmd IN ('r','w','*') LOOP
   e=format('public.orca_p3_product(tenant_id,%s)',r.product);
   q=format('(%s) OR (%s)',coalesce(p.qual,'false'),e);c=format('(%s) OR (%s)',coalesce(p.checks,p.qual,'false'),e);
   IF p.polcmd='r' THEN EXECUTE format('ALTER POLICY %I ON %I USING (%s)',p.polname,r.tab,q);
   ELSE EXECUTE format('ALTER POLICY %I ON %I USING (%s) WITH CHECK (%s)',p.polname,r.tab,q,c); END IF;
  END LOOP;
 END LOOP;
 -- Parent order access is an explicit read model and a lock dependency; never a P3 mutation.
 FOR p IN SELECT polname,polcmd,pg_get_expr(polqual,polrelid) qual,pg_get_expr(polwithcheck,polrelid) checks FROM pg_policy WHERE polrelid='orders'::regclass AND polcmd IN ('r','w','*') LOOP
  e='EXISTS(SELECT 1 FROM public.fulfillment_orders f WHERE f.parent_order_id=orders.id AND f.tenant_id=orders.tenant_id AND public.orca_p3_actor(f.tenant_id,f.warehouse_id))';
  q=format('(%s) OR (%s)',coalesce(p.qual,'false'),e);c=format('(%s) OR (%s)',coalesce(p.checks,p.qual,'false'),e);
  IF p.polcmd='r' THEN EXECUTE format('ALTER POLICY %I ON orders USING (%s)',p.polname,q); ELSE EXECUTE format('ALTER POLICY %I ON orders USING (%s) WITH CHECK (%s)',p.polname,q,c); END IF;
 END LOOP;
END $$;

CREATE FUNCTION orca_return_source_cap() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE picked integer; prior bigint; putback bigint; confirmed bigint;
BEGIN
 IF TG_OP='UPDATE' AND (NEW.tenant_id,NEW.return_order_id,NEW.fulfillment_item_lot_id,NEW.warehouse_id,NEW.requested_qty,NEW.operation_key) IS DISTINCT FROM (OLD.tenant_id,OLD.return_order_id,OLD.fulfillment_item_lot_id,OLD.warehouse_id,OLD.requested_qty,OLD.operation_key) THEN RAISE EXCEPTION 'Return source identity immutable' USING ERRCODE='23514'; END IF;
 SELECT picked_qty INTO picked FROM public.fulfillment_item_lots WHERE id=NEW.fulfillment_item_lot_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id FOR UPDATE;
 SELECT coalesce(sum(p.qty),0) INTO confirmed FROM public.pick_confirmations p WHERE p.fulfillment_item_lot_id=NEW.fulfillment_item_lot_id AND EXISTS(SELECT 1 FROM public.inventory_transactions t WHERE t.ref_type='pick_confirmation' AND t.ref_id=p.id AND t.type='PICK' AND t.on_hand_delta=-p.qty);
 SELECT coalesce(sum(requested_qty),0) INTO prior FROM public.return_lines WHERE tenant_id=NEW.tenant_id AND fulfillment_item_lot_id=NEW.fulfillment_item_lot_id AND id<>NEW.id;
 SELECT coalesce(sum(t.qty),0) INTO putback FROM public.putaway_tasks t JOIN public.pick_confirmations p ON p.id=t.pick_confirmation_id WHERE p.fulfillment_item_lot_id=NEW.fulfillment_item_lot_id AND t.task_kind='PUTBACK' AND t.status<>'CANCELLED';
 IF picked IS NULL OR prior+putback+NEW.requested_qty>least(picked,confirmed) OR NOT EXISTS(SELECT 1 FROM public.pick_confirmations p JOIN public.inventory_transactions t ON t.ref_id=p.id AND t.ref_type='pick_confirmation' AND t.type='PICK' AND t.on_hand_delta=-p.qty WHERE p.fulfillment_item_lot_id=NEW.fulfillment_item_lot_id) THEN
  RAISE EXCEPTION 'Return exceeds committed pick provenance' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER return_source_cap BEFORE INSERT OR UPDATE ON return_lines FOR EACH ROW EXECUTE FUNCTION orca_return_source_cap();

CREATE FUNCTION orca_p3_lifecycle_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE a text:=current_setting('app.orca_action',true); actor uuid:=nullif(current_setting('app.platform_user',true),'')::uuid; mutable text[];
BEGIN
 IF coalesce(current_setting('app.actor_scope',true),'')='' THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME IN ('orders','fulfillment_orders','products','warehouses','bin_locations','warehouse_zones') AND a IN ('returns.create','returns.update','return_receipt.update','return_qc.update','return_review.update','recall.update','trace.read') AND NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'P3 may only lock original order metadata' USING ERRCODE='42501'; END IF;
 IF TG_TABLE_NAME='product_lots' AND a IN ('returns.create','returns.update','return_receipt.update','return_qc.update','return_review.update','trace.read') AND NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'Return and trace actions may only lock original lot metadata' USING ERRCODE='42501'; END IF;
 IF TG_TABLE_NAME='product_lots' AND a='recall.update' AND NEW IS DISTINCT FROM OLD THEN
  IF NOT public.orca_recall_scope(OLD.id) OR NEW.status<>'RECALLED' OR OLD.status='RECALLED' OR NEW.version<>OLD.version+1 OR NEW.recalled_at IS NULL OR length(trim(NEW.recall_reason))<3 OR (to_jsonb(NEW)-ARRAY['status','recall_reason','recalled_at','version','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','recall_reason','recalled_at','version','updated_at']) THEN RAISE EXCEPTION 'Scoped recall transition required' USING ERRCODE='42501'; END IF;
 ELSIF TG_TABLE_NAME='inventory_stocks' AND a='recall.update' THEN
  IF (to_jsonb(NEW)-ARRAY['reserved_qty','available_qty','version','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['reserved_qty','available_qty','version','updated_at']) THEN RAISE EXCEPTION 'Recall may change holds only' USING ERRCODE='42501'; END IF;
 ELSIF TG_TABLE_NAME='return_orders' THEN
  IF TG_OP='INSERT' THEN
   IF NOT ((a='returns.create' AND public.orca_p3_actor(NEW.tenant_id,NEW.origin_warehouse_id) AND NEW.return_kind='POST_DELIVERY' AND NEW.status='REQUESTED' AND NEW.arrived_at IS NULL AND NEW.authorized_by_platform_user_id IS NULL AND NEW.pickup_address IS NOT NULL AND NEW.version=1 AND length(trim(NEW.reason))>=3 AND EXISTS(SELECT 1 FROM public.shipments s WHERE s.tenant_id=NEW.tenant_id AND s.fulfillment_order_id=NEW.fulfillment_order_id AND s.warehouse_id=NEW.origin_warehouse_id AND s.direction='OUTBOUND' AND s.delivered_at BETWEEN transaction_timestamp()-interval '7 days' AND transaction_timestamp()))
    OR (current_user IN ('postgres','orca_worker_app') AND current_setting('app.actor_scope',true)='SYSTEM' AND current_setting('app.system_job',true)='returns_ingest' AND NEW.return_kind='FAILED_DELIVERY' AND NEW.status='IN_TRANSIT' AND NEW.arrived_at IS NULL)) THEN RAISE EXCEPTION 'Return request authority required' USING ERRCODE='42501'; END IF;
  ELSE
   IF NEW.version<>OLD.version+1 THEN RAISE EXCEPTION 'Return version must advance' USING ERRCODE='23514'; END IF;
   mutable=ARRAY['version','updated_at'];
   IF a='returns.update' AND public.orca_has_platform_role(ARRAY['OPS_DISPATCHER']) AND OLD.status='REQUESTED' AND NEW.status='AUTHORIZED' AND NEW.authorized_by_platform_user_id=actor THEN mutable=mutable||ARRAY['status','authorized_by_platform_user_id'];
   ELSIF a='return_receipt.update' AND public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF']) AND OLD.status IN ('AUTHORIZED','IN_TRANSIT') AND OLD.arrived_at IS NULL AND NEW.status='ARRIVED' AND NEW.arrived_at IS NOT NULL AND NEW.inspection_due_at=NEW.arrived_at+interval '48 hours' THEN mutable=mutable||ARRAY['status','arrived_at','inspection_due_at'];
   ELSIF a='return_qc.update' AND public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF']) AND OLD.arrived_at IS NOT NULL AND NEW.status='REVIEW_PENDING' THEN mutable=mutable||ARRAY['status'];
   ELSIF a='return_review.update' AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) THEN NULL;
   ELSIF a='inventory.update' AND public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF']) AND NEW.status IN ('REVIEW_PENDING','COMPLETED') THEN
    IF NEW.status='COMPLETED' AND EXISTS(SELECT 1 FROM return_lines l WHERE l.return_order_id=NEW.id AND (l.received_qty=0 OR l.restocked_qty+l.quarantined_qty+l.disposed_qty<>l.received_qty)) THEN RAISE EXCEPTION 'All received lines must be physically posted' USING ERRCODE='23514'; END IF;
    mutable=mutable||ARRAY['status'];
   ELSE RAISE EXCEPTION 'Return lifecycle transition denied' USING ERRCODE='42501'; END IF;
   IF (to_jsonb(NEW)-mutable) IS DISTINCT FROM (to_jsonb(OLD)-mutable) THEN RAISE EXCEPTION 'Return source metadata immutable' USING ERRCODE='23514'; END IF;
  END IF;
 ELSIF TG_TABLE_NAME='return_lines' AND TG_OP='INSERT' THEN
  IF NEW.received_qty<>0 OR NEW.restocked_qty<>0 OR NEW.quarantined_qty<>0 OR NEW.disposed_qty<>0 OR NEW.classification<>'PENDING' OR NEW.inspected_at IS NOT NULL OR NEW.reviewed_at IS NOT NULL OR NEW.reviewed_by_platform_user_id IS NOT NULL OR NEW.inspected_by_platform_user_id IS NOT NULL OR NEW.evidence_key IS NOT NULL OR NEW.evidence_metadata IS NOT NULL OR NOT EXISTS(SELECT 1 FROM public.return_orders r WHERE r.id=NEW.return_order_id AND r.tenant_id=NEW.tenant_id AND ((a='returns.create' AND public.orca_p3_actor(r.tenant_id,r.origin_warehouse_id) AND r.status='REQUESTED' AND r.return_kind='POST_DELIVERY') OR (session_user='orca_worker_app' AND current_setting('app.system_job',true)='returns_ingest' AND r.status='IN_TRANSIT' AND r.return_kind='FAILED_DELIVERY'))) THEN RAISE EXCEPTION 'Uninspected original return request required' USING ERRCODE='42501'; END IF;
 ELSIF TG_TABLE_NAME='return_lines' AND TG_OP='UPDATE' THEN
  mutable=ARRAY['updated_at'];
  IF a='return_qc.update' AND public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF']) AND OLD.reviewed_at IS NULL AND OLD.restocked_qty+OLD.quarantined_qty=0 AND NEW.inspected_by_platform_user_id=actor AND NEW.inspected_at IS NOT NULL AND NEW.evidence_key IS NOT NULL AND NEW.evidence_metadata IS NOT NULL AND NEW.classification<>'PENDING' THEN mutable=mutable||ARRAY['received_qty','classification','inspected_by_platform_user_id','inspected_at','evidence_key','evidence_metadata','review_reason'];
  ELSIF a='return_review.update' AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) AND OLD.inspected_at IS NOT NULL AND OLD.evidence_key IS NOT NULL AND OLD.reviewed_at IS NULL AND OLD.inspected_by_platform_user_id<>actor AND length(trim(NEW.review_reason))>=3 THEN
   IF NEW.reviewed_at IS NOT NULL AND NEW.reviewed_by_platform_user_id=actor THEN mutable=mutable||ARRAY['reviewed_at','reviewed_by_platform_user_id','review_reason'];
   ELSIF NEW.classification='PENDING' AND NEW.inspected_at IS NULL THEN mutable=mutable||ARRAY['classification','inspected_at','review_reason']; ELSE RAISE EXCEPTION 'Manager review or correction required' USING ERRCODE='42501'; END IF;
  ELSIF a='inventory.update' AND public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF']) AND OLD.reviewed_at IS NOT NULL AND OLD.restocked_qty+OLD.quarantined_qty+OLD.disposed_qty=0 AND NEW.restocked_qty+NEW.quarantined_qty=NEW.received_qty AND NEW.received_qty>0
   AND EXISTS(SELECT 1 FROM inventory_transactions t WHERE t.ref_type='return_line' AND t.ref_id=NEW.id AND t.type='RETURN' AND t.on_hand_delta=NEW.received_qty AND t.actor_platform_user_id=actor AND t.xmin::text=pg_current_xact_id()::text) THEN mutable=mutable||ARRAY['restocked_qty','quarantined_qty'];
  ELSE RAISE EXCEPTION 'Return classification or physical posting denied' USING ERRCODE='42501'; END IF;
  IF (to_jsonb(NEW)-mutable) IS DISTINCT FROM (to_jsonb(OLD)-mutable) THEN RAISE EXCEPTION 'Return inspection evidence is immutable outside its workflow' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
DO $$ DECLARE t text; BEGIN FOREACH t IN ARRAY ARRAY['return_orders','return_lines'] LOOP EXECUTE format('CREATE TRIGGER p3_lifecycle BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION orca_p3_lifecycle_guard()',t); END LOOP;
FOREACH t IN ARRAY ARRAY['orders','fulfillment_orders','products','product_lots','inventory_stocks','warehouses','bin_locations','warehouse_zones'] LOOP EXECUTE format('CREATE TRIGGER p3_lifecycle BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION orca_p3_lifecycle_guard()',t); END LOOP; END $$;

CREATE FUNCTION orca_return_handling_ready(source uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT 1 FROM public.return_orders r JOIN public.tenants t ON t.id=r.tenant_id JOIN public.seller_contracts c ON c.id=t.current_contract_id JOIN public.service_tariff_versions v ON v.id=c.service_tariff_version_id JOIN public.service_tariff_lines l ON l.tariff_version_id=v.id WHERE r.id=source AND public.orca_p3_actor(r.tenant_id,r.origin_warehouse_id) AND current_setting('app.orca_action',true)='inventory.update' AND c.status IN ('ACCEPTED','CONFIRMED','TERMINATING') AND c.effective_from<=(transaction_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AND (c.effective_to IS NULL OR c.effective_to>=(transaction_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) AND v.status='PUBLISHED' AND v.effective_from<=transaction_timestamp() AND (v.effective_to IS NULL OR v.effective_to>transaction_timestamp()) AND l.fee_type='RETURN_HANDLING' AND l.unit='PARCEL' AND l.lower_bound<=1 AND (l.upper_bound IS NULL OR l.upper_bound>1))
$$;
CREATE FUNCTION orca_return_handling_intent(source uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r public.return_orders; contract uuid;
BEGIN
 SELECT * INTO r FROM public.return_orders WHERE id=source;
 IF r.id IS NULL OR NOT public.orca_p3_actor(r.tenant_id,r.origin_warehouse_id) OR current_setting('app.orca_action',true)<>'inventory.update' OR r.status<>'COMPLETED' OR NOT public.orca_return_handling_ready(source) THEN RAISE EXCEPTION 'Completed physical return required' USING ERRCODE='42501'; END IF;
 SELECT current_contract_id INTO contract FROM public.tenants WHERE id=r.tenant_id;
 IF contract IS NULL THEN RAISE EXCEPTION 'Configure contracted return handling before completion' USING ERRCODE='23514'; END IF;
 INSERT INTO public.outbox_events(id,tenant_id,warehouse_id,owner_scope,aggregate_type,aggregate_id,type,payload,updated_at)
 VALUES(md5(r.id::text||':return-handling')::uuid,r.tenant_id,r.origin_warehouse_id,'TENANT','service_usage',r.id,'billing.service_requested',jsonb_build_object('tenantId',r.tenant_id,'type','RETURN_HANDLING','qty','1','refType','RETURN_ORDER','refId',r.id,'contractId',contract,'eventAt',to_char(transaction_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),clock_timestamp()) ON CONFLICT(id) DO NOTHING;
END $$;
DO $$ DECLARE definition text; BEGIN
 definition=pg_get_functiondef('public.orca_service_intent_admission()'::regprocedure);
 definition=replace(definition,'IF NEW.type=''billing.service_requested'' AND NEW.payload->>''refType''=''STOCK_DISPOSITION'' THEN',$body$
 IF NEW.type='billing.service_requested' AND NEW.payload->>'refType'='RETURN_ORDER' THEN
  IF NOT EXISTS(SELECT 1 FROM public.return_orders r JOIN public.tenants t ON t.id=r.tenant_id WHERE r.id=NEW.aggregate_id AND r.tenant_id=NEW.tenant_id AND r.origin_warehouse_id=NEW.warehouse_id AND r.status='COMPLETED' AND NEW.id=md5(r.id::text||':return-handling')::uuid AND NEW.aggregate_type='service_usage' AND NEW.owner_scope='TENANT' AND public.orca_p3_actor(r.tenant_id,r.origin_warehouse_id) AND current_setting('app.orca_action',true)='inventory.update' AND NEW.payload->>'type'='RETURN_HANDLING' AND NEW.payload->>'qty'='1' AND NEW.payload->>'refId'=r.id::text AND NEW.payload->>'tenantId'=r.tenant_id::text AND NEW.payload->>'contractId'=t.current_contract_id::text AND NEW.payload->>'eventAt'=to_char(transaction_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) THEN RAISE EXCEPTION 'Exact completed return source required' USING ERRCODE='42501'; END IF;
 ELSIF NEW.type='billing.service_requested' AND NEW.payload->>'refType'='STOCK_DISPOSITION' THEN
 $body$);
 EXECUTE definition;
END $$;
REVOKE ALL ON FUNCTION orca_return_handling_intent(uuid) FROM PUBLIC;
DO $$ DECLARE p text; BEGIN FOREACH p IN ARRAY ARRAY['app_user','orca_app'] LOOP IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=p) THEN EXECUTE format('GRANT EXECUTE ON FUNCTION orca_return_handling_intent(uuid) TO %I',p); END IF; END LOOP; END $$;
-- Independent consumer receipt: fanout retains ownership of its own delivery status.
CREATE TABLE return_event_receipts(event_id uuid PRIMARY KEY REFERENCES outbox_events(id),return_order_id uuid REFERENCES return_orders(id),created_at timestamptz NOT NULL DEFAULT now());
REVOKE ALL ON return_event_receipts FROM PUBLIC;
CREATE TABLE return_event_failures(event_id uuid PRIMARY KEY REFERENCES outbox_events(id),attempts integer NOT NULL CHECK(attempts BETWEEN 1 AND 5),available_at timestamptz NOT NULL,last_error_code text NOT NULL CHECK(last_error_code='INVENTORY.RETURN_INGEST_FAILED'));
REVOKE ALL ON return_event_failures FROM PUBLIC;
CREATE FUNCTION orca_failed_return_failure(event uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true)<>'SYSTEM' OR current_setting('app.system_job',true)<>'returns_ingest' OR current_setting('app.orca_action',true)<>'returns.create' THEN RAISE EXCEPTION 'Restricted returns worker required' USING ERRCODE='42501'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.outbox_events WHERE id=event AND type='shipment.returned') THEN RAISE EXCEPTION 'Persisted return event required' USING ERRCODE='23514'; END IF;
 INSERT INTO public.return_event_failures(event_id,attempts,available_at,last_error_code) VALUES(event,1,transaction_timestamp()+interval '30 seconds','INVENTORY.RETURN_INGEST_FAILED') ON CONFLICT(event_id) DO UPDATE SET attempts=least(5,return_event_failures.attempts+1),available_at=transaction_timestamp()+interval '30 seconds';
END $$;
REVOKE ALL ON FUNCTION orca_failed_return_failure(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_failed_return_failure(uuid) TO orca_worker_app;
CREATE FUNCTION orca_failed_return_next() RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result uuid;
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true)<>'SYSTEM' OR current_setting('app.system_job',true)<>'returns_ingest' OR current_setting('app.orca_action',true)<>'returns.create' THEN RAISE EXCEPTION 'Restricted returns worker required' USING ERRCODE='42501'; END IF;
 SELECT e.id INTO result FROM public.outbox_events e WHERE e.type='shipment.returned' AND e.owner_scope='TENANT' AND e.payload->>'status' IN ('RETURNING','RETURNED') AND NOT EXISTS(SELECT 1 FROM public.return_event_receipts p WHERE p.event_id=e.id) AND NOT EXISTS(SELECT 1 FROM public.return_event_failures f WHERE f.event_id=e.id AND (f.attempts>=5 OR f.available_at>transaction_timestamp())) ORDER BY e.created_at,e.id LIMIT 1;
 RETURN result;
END $$;
CREATE FUNCTION orca_ingest_failed_return(event uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE e public.outbox_events; s public.shipments; f public.fulfillment_orders; source record; result uuid; remaining integer;
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true)<>'SYSTEM' OR current_setting('app.system_job',true)<>'returns_ingest' OR current_setting('app.orca_action',true)<>'returns.create' THEN RAISE EXCEPTION 'Restricted returns worker required' USING ERRCODE='42501'; END IF;
 SELECT * INTO e FROM public.outbox_events WHERE id=event FOR UPDATE;
 IF e.id IS NULL OR e.schema_version<>1 OR e.type<>'shipment.returned' OR e.owner_scope<>'TENANT' OR e.payload->>'status' NOT IN ('RETURNING','RETURNED') THEN RAISE EXCEPTION 'Persisted returned event required' USING ERRCODE='23514'; END IF;
 SELECT return_order_id INTO result FROM public.return_event_receipts WHERE event_id=e.id;
 IF FOUND THEN RETURN result; END IF;
 SELECT * INTO s FROM public.shipments WHERE id=(e.payload->>'shipmentId')::uuid AND tenant_id=e.tenant_id AND warehouse_id=e.warehouse_id AND fulfillment_order_id=(e.payload->>'fulfillmentOrderId')::uuid AND direction='OUTBOUND' AND status IN ('RETURNING','RETURNED') AND delivered_at IS NULL;
 IF s.id IS NULL THEN RAISE EXCEPTION 'Shipment event scope mismatch' USING ERRCODE='23514'; END IF;
 SELECT * INTO f FROM public.fulfillment_orders WHERE id=s.fulfillment_order_id AND tenant_id=s.tenant_id;
 IF f.parent_order_id IS DISTINCT FROM (e.payload->>'orderId')::uuid THEN RAISE EXCEPTION 'Original order mismatch' USING ERRCODE='23514'; END IF;
 PERFORM id FROM public.orders WHERE id=f.parent_order_id FOR UPDATE;
 PERFORM id FROM public.fulfillment_orders WHERE id=f.id FOR UPDATE;
 SELECT id INTO result FROM public.return_orders WHERE tenant_id=s.tenant_id AND external_return_ref='failed:'||s.id::text;
 IF result IS NOT NULL THEN INSERT INTO public.return_event_receipts(event_id,return_order_id) VALUES(e.id,result); RETURN result; END IF;
 result=gen_random_uuid();
 INSERT INTO public.return_orders(id,tenant_id,fulfillment_order_id,origin_warehouse_id,return_kind,status,requested_at,external_return_ref,reason,updated_at) VALUES(result,s.tenant_id,f.id,s.warehouse_id,'FAILED_DELIVERY','IN_TRANSIT',transaction_timestamp(),'failed:'||s.id::text,'Carrier failed-delivery return',clock_timestamp());
 FOR source IN SELECT l.* FROM public.fulfillment_item_lots l JOIN public.fulfillment_order_items i ON i.id=l.fulfillment_item_id WHERE i.fulfillment_order_id=f.id AND l.picked_qty>0 ORDER BY l.id FOR UPDATE OF l LOOP
  SELECT source.picked_qty-coalesce(sum(requested_qty),0) INTO remaining FROM public.return_lines WHERE fulfillment_item_lot_id=source.id;
  IF remaining>0 THEN INSERT INTO public.return_lines(id,tenant_id,return_order_id,fulfillment_item_lot_id,warehouse_id,requested_qty,received_qty,restocked_qty,quarantined_qty,disposed_qty,classification,operation_key,updated_at) VALUES(gen_random_uuid(),s.tenant_id,result,source.id,s.warehouse_id,remaining,0,0,0,0,'PENDING','failed:'||result::text||':'||source.id::text,clock_timestamp()); END IF;
 END LOOP;
 IF NOT EXISTS(SELECT 1 FROM public.return_lines WHERE return_order_id=result) THEN RAISE EXCEPTION 'Failed return has no remaining committed pick provenance' USING ERRCODE='23514'; END IF;
 INSERT INTO public.return_event_receipts(event_id,return_order_id) VALUES(e.id,result);
 INSERT INTO public.outbox_events(id,tenant_id,warehouse_id,owner_scope,aggregate_type,aggregate_id,type,payload,updated_at) VALUES(md5(result::text||':expected')::uuid,s.tenant_id,s.warehouse_id,'TENANT','return',result,'return.expected',jsonb_build_object('version',1,'returnOrderId',result),clock_timestamp());
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION orca_failed_return_next(),orca_ingest_failed_return(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_failed_return_next(),orca_ingest_failed_return(uuid) TO orca_worker_app;

-- A recall reuses existing count/withdrawal exclusions and adds only the scoped Ops authority.
ALTER FUNCTION orca_stock_pickable(uuid,uuid,uuid) RENAME TO orca_stock_pickable_before_recall;
CREATE FUNCTION orca_stock_pickable(stock uuid,seller uuid,warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT public.orca_stock_pickable_before_recall(stock,seller,warehouse) OR
 (current_setting('app.orca_action',true)='recall.update' AND public.orca_p3_actor(seller,warehouse)
  AND EXISTS(SELECT 1 FROM public.inventory_stocks s WHERE s.id=stock AND s.tenant_id=seller AND s.warehouse_id=warehouse)
  AND NOT EXISTS(SELECT 1 FROM public.cycle_count_lines l JOIN public.cycle_counts c ON c.id=l.cycle_count_id WHERE l.stock_id=stock AND c.status<>'POSTED' AND c.movement_cutoff_ref LIKE 'pick-short:%'))
$$;
-- Actor-generated intents cannot masquerade as carrier or billing events.
CREATE FUNCTION orca_p3_outbox_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE a text:=current_setting('app.orca_action',true);
BEGIN
 IF a IN ('returns.create','returns.update','return_receipt.update','return_qc.update','return_review.update','trace.read','recall.update') AND current_setting('app.actor_scope',true)<>'SYSTEM' THEN
  IF NOT ((a='returns.create' AND NEW.type='return.requested') OR (a='returns.update' AND NEW.type='return.reverse_requested') OR (a='recall.update' AND NEW.type='lot.recalled') OR (a='trace.read' AND NEW.type='recall.exported')) THEN RAISE EXCEPTION 'P3 event type is not authorized' USING ERRCODE='42501'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER p3_outbox_guard BEFORE INSERT ON outbox_events FOR EACH ROW EXECUTE FUNCTION orca_p3_outbox_guard();

-- Existing picking authorization remains intact; open recall exceptions additionally freeze physical picks.
ALTER FUNCTION orca_pick_parent_ready(uuid) RENAME TO orca_pick_parent_ready_before_recall;
CREATE FUNCTION orca_pick_parent_ready(parcel uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT public.orca_pick_parent_ready_before_recall(parcel) AND NOT EXISTS(SELECT 1 FROM public.operational_exceptions e WHERE e.aggregate_type='recall_parcel' AND e.aggregate_id=parcel AND e.status='OPEN' AND e.reason_code IN ('RECALL_RECOVERY','RECALL_STOCK_SHORTAGE'))
$$;
REVOKE ALL ON FUNCTION orca_pick_parent_ready_before_recall(uuid),orca_pick_parent_ready(uuid) FROM PUBLIC;
DO $$ DECLARE p text; BEGIN FOREACH p IN ARRAY ARRAY['app_user','orca_app','orca_worker_app'] LOOP IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=p) THEN EXECUTE format('REVOKE ALL ON FUNCTION orca_pick_parent_ready_before_recall(uuid) FROM %I',p); EXECUTE format('GRANT EXECUTE ON FUNCTION orca_pick_parent_ready(uuid) TO %I',p); END IF; END LOOP; END $$;

-- Metadata references admit row locks; they never grant insert/delete or rewrite authority to P3.
CREATE FUNCTION orca_p3_reference_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF current_setting('app.orca_action',true) IN ('returns.read','returns.create','returns.update','return_receipt.update','return_qc.update','return_review.update','trace.read','recall.update') THEN RAISE EXCEPTION 'P3 metadata reference cannot be inserted or deleted' USING ERRCODE='42501'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
CREATE TRIGGER p3_reference_mutation BEFORE INSERT OR DELETE ON products FOR EACH ROW EXECUTE FUNCTION orca_p3_reference_guard();
CREATE TRIGGER p3_reference_mutation BEFORE INSERT OR DELETE ON product_lots FOR EACH ROW EXECUTE FUNCTION orca_p3_reference_guard();

-- Durable reminders and QC exceptions are independent of carrier fanout; no stock effect follows silence.
CREATE FUNCTION orca_return_sla_sweep() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r record; week_key text; emitted integer:=0; count_rows integer;
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true)<>'SYSTEM' OR current_setting('app.system_job',true)<>'returns_ingest' OR current_setting('app.orca_action',true)<>'returns.create' THEN RAISE EXCEPTION 'Restricted returns worker required' USING ERRCODE='42501'; END IF;
 FOR r IN SELECT h.id,h.tenant_id,h.origin_warehouse_id FROM public.return_orders h WHERE h.inspection_due_at<transaction_timestamp() AND NOT EXISTS(SELECT 1 FROM public.operational_exceptions e WHERE e.id=md5(h.id::text||':qc-overdue')::uuid) AND EXISTS(SELECT 1 FROM public.return_lines l WHERE l.return_order_id=h.id AND l.inspected_at IS NULL) ORDER BY h.id LIMIT 1000 LOOP
  INSERT INTO public.operational_exceptions(id,tenant_id,warehouse_id,aggregate_type,aggregate_id,reason_code,status,correlation_id,evidence_refs,return_order_id,updated_at)
  VALUES(md5(r.id::text||':qc-overdue')::uuid,r.tenant_id,r.origin_warehouse_id,'return',r.id,'RETURN_QC_OVERDUE','OPEN',r.id::text,jsonb_build_object('returnOrderId',r.id),r.id,clock_timestamp()) ON CONFLICT(id) DO NOTHING;
  GET DIAGNOSTICS count_rows=ROW_COUNT; emitted=emitted+count_rows;
 END LOOP;
 FOR r IN SELECT l.id,l.tenant_id,l.warehouse_id,l.return_order_id,l.quarantined_qty FROM public.return_lines l WHERE l.quarantined_qty>l.disposed_qty AND NOT EXISTS(SELECT 1 FROM public.outbox_events e WHERE e.id=md5(l.id::text||':disposition-reminder:'||to_char(transaction_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh','IYYY-IW'))::uuid) AND l.reviewed_at+interval '7 days'<=transaction_timestamp() AND EXISTS(SELECT 1 FROM public.inventory_transactions t JOIN public.inventory_stocks s ON s.id=t.stock_id WHERE t.ref_type='return_line' AND t.ref_id=l.id AND t.type='RETURN' AND s.stock_state='QUARANTINE' AND s.on_hand_qty>0) ORDER BY l.id LIMIT 1000 LOOP
  week_key=to_char(transaction_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh','IYYY-IW');
  INSERT INTO public.outbox_events(id,tenant_id,warehouse_id,owner_scope,aggregate_type,aggregate_id,type,payload,updated_at)
  VALUES(md5(r.id::text||':disposition-reminder:'||week_key)::uuid,r.tenant_id,r.warehouse_id,'TENANT','return',r.return_order_id,'return.disposition_reminded',jsonb_build_object('version',1,'returnOrderId',r.return_order_id,'lineId',r.id,'week',week_key),clock_timestamp()) ON CONFLICT(id) DO NOTHING;
  GET DIAGNOSTICS count_rows=ROW_COUNT; emitted=emitted+count_rows;
 END LOOP;
 RETURN emitted;
END $$;
REVOKE ALL ON FUNCTION orca_return_sla_sweep() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_return_sla_sweep() TO orca_worker_app;
COMMIT;

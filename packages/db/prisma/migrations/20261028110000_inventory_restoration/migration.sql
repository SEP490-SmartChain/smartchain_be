BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE cycle_counts ADD COLUMN review_reason text;
-- Posting is now a workflow transition guarded below; keep line evidence immutable during physical effects.
DROP TRIGGER orca_inventory_metadata_lock_guard ON cycle_counts;
ALTER TABLE cycle_count_lines ADD COLUMN evidence_metadata jsonb;
ALTER TABLE stock_disposition_requests
 ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK(version>0),
 ADD COLUMN status text NOT NULL DEFAULT 'REQUESTED' CHECK(status IN ('REQUESTED','APPROVED','REJECTED','REVOKED','EXECUTED')),
 ADD COLUMN reason text, ADD COLUMN review_reason text,
 ADD COLUMN authorization_mode text NOT NULL DEFAULT 'CONSENT' CHECK(authorization_mode IN ('CONSENT','POLICY')),
 ADD COLUMN policy_expires_at timestamptz, ADD COLUMN execution_metadata jsonb;
-- Historical executed requests retain their terminal identity during rollout.
UPDATE stock_disposition_requests SET status='EXECUTED' WHERE executed_qty>0;
CREATE FUNCTION orca_workflow_actor(seller uuid,warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT CASE WHEN current_setting('app.actor_scope',true)='TENANT' THEN
  seller=nullif(current_setting('app.current_tenant',true),'')::uuid
  AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
  AND current_setting('app.orca_action',true) IN ('disposition.read','disposition.create','disposition.update')
 ELSE current_setting('app.actor_scope',true)='PLATFORM'
  AND warehouse=nullif(current_setting('app.warehouse',true),'')::uuid
  AND public.orca_warehouse_allowed(warehouse)
  AND ((current_setting('app.orca_action',true) IN ('count_internal.read','count_internal.update','disposition.read','execution.read') AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER','WAREHOUSE_STAFF']))
   OR (current_setting('app.orca_action',true) IN ('execution.read','execution.create','execution.update','disposition.update') AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']))
   OR (current_setting('app.orca_action',true)='inventory.update' AND public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF']))) END
$$;
-- Add only table-specific permissions; seller requests never grant stock writes.
DO $$ DECLARE r record;p record;expr text;cmdexpr text;q text;c text; BEGIN
 FOR r IN SELECT * FROM (VALUES
 ('cycle_counts','NULL','warehouse_id','rw'),('cycle_count_lines','tenant_id','warehouse_id','rw'),
 ('stock_disposition_requests','tenant_id','warehouse_id','raw'),
 ('inventory_operation_records','tenant_id','warehouse_id','ra'),
 ('inventory_stocks','tenant_id','warehouse_id','rw'),('inventory_transactions','tenant_id','warehouse_id','r'),
 ('putaway_tasks','tenant_id','warehouse_id','raw'),
 ('bin_locations','NULL','warehouse_id','r'),('warehouse_zones','NULL','warehouse_id','r'),('warehouses','NULL','id','r')
 ) AS t(tab,seller,wh,commands) LOOP
  expr=format('public.orca_workflow_actor(%s,%s)',r.seller,r.wh);
  IF r.tab IN ('cycle_counts','cycle_count_lines') THEN
   expr=expr||' AND current_setting(''app.actor_scope'',true)=''PLATFORM'' AND current_setting(''app.orca_action'',true) IN (''count_internal.read'',''count_internal.update'',''inventory.update'')';
  ELSIF r.tab='putaway_tasks' THEN
   expr=expr||' AND task_kind=''PUTBACK'' AND current_setting(''app.actor_scope'',true)=''PLATFORM'' AND current_setting(''app.orca_action'',true) IN (''execution.read'',''execution.create'',''execution.update'',''inventory.update'')';
  ELSIF r.tab='inventory_operation_records' THEN expr=expr||' AND operation_key LIKE ''workflow:%'''; END IF;
  FOR p IN SELECT polname,polcmd,pg_get_expr(polqual,polrelid) qual,pg_get_expr(polwithcheck,polrelid) checks FROM pg_policy WHERE polrelid=r.tab::regclass LOOP
   IF strpos(r.commands,p.polcmd::text)=0 THEN CONTINUE; END IF;
   cmdexpr=expr;
   IF r.tab='inventory_stocks' AND p.polcmd='w' THEN cmdexpr='public.orca_workflow_actor(tenant_id,warehouse_id) AND current_setting(''app.actor_scope'',true)=''PLATFORM'' AND current_setting(''app.orca_action'',true)=''count_internal.update'' AND public.orca_has_platform_role(ARRAY[''WAREHOUSE_MANAGER''])'; END IF;
   q=format('(%s) OR (%s)',coalesce(p.qual,'false'),cmdexpr); c=format('(%s) OR (%s)',coalesce(p.checks,p.qual,'false'),cmdexpr);
   IF p.polcmd='r' THEN EXECUTE format('ALTER POLICY %I ON %I USING (%s)',p.polname,r.tab,q);
   ELSIF p.polcmd='a' THEN EXECUTE format('ALTER POLICY %I ON %I WITH CHECK (%s)',p.polname,r.tab,c);
   ELSE EXECUTE format('ALTER POLICY %I ON %I USING (%s) WITH CHECK (%s)',p.polname,r.tab,q,c); END IF;
  END LOOP;
 END LOOP;
END $$;
CREATE FUNCTION orca_workflow_product(seller uuid,product uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT 1 FROM public.inventory_stocks s WHERE s.tenant_id=seller AND s.product_id=product AND public.orca_workflow_actor(s.tenant_id,s.warehouse_id))
$$;
DO $$ DECLARE t text;p record;expr text; BEGIN
 FOREACH t IN ARRAY ARRAY['products','product_lots'] LOOP
  FOR p IN SELECT polname,polcmd,pg_get_expr(polqual,polrelid) qual FROM pg_policy WHERE polrelid=t::regclass AND polcmd IN ('r','*') LOOP
   expr=format('(%s) OR public.orca_workflow_product(tenant_id,%s)',coalesce(p.qual,'false'),CASE WHEN t='products' THEN 'id' ELSE 'product_id' END);
   EXECUTE format('ALTER POLICY %I ON %I USING (%s)',p.polname,t,expr);
  END LOOP;
 END LOOP;
END $$;
-- Narrow privileged lookup locks in the same parent → parcel order as picking/cancellation.
-- No customer, carrier credential or monetary fields leave this boundary.
CREATE FUNCTION orca_putback_source(proof uuid,warehouse uuid)
RETURNS TABLE("tenantId" uuid,"lineId" uuid,"stockId" uuid,"lotId" uuid,"productId" uuid,"binId" uuid,"qty" integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE own public.fulfillment_orders; parent uuid;
BEGIN
 IF NOT coalesce(public.orca_workflow_actor(NULL,warehouse),false) OR current_setting('app.orca_action',true) NOT IN ('execution.create','execution.update','inventory.update') THEN
  RAISE EXCEPTION 'Warehouse restoration authority required' USING ERRCODE='42501'; END IF;
 SELECT f.* INTO own FROM public.pick_confirmations p JOIN public.fulfillment_item_lots l ON l.id=p.fulfillment_item_lot_id
 JOIN public.fulfillment_order_items i ON i.id=l.fulfillment_item_id JOIN public.fulfillment_orders f ON f.id=i.fulfillment_order_id
 WHERE p.id=proof AND p.warehouse_id=warehouse AND EXISTS(SELECT 1 FROM public.inventory_transactions t WHERE t.ref_id=p.id AND t.ref_type='pick_confirmation' AND t.type='PICK' AND t.on_hand_delta=-p.qty);
 IF own.id IS NULL THEN RETURN; END IF;
 SELECT id INTO parent FROM public.orders WHERE id=own.parent_order_id FOR UPDATE;
 SELECT * INTO own FROM public.fulfillment_orders WHERE id=own.id FOR UPDATE;
 IF own.status::text<>'CANCELLED' OR EXISTS(SELECT 1 FROM public.shipments s WHERE s.fulfillment_order_id=own.id AND (s.active OR s.booking_state::text='UNKNOWN'))
 OR EXISTS(SELECT 1 FROM public.dispatch_attempts a WHERE a.fulfillment_order_id=own.id AND a.booking_state::text IN ('INTENT','UNKNOWN','BOOKED')) THEN RETURN; END IF;
 RETURN QUERY SELECT p.tenant_id,l.id,l.stock_id,l.lot_id,l.product_id,l.bin_id,p.qty FROM public.pick_confirmations p
 JOIN public.fulfillment_item_lots l ON l.id=p.fulfillment_item_lot_id WHERE p.id=proof AND p.warehouse_id=warehouse FOR UPDATE OF p,l;
END $$;
-- The request itself is the Owner's bounded policy authorization; expiry/recalled code
-- and validity are checked again by approval and execution. No silence-based authority.
CREATE FUNCTION orca_disposal_intent(request uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE d public.stock_disposition_requests; contract uuid; tariff uuid; payload jsonb;
BEGIN
 SELECT * INTO d FROM public.stock_disposition_requests WHERE id=request FOR UPDATE;
 IF d.id IS NULL OR NOT coalesce(public.orca_workflow_actor(d.tenant_id,d.warehouse_id),false)
 OR current_setting('app.orca_action',true)<>'inventory.update' OR d.status<>'EXECUTED' OR d.executed_qty<>d.requested_qty OR d.evidence_key IS NULL
 OR NOT EXISTS(SELECT 1 FROM public.inventory_transactions t WHERE t.ref_type='stock_disposition' AND t.ref_id=d.id AND t.type='DISPOSE' AND t.on_hand_delta=-d.requested_qty)
 THEN RAISE EXCEPTION 'Committed disposal evidence required' USING ERRCODE='42501'; END IF;
 SELECT t.current_contract_id,c.service_tariff_version_id INTO contract,tariff FROM public.tenants t JOIN public.seller_contracts c ON c.id=t.current_contract_id
 WHERE t.id=d.tenant_id AND c.status::text IN ('ACCEPTED','CONFIRMED') AND c.effective_from<=CURRENT_DATE AND (c.effective_to IS NULL OR c.effective_to>=CURRENT_DATE);
 IF contract IS NULL OR NOT EXISTS(SELECT 1 FROM public.service_tariff_lines l JOIN public.service_tariff_versions v ON v.id=l.tariff_version_id WHERE l.tariff_version_id=tariff AND v.status='PUBLISHED' AND v.effective_from<=transaction_timestamp() AND (v.effective_to IS NULL OR v.effective_to>transaction_timestamp()) AND l.fee_type='DISPOSAL' AND l.unit='UNIT' AND l.lower_bound<=d.requested_qty AND (l.upper_bound IS NULL OR l.upper_bound>d.requested_qty)) THEN
  RAISE EXCEPTION 'Configure contracted DISPOSAL tariff before execution' USING ERRCODE='23514'; END IF;
 payload=jsonb_build_object('tenantId',d.tenant_id,'type','DISPOSAL','qty',d.executed_qty::text,'refType','STOCK_DISPOSITION','refId',d.id,'contractId',contract,'eventAt',to_char(transaction_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
 INSERT INTO public.outbox_events(id,tenant_id,warehouse_id,owner_scope,aggregate_type,aggregate_id,type,payload,updated_at)
 VALUES(md5(d.id::text||':disposal-billing')::uuid,d.tenant_id,d.warehouse_id,'TENANT','service_usage',d.id,'billing.service_requested',payload,clock_timestamp()) ON CONFLICT(id) DO NOTHING;
END $$;
-- Preserve the original source-admission trigger while admitting only the exact
-- committed physical disposal generated above (cannot be fabricated by an app actor).
ALTER FUNCTION orca_service_intent_admission() RENAME TO orca_service_intent_admission_before_disposal;
CREATE FUNCTION orca_service_intent_admission() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.type='billing.service_requested' AND NEW.payload->>'refType'='STOCK_DISPOSITION' THEN
  IF NOT EXISTS(SELECT 1 FROM public.stock_disposition_requests d JOIN public.tenants t ON t.id=d.tenant_id
   WHERE d.id=NEW.aggregate_id AND d.tenant_id=NEW.tenant_id AND d.warehouse_id=NEW.warehouse_id AND d.status='EXECUTED' AND d.executed_qty=d.requested_qty
   AND NEW.id=md5(d.id::text||':disposal-billing')::uuid AND NEW.aggregate_type='service_usage' AND NEW.owner_scope='TENANT'
   AND public.orca_workflow_actor(d.tenant_id,d.warehouse_id) AND current_setting('app.orca_action',true)='inventory.update'
   AND NEW.payload->>'type'='DISPOSAL' AND NEW.payload->>'qty'=d.executed_qty::text AND NEW.payload->>'refId'=d.id::text
   AND NEW.payload->>'tenantId'=d.tenant_id::text AND NEW.payload->>'contractId'=t.current_contract_id::text AND NEW.payload->>'eventAt'=to_char(transaction_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
  THEN RAISE EXCEPTION 'Exact committed disposal source required' USING ERRCODE='42501'; END IF;
 ELSE
  IF NEW.type='billing.service_requested' AND NOT ((session_user='orca_worker_app' AND current_setting('app.actor_scope',true)='SYSTEM') OR
   (coalesce(current_setting('app.actor_scope',true),'')='' AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname=session_user AND rolsuper))) THEN
   RAISE EXCEPTION 'Service billing intent requires a scoped trusted producer' USING ERRCODE='42501'; END IF;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER service_billing_intent_admission ON outbox_events;
CREATE TRIGGER service_billing_intent_admission BEFORE INSERT ON outbox_events FOR EACH ROW EXECUTE FUNCTION orca_service_intent_admission();
REVOKE ALL ON FUNCTION orca_putback_source(uuid,uuid),orca_disposal_intent(uuid) FROM PUBLIC;
DO $$ DECLARE principal text; BEGIN FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN EXECUTE format('GRANT EXECUTE ON FUNCTION orca_putback_source(uuid,uuid),orca_disposal_intent(uuid) TO %I',principal); END IF; END LOOP; END $$;

CREATE FUNCTION orca_workflow_lifecycle_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE action text:=current_setting('app.orca_action',true); actor uuid:=nullif(current_setting('app.platform_user',true),'')::uuid;
BEGIN
 IF coalesce(current_setting('app.actor_scope',true),'')='' THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='inventory_stocks' AND action='count_internal.update' THEN RAISE EXCEPTION 'Count snapshot permits stock locks only' USING ERRCODE='42501';
 ELSIF TG_TABLE_NAME='stock_disposition_requests' THEN
  IF TG_OP='INSERT' THEN
   IF current_setting('app.actor_scope',true)<>'TENANT' OR action<>'disposition.create' OR NEW.status<>'REQUESTED' OR NEW.executed_qty<>0 OR NEW.approved_by_platform_user_id IS NOT NULL OR NEW.evidence_key IS NOT NULL OR NEW.execution_metadata IS NOT NULL
   OR NEW.consented_by_user_id IS DISTINCT FROM nullif(current_setting('app.seller_user',true),'')::uuid OR NEW.reason IS NULL OR length(trim(NEW.reason))<3 THEN
    RAISE EXCEPTION 'Explicit bounded Owner authorization required' USING ERRCODE='42501'; END IF;
  ELSE
   IF (to_jsonb(NEW)-ARRAY['status','version','review_reason','approved_by_platform_user_id','executed_qty','evidence_key','execution_metadata','updated_at']) IS DISTINCT FROM
      (to_jsonb(OLD)-ARRAY['status','version','review_reason','approved_by_platform_user_id','executed_qty','evidence_key','execution_metadata','updated_at']) OR NEW.version<>OLD.version+1 THEN
    RAISE EXCEPTION 'Disposition authorization is immutable' USING ERRCODE='23514'; END IF;
   IF current_setting('app.actor_scope',true)='TENANT' THEN
    IF OLD.status NOT IN ('REQUESTED','APPROVED') OR NEW.status<>'REVOKED' OR (to_jsonb(NEW)-ARRAY['status','version','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version','updated_at']) THEN
     RAISE EXCEPTION 'Owner may only revoke unexecuted authorization' USING ERRCODE='42501'; END IF;
   ELSIF action='disposition.update' AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) THEN
    IF OLD.status<>'REQUESTED' OR NEW.status NOT IN ('APPROVED','REJECTED') OR NEW.executed_qty<>0 OR NEW.evidence_key IS NOT NULL OR NEW.execution_metadata IS NOT NULL OR length(trim(NEW.review_reason))<3
    OR (NEW.status='APPROVED' AND NEW.approved_by_platform_user_id IS DISTINCT FROM actor) THEN RAISE EXCEPTION 'Manager review only' USING ERRCODE='42501'; END IF;
   ELSIF action='inventory.update' AND public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF']) THEN
    IF OLD.status<>'APPROVED' OR NEW.status<>'EXECUTED' OR NEW.executed_qty<>NEW.requested_qty OR NEW.evidence_key IS NULL OR NEW.execution_metadata IS NULL
    OR NEW.approved_by_platform_user_id IS DISTINCT FROM OLD.approved_by_platform_user_id OR NEW.review_reason IS DISTINCT FROM OLD.review_reason
    OR NOT EXISTS(SELECT 1 FROM inventory_transactions t WHERE t.ref_type='stock_disposition' AND t.ref_id=NEW.id AND t.type='DISPOSE' AND t.on_hand_delta=-NEW.requested_qty)
    THEN RAISE EXCEPTION 'Staff execution requires reviewed physical effect' USING ERRCODE='42501'; END IF;
   ELSE RAISE EXCEPTION 'Disposition lifecycle denied' USING ERRCODE='42501'; END IF;
  END IF;
 ELSIF TG_TABLE_NAME='cycle_count_lines' AND action='count_internal.update' THEN
  IF public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) THEN
   IF NEW.observed_qty IS DISTINCT FROM OLD.observed_qty AND NEW.observed_qty IS NOT NULL THEN RAISE EXCEPTION 'Manager cannot edit physical observations' USING ERRCODE='42501'; END IF;
  ELSE
   IF OLD.observed_qty IS NOT NULL OR NEW.expected_qty<>OLD.expected_qty OR NEW.review_status<>OLD.review_status OR NEW.observed_qty IS NULL OR NEW.evidence_key IS NULL
   OR NOT EXISTS(SELECT 1 FROM cycle_counts c WHERE c.id=NEW.cycle_count_id AND c.assigned_to_platform_user_id=actor AND c.status IN ('PLANNED','COUNTING')) THEN
    RAISE EXCEPTION 'Assigned blind observation only' USING ERRCODE='42501'; END IF;
  END IF;
 ELSIF TG_TABLE_NAME='cycle_counts' AND action IN ('count_internal.update','inventory.update') THEN
  IF OLD.status='POSTED' THEN RAISE EXCEPTION 'Posted count immutable' USING ERRCODE='23514'; END IF;
  IF NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) THEN
   IF NEW.approved_by_platform_user_id IS DISTINCT FROM OLD.approved_by_platform_user_id OR NEW.snapshot_at<>OLD.snapshot_at OR NEW.assigned_to_platform_user_id<>OLD.assigned_to_platform_user_id
   OR (action='count_internal.update' AND (OLD.status NOT IN ('PLANNED','COUNTING') OR NEW.status NOT IN ('COUNTING','REVIEW')))
   OR (action='inventory.update' AND (OLD.status<>'APPROVED' OR NEW.status<>'POSTED' OR NEW.posted_at IS NULL OR EXISTS(SELECT 1 FROM cycle_count_lines l WHERE l.cycle_count_id=NEW.id AND NOT EXISTS(SELECT 1 FROM inventory_transactions t WHERE t.ref_id=l.id AND t.type='COUNT_ADJUST' AND t.on_hand_delta=l.observed_qty-l.expected_qty)))) THEN RAISE EXCEPTION 'Assigned Staff count transition only' USING ERRCODE='42501'; END IF;
  ELSIF NEW.approved_by_platform_user_id IS NOT NULL AND NEW.approved_by_platform_user_id IS DISTINCT FROM actor THEN RAISE EXCEPTION 'Manager must sign own review' USING ERRCODE='42501'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER workflow_disposition_guard BEFORE INSERT OR UPDATE ON stock_disposition_requests FOR EACH ROW EXECUTE FUNCTION orca_workflow_lifecycle_guard();
CREATE TRIGGER workflow_count_stock_guard BEFORE UPDATE ON inventory_stocks FOR EACH ROW EXECUTE FUNCTION orca_workflow_lifecycle_guard();
CREATE TRIGGER workflow_count_guard BEFORE UPDATE ON cycle_counts FOR EACH ROW EXECUTE FUNCTION orca_workflow_lifecycle_guard();
CREATE TRIGGER workflow_observation_guard BEFORE UPDATE ON cycle_count_lines FOR EACH ROW EXECUTE FUNCTION orca_workflow_lifecycle_guard();
CREATE FUNCTION orca_notification_sellers(warehouse uuid) RETURNS TABLE(id uuid,name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT t.id,t.name FROM public.tenants t WHERE current_setting('app.actor_scope',true)='PLATFORM'
 AND current_setting('app.orca_action',true)='stock_notification.read' AND public.orca_has_platform_role(ARRAY['OPS_DISPATCHER'])
 AND warehouse=nullif(current_setting('app.warehouse',true),'')::uuid AND public.orca_warehouse_allowed(warehouse)
 AND EXISTS(SELECT 1 FROM public.inventory_stocks s WHERE s.tenant_id=t.id AND s.warehouse_id=warehouse AND s.position_kind='LOT_BIN') ORDER BY t.name,t.id LIMIT 500
$$;
CREATE FUNCTION orca_putback_options(warehouse uuid) RETURNS TABLE(id uuid,sku text,"lotCode" text,qty integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT p.id,pr.sku,lot.lot_code,(p.qty-coalesce((SELECT sum(t.qty) FROM public.putaway_tasks t WHERE t.task_kind='PUTBACK' AND t.pick_confirmation_id=p.id AND t.status<>'CANCELLED'),0))::integer
 FROM public.pick_confirmations p JOIN public.fulfillment_item_lots l ON l.id=p.fulfillment_item_lot_id
 JOIN public.fulfillment_order_items i ON i.id=l.fulfillment_item_id JOIN public.fulfillment_orders f ON f.id=i.fulfillment_order_id
 JOIN public.products pr ON pr.id=l.product_id AND pr.tenant_id=l.tenant_id JOIN public.product_lots lot ON lot.id=l.lot_id AND lot.tenant_id=l.tenant_id
 WHERE public.orca_workflow_actor(NULL,warehouse) AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) AND current_setting('app.orca_action',true)='execution.read'
 AND p.warehouse_id=warehouse AND f.status::text='CANCELLED' AND EXISTS(SELECT 1 FROM public.inventory_transactions t WHERE t.ref_id=p.id AND t.ref_type='pick_confirmation' AND t.type='PICK' AND t.on_hand_delta=-p.qty)
 AND NOT EXISTS(SELECT 1 FROM public.shipments s WHERE s.fulfillment_order_id=f.id AND (s.active OR s.booking_state::text='UNKNOWN'))
 AND NOT EXISTS(SELECT 1 FROM public.dispatch_attempts a WHERE a.fulfillment_order_id=f.id AND a.booking_state::text IN ('INTENT','UNKNOWN','BOOKED'))
 ORDER BY p.id LIMIT 500
$$;

-- Keep every inbound/legacy transition check, adding only the PUTBACK lifecycle.
DO $$ DECLARE definition text; addition text:=$body$
 IF OLD.task_kind='PUTBACK' AND OLD.operation_key LIKE 'putback-plan:%' THEN
  IF NOT coalesce(public.orca_workflow_actor(OLD.tenant_id,OLD.warehouse_id),false) OR OLD.status<>'ASSIGNED' OR OLD.confirmed_qty<>0 OR NEW.version<>OLD.version+1 THEN
   RAISE EXCEPTION 'Pending authorized putback required' USING ERRCODE='42501'; END IF;
  IF current_setting('app.orca_action',true)='execution.update' AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) THEN
   IF (to_jsonb(NEW)-ARRAY['to_bin_id','assigned_to_platform_user_id','updated_at','version']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['to_bin_id','assigned_to_platform_user_id','updated_at','version'])
   OR NOT public.orca_putaway_staff(NEW.assigned_to_platform_user_id,NEW.warehouse_id) THEN RAISE EXCEPTION 'Manager may only retarget pending putback' USING ERRCODE='42501'; END IF;
  ELSIF current_setting('app.orca_action',true)='inventory.update' AND public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF']) THEN
   IF OLD.assigned_to_platform_user_id IS DISTINCT FROM nullif(current_setting('app.platform_user',true),'')::uuid OR NEW.status<>'COMPLETED' OR NEW.confirmed_qty<>NEW.qty
   OR (to_jsonb(NEW)-ARRAY['status','confirmed_qty','updated_at','version']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','confirmed_qty','updated_at','version'])
   OR NOT EXISTS(SELECT 1 FROM public.inventory_transactions t WHERE t.tenant_id=NEW.tenant_id AND t.warehouse_id=NEW.warehouse_id AND t.ref_type='putaway_task' AND t.ref_id=NEW.id
    AND t.type='PUTBACK' AND t.bin_id=NEW.to_bin_id AND t.lot_id=NEW.lot_id AND t.on_hand_delta=NEW.qty AND t.actor_platform_user_id=NEW.assigned_to_platform_user_id AND t.xmin::text=pg_current_xact_id()::text)
   THEN RAISE EXCEPTION 'Putback confirmation requires assigned Staff and committed physical evidence' USING ERRCODE='42501'; END IF;
  ELSE RAISE EXCEPTION 'Putback transition denied' USING ERRCODE='42501'; END IF;
  RETURN NEW;
 END IF;
$body$;
BEGIN
 definition=pg_get_functiondef('public.orca_putaway_assignment_transition_guard()'::regprocedure);
 IF strpos(definition,' IF OLD.operation_key NOT LIKE')=0 THEN RAISE EXCEPTION 'Expected existing putaway guard'; END IF;
 EXECUTE replace(definition,' IF OLD.operation_key NOT LIKE',addition||' IF OLD.operation_key NOT LIKE');
END $$;
COMMIT;

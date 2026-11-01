BEGIN;
SET LOCAL lock_timeout='10s';
ALTER TABLE return_orders ADD COLUMN reverse_parcel jsonb;
ALTER TABLE return_orders ADD CONSTRAINT reverse_parcel_measurement_check CHECK(reverse_parcel IS NULL OR coalesce((
 jsonb_typeof(reverse_parcel)='object' AND reverse_parcel ?& ARRAY['weightG','lengthCm','widthCm','heightCm']
 AND (reverse_parcel->>'weightG')::integer BETWEEN 1 AND 50000
 AND (reverse_parcel->>'lengthCm')::integer BETWEEN 1 AND 200
 AND (reverse_parcel->>'widthCm')::integer BETWEEN 1 AND 200
 AND (reverse_parcel->>'heightCm')::integer BETWEEN 1 AND 200),false));
DO $$ DECLARE d text; BEGIN
 SELECT pg_get_functiondef('orca_p3_lifecycle_guard()'::regprocedure) INTO d;
 d=replace(d,'''status'',''authorized_by_platform_user_id''','''status'',''authorized_by_platform_user_id'',''reverse_parcel''');
 d=replace(d,'NEW.authorized_by_platform_user_id=actor THEN','NEW.authorized_by_platform_user_id=actor AND NEW.reverse_parcel IS NOT NULL THEN');
 EXECUTE d;
END $$;
ALTER FUNCTION orca_dispatch_scope(uuid,uuid) RENAME TO orca_dispatch_scope_outbound;
CREATE FUNCTION orca_dispatch_scope(seller uuid,warehouse uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT public.orca_dispatch_scope_outbound(seller,warehouse) OR (
 session_user='orca_worker_app' AND current_setting('app.actor_scope',true)='SYSTEM'
 AND current_setting('app.system_job',true)='dispatch_booking'
 AND nullif(current_setting('app.seller_user',true),'') IS NULL AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND current_setting('app.orca_action',true) IN ('shipment.read','shipment.create','shipment.update')
 AND EXISTS(SELECT 1 FROM public.return_orders r WHERE r.id::text=current_setting('app.job_id',true)
 AND r.tenant_id::text=current_setting('app.current_tenant',true) AND r.return_kind='POST_DELIVERY'
 AND r.authorized_by_platform_user_id IS NOT NULL AND r.reverse_parcel IS NOT NULL
 AND r.status IN ('AUTHORIZED','IN_TRANSIT','ARRIVED','INSPECTING','REVIEW_PENDING','COMPLETED')
 AND (seller IS NULL OR r.tenant_id=seller) AND (warehouse IS NULL OR r.origin_warehouse_id=warehouse)))
$$;
REVOKE ALL ON FUNCTION orca_dispatch_scope(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_dispatch_scope(uuid,uuid) TO PUBLIC;
-- The historical helper retains its packing-only authorization and existing policy grants.
-- Existing policies resolve the old function OID after rename: add the scoped return
-- branch to each relevant policy, preserving all unrelated actors and jobs.
DO $$ DECLARE r record; p record; scope text; q text; c text; discovery text; BEGIN
 FOR r IN SELECT * FROM (VALUES
 ('packing_records','tenant_id','warehouse_id','r'),('fulfillment_orders','tenant_id','warehouse_id','rw'),
 ('fulfillment_order_items','tenant_id','warehouse_id','r'),('orders','tenant_id','NULL::uuid','r'),('order_items','tenant_id','NULL::uuid','r'),
 ('tenants','id','NULL::uuid','r'),('seller_contracts','tenant_id','NULL::uuid','r'),('warehouses','NULL::uuid','id','r'),
 ('carrier_accounts','NULL::uuid','warehouse_id','r'),('carriers','NULL::uuid','NULL::uuid','r'),('carrier_services','NULL::uuid','NULL::uuid','r'),
 ('carrier_zones','NULL::uuid','NULL::uuid','r'),('carrier_rate_cards','NULL::uuid','NULL::uuid','r'),
 ('seller_freight_tariff_versions','NULL::uuid','NULL::uuid','r'),('seller_freight_tariff_lines','NULL::uuid','NULL::uuid','r'),
 ('routing_rules','tenant_id','warehouse_id','r'),('routing_rule_versions','tenant_id','NULL::uuid','r'),
 ('dispatch_decisions','tenant_id','warehouse_id','ra'),('dispatch_attempts','tenant_id','warehouse_id','raw'),
 ('shipments','tenant_id','warehouse_id','raw'),('billable_events','tenant_id','NULL::uuid','ra'),
 ('operational_exceptions','tenant_id','warehouse_id','ra'),('outbox_events','tenant_id','warehouse_id','rw'),
 ('return_orders','tenant_id','origin_warehouse_id','r'),('return_lines','tenant_id','warehouse_id','r')
 ) AS t(tab,seller,warehouse,commands) LOOP
  scope=format('public.orca_dispatch_scope(%s,%s)',r.seller,r.warehouse);
  FOR p IN SELECT polname,polcmd,pg_get_expr(polqual,polrelid) qual,pg_get_expr(polwithcheck,polrelid) chk FROM pg_policy WHERE polrelid=r.tab::regclass LOOP
   IF strpos(r.commands,p.polcmd::text)=0 AND p.polcmd<>'*' THEN CONTINUE; END IF;
   discovery='false';
   IF r.tab='outbox_events' AND p.polcmd='r' THEN discovery='session_user=''orca_worker_app'' AND current_setting(''app.actor_scope'',true)=''SYSTEM'' AND current_setting(''app.orca_action'',true)=''outbox.read'' AND nullif(current_setting(''app.job_id'',true),'''') IS NULL AND nullif(current_setting(''app.current_tenant'',true),'''') IS NULL AND owner_scope=''TENANT'' AND type=''return.reverse_requested'' AND tenant_id IS NOT NULL'; END IF;
   q=format('CASE WHEN current_setting(''app.system_job'',true)=''dispatch_booking'' AND (%s OR (%s)) THEN true ELSE (%s) END',scope,discovery,coalesce(p.qual,'false'));
   c=format('CASE WHEN current_setting(''app.system_job'',true)=''dispatch_booking'' AND %s THEN true ELSE (%s) END',scope,coalesce(p.chk,p.qual,'false'));
   IF p.polcmd='r' THEN EXECUTE format('ALTER POLICY %I ON %I USING (%s)',p.polname,r.tab,q);
   ELSIF p.polcmd='a' THEN EXECUTE format('ALTER POLICY %I ON %I WITH CHECK (%s)',p.polname,r.tab,c);
   ELSE EXECUTE format('ALTER POLICY %I ON %I USING (%s) WITH CHECK (%s)',p.polname,r.tab,q,c); END IF;
  END LOOP;
 END LOOP;
END $$;
GRANT SELECT ON return_orders,return_lines TO orca_worker_app;
CREATE FUNCTION orca_reverse_booking_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.direction='RETURN' AND NEW.packing_record_id IS NOT NULL THEN
  IF TG_OP='INSERT' AND NOT EXISTS(SELECT 1 FROM public.return_orders r WHERE r.id=NEW.return_order_id AND r.arrived_at IS NULL AND r.status IN ('AUTHORIZED','IN_TRANSIT')) THEN RAISE EXCEPTION 'Reverse parcel already physically received' USING ERRCODE='23514'; END IF;
  IF NEW.cod_amount_vnd<>0 OR NEW.return_order_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.return_orders r WHERE r.id=NEW.return_order_id AND r.tenant_id=NEW.tenant_id AND r.origin_warehouse_id=NEW.warehouse_id AND r.fulfillment_order_id=NEW.fulfillment_order_id AND r.authorized_by_platform_user_id IS NOT NULL AND r.reverse_parcel IS NOT NULL) OR NEW.booking_ref IS DISTINCT FROM 'orca-r-'||NEW.return_order_id::text THEN RAISE EXCEPTION 'Authorized measured original-warehouse reverse source required' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER reverse_booking_source BEFORE INSERT OR UPDATE ON shipments FOR EACH ROW EXECUTE FUNCTION orca_reverse_booking_guard();
-- Preserve preparation recovery backoff for both event kinds.
DO $$ DECLARE d text; BEGIN SELECT pg_get_functiondef('orca_dispatch_defer_event(uuid,text)'::regprocedure) INTO d; d=replace(d,$a$type='package.packed'$a$, $a$type IN ('package.packed','return.reverse_requested')$a$); EXECUTE d; END $$;
-- Source-bound P3 notices use the same signed fanout envelope as other seller events.
DO $$ DECLARE d text; BEGIN SELECT pg_get_functiondef('orca_p3_outbox_guard()'::regprocedure) INTO d; d=replace(d,$a$a='recall.update' AND NEW.type='lot.recalled'$a$,$a$a='recall.update' AND NEW.type IN ('lot.recalled','recall.customer_notification')$a$); EXECUTE d; END $$;
CREATE FUNCTION orca_p3_notice_envelope() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE data jsonb; r public.return_orders; lot public.product_lots; qty integer;
BEGIN
 IF NEW.type NOT IN ('return.requested','return.expected','return.disposition_reminded','return.reverse_booked','return.tracking_changed','lot.recalled','recall.customer_notification') THEN RETURN NEW; END IF;
 IF NEW.owner_scope<>'TENANT' OR NEW.tenant_id IS NULL OR NEW.warehouse_id IS NULL THEN RAISE EXCEPTION 'Seller warehouse notice scope required' USING ERRCODE='23514'; END IF;
 data=NEW.payload-'version';
 IF NEW.type LIKE 'return.%' THEN
  SELECT * INTO r FROM public.return_orders WHERE id=(data->>'returnOrderId')::uuid AND tenant_id=NEW.tenant_id AND origin_warehouse_id=NEW.warehouse_id;
  IF r.id IS NULL OR NEW.aggregate_id<>r.id THEN RAISE EXCEPTION 'Return notice source mismatch' USING ERRCODE='23514'; END IF;
  IF NEW.type IN ('return.requested','return.expected') THEN data=jsonb_build_object('returnOrderId',r.id);
  ELSIF NEW.type='return.disposition_reminded' AND NOT EXISTS(SELECT 1 FROM public.return_lines l WHERE l.id=(data->>'lineId')::uuid AND l.return_order_id=r.id AND l.quarantined_qty>0) THEN RAISE EXCEPTION 'Quarantine source required' USING ERRCODE='23514'; END IF;
 ELSIF NEW.type='lot.recalled' THEN
  IF NOT EXISTS(SELECT 1 FROM public.product_lots l WHERE l.id=(data->>'lotId')::uuid AND l.id=NEW.aggregate_id AND l.tenant_id=NEW.tenant_id AND l.status='RECALLED') THEN RAISE EXCEPTION 'Committed recall source required' USING ERRCODE='23514'; END IF;
 ELSE
  SELECT * INTO lot FROM public.product_lots WHERE id=(data->>'lotId')::uuid AND tenant_id=NEW.tenant_id AND status='RECALLED';
  SELECT sum(l.picked_qty-l.returned_qty)::integer INTO qty FROM public.fulfillment_item_lots l JOIN public.fulfillment_order_items i ON i.id=l.fulfillment_item_id JOIN public.fulfillment_orders f ON f.id=i.fulfillment_order_id WHERE l.lot_id=lot.id AND l.tenant_id=NEW.tenant_id AND l.warehouse_id=NEW.warehouse_id AND f.id=NEW.aggregate_id AND f.id=(data->>'parcelId')::uuid AND f.parent_order_id=(data->>'orderId')::uuid AND EXISTS(SELECT 1 FROM public.shipments s WHERE s.fulfillment_order_id=f.id AND s.direction='OUTBOUND' AND s.delivered_at IS NOT NULL);
  IF lot.id IS NULL OR qty IS NULL OR qty<=0 OR qty IS DISTINCT FROM (data->>'qty')::integer THEN RAISE EXCEPTION 'Affected delivered provenance required' USING ERRCODE='23514'; END IF;
  data=jsonb_build_object('lotId',lot.id,'parcelId',NEW.aggregate_id,'orderId',(data->>'orderId')::uuid,'qty',qty);
 END IF;
 NEW.payload=jsonb_build_object('eventId',NEW.id,'eventType',NEW.type,'schemaVersion',1,'occurredAt',to_char(transaction_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'recordedAt',to_char(transaction_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'ownerScope','TENANT','tenantId',NEW.tenant_id,'warehouseId',NEW.warehouse_id,'payload',data);
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION orca_p3_notice_envelope() FROM PUBLIC;
CREATE TRIGGER zz_p3_notice_envelope BEFORE INSERT ON outbox_events FOR EACH ROW EXECUTE FUNCTION orca_p3_notice_envelope();
DROP POLICY fanout_outbox_topic_guard ON outbox_events;
CREATE POLICY fanout_outbox_topic_guard ON outbox_events AS RESTRICTIVE TO orca_worker_app USING(current_setting('app.system_job',true) IS DISTINCT FROM 'fanout_webhook' OR (
 type IN ('shipment.status_changed','shipment.returned','lot.near_expiry','stock.low','inventory.low_stock','asn.received','return.requested','return.expected','return.disposition_reminded','return.reverse_booked','return.tracking_changed','lot.recalled','recall.customer_notification') AND owner_scope='TENANT' AND tenant_id IS NOT NULL AND (nullif(current_setting('app.current_tenant',true),'') IS NULL OR tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid))) WITH CHECK(current_setting('app.system_job',true) IS DISTINCT FROM 'fanout_webhook' OR (
 type IN ('shipment.status_changed','shipment.returned','lot.near_expiry','stock.low','inventory.low_stock','asn.received','return.requested','return.expected','return.disposition_reminded','return.reverse_booked','return.tracking_changed','lot.recalled','recall.customer_notification') AND owner_scope='TENANT' AND tenant_id IS NOT NULL AND (nullif(current_setting('app.current_tenant',true),'') IS NULL OR tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid)));
ALTER TABLE shipments ADD COLUMN tracking_polled_at timestamptz, ADD COLUMN tracking_failures integer NOT NULL DEFAULT 0 CHECK(tracking_failures BETWEEN 0 AND 1000000);
CREATE INDEX reverse_tracking_due_idx ON shipments(tracking_polled_at) WHERE direction='RETURN' AND active AND booking_state='CONFIRMED';
INSERT INTO standard_shipment_statuses(code,name,is_terminal,updated_at) VALUES ('PICKED_UP','Picked up',false,now()),('IN_TRANSIT','In transit',false,now()),('OUT_FOR_DELIVERY','Out for delivery',false,now()),('DELIVERED','Delivered',true,now()),('RETURNING','Returning',false,now()),('RETURNED','Returned',true,now()),('CANCELLED','Cancelled',true,now()),('EXCEPTION','Exception',false,now()) ON CONFLICT(code) DO NOTHING;
CREATE FUNCTION orca_reverse_booked_notice() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.direction='RETURN' AND NEW.booking_state='CONFIRMED' AND NEW.tracking_number IS NOT NULL AND OLD.booking_state<>'CONFIRMED' THEN
  INSERT INTO public.outbox_events(id,tenant_id,warehouse_id,owner_scope,aggregate_type,aggregate_id,type,payload,updated_at) VALUES(md5(NEW.return_order_id::text||':reverse-booked')::uuid,NEW.tenant_id,NEW.warehouse_id,'TENANT','return',NEW.return_order_id,'return.reverse_booked',jsonb_build_object('returnOrderId',NEW.return_order_id,'shipmentId',NEW.id,'trackingNumber',NEW.tracking_number),clock_timestamp()) ON CONFLICT(id) DO NOTHING;
 END IF; RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION orca_reverse_booked_notice() FROM PUBLIC;
CREATE TRIGGER reverse_booked_notice AFTER UPDATE ON shipments FOR EACH ROW EXECUTE FUNCTION orca_reverse_booked_notice();
CREATE FUNCTION orca_reverse_tracking_due() RETURNS TABLE(id uuid,"tenantId" uuid,"returnOrderId" uuid) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true)<>'SYSTEM' OR current_setting('app.system_job',true)<>'dispatch_booking' OR current_setting('app.orca_action',true)<>'shipment.read' OR nullif(current_setting('app.job_id',true),'') IS NOT NULL OR nullif(current_setting('app.current_tenant',true),'') IS NOT NULL THEN RAISE EXCEPTION 'Tracking discovery worker required' USING ERRCODE='42501'; END IF;
 RETURN QUERY WITH due AS (SELECT s.id FROM public.shipments s WHERE s.direction='RETURN' AND s.active AND s.booking_state='CONFIRMED' AND s.tracking_number IS NOT NULL AND (s.tracking_polled_at IS NULL OR s.tracking_polled_at<transaction_timestamp()-interval '60 seconds') ORDER BY s.tracking_polled_at NULLS FIRST,s.id LIMIT 25 FOR UPDATE SKIP LOCKED) UPDATE public.shipments s SET tracking_polled_at=transaction_timestamp() FROM due WHERE s.id=due.id RETURNING s.id,s.tenant_id,s.return_order_id;
END $$;
CREATE FUNCTION orca_reverse_tracking_apply(shipment uuid,new_status text,at_time timestamptz,event_code text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE s public.shipments; last_time timestamptz; event uuid;
BEGIN
 SELECT * INTO s FROM public.shipments WHERE id=shipment FOR UPDATE;
 IF session_user<>'orca_worker_app' OR s.direction<>'RETURN' OR s.booking_state<>'CONFIRMED' OR NOT public.orca_dispatch_scope(s.tenant_id,s.warehouse_id) OR s.return_order_id::text IS DISTINCT FROM current_setting('app.job_id',true) OR current_setting('app.orca_action',true)<>'shipment.update' THEN RAISE EXCEPTION 'Scoped confirmed reverse required' USING ERRCODE='42501'; END IF;
 IF new_status NOT IN ('LABEL_CREATED','PICKED_UP','IN_TRANSIT','OUT_FOR_DELIVERY','DELIVERED','RETURNING','RETURNED','CANCELLED','EXCEPTION') OR at_time IS NULL OR at_time>transaction_timestamp()+interval '5 minutes' OR at_time<s.created_at-interval '5 minutes' OR event_code IS NULL OR length(event_code)>100 THEN RAISE EXCEPTION 'Valid carrier observation required' USING ERRCODE='23514'; END IF;
 -- A valid unchanged observation also breaks a run of failed polls.
 UPDATE public.shipments SET tracking_failures=0 WHERE id=s.id;
 SELECT max(event_time) INTO last_time FROM public.tracking_events WHERE shipment_id=s.id;
 IF NOT s.active OR (last_time IS NOT NULL AND at_time<=last_time) THEN RETURN false; END IF;
 -- Refuse backwards transitions even if a provider observation arrives with a newer timestamp.
 IF (s.status='OUT_FOR_DELIVERY' AND new_status IN ('LABEL_CREATED','PICKED_UP','IN_TRANSIT')) OR (s.status='IN_TRANSIT' AND new_status IN ('LABEL_CREATED','PICKED_UP')) OR (s.status='PICKED_UP' AND new_status='LABEL_CREATED') THEN RETURN false; END IF;
 INSERT INTO public.tracking_events(id,tenant_id,shipment_id,external_event_id,event_code,standard_status,event_time,updated_at) VALUES(gen_random_uuid(),s.tenant_id,s.id,md5(s.id::text||':'||new_status||':'||at_time::text),event_code,new_status,at_time,clock_timestamp()) ON CONFLICT(shipment_id,external_event_id) DO NOTHING;
 IF s.status=new_status THEN RETURN false; END IF;
 UPDATE public.shipments SET status=new_status,tracking_failures=0,version=version+1,picked_up_at=CASE WHEN new_status IN ('PICKED_UP','IN_TRANSIT','OUT_FOR_DELIVERY') THEN coalesce(picked_up_at,at_time) ELSE picked_up_at END,delivered_at=CASE WHEN new_status='DELIVERED' THEN at_time ELSE delivered_at END,cancelled_at=CASE WHEN new_status='CANCELLED' THEN at_time ELSE cancelled_at END,active=new_status NOT IN ('DELIVERED','RETURNED','CANCELLED'),updated_at=clock_timestamp() WHERE id=s.id;
 event=md5(s.id::text||':tracking:'||new_status||':'||at_time::text)::uuid;
 INSERT INTO public.outbox_events(id,tenant_id,warehouse_id,owner_scope,aggregate_type,aggregate_id,type,payload,updated_at) VALUES(event,s.tenant_id,s.warehouse_id,'TENANT','return',s.return_order_id,'return.tracking_changed',jsonb_build_object('returnOrderId',s.return_order_id,'shipmentId',s.id,'status',new_status,'eventTime',to_char(at_time AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),clock_timestamp()) ON CONFLICT(id) DO NOTHING;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION orca_reverse_tracking_due(),orca_reverse_tracking_apply(uuid,text,timestamptz,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_reverse_tracking_due(),orca_reverse_tracking_apply(uuid,text,timestamptz,text) TO orca_worker_app;
-- Warehouse email has an independent receipt. SMTP lost acknowledgements stay UNKNOWN.
CREATE TABLE warehouse_return_notices(id uuid PRIMARY KEY REFERENCES outbox_events(id),return_order_id uuid NOT NULL REFERENCES return_orders(id),warehouse_id uuid NOT NULL REFERENCES warehouses(id),status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','SENDING','DELIVERED','FAILED','UNKNOWN')),attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),claim_token uuid,lease_until timestamptz,available_at timestamptz NOT NULL DEFAULT now(),last_error_code text,completed_at timestamptz);
REVOKE ALL ON warehouse_return_notices FROM PUBLIC;
CREATE FUNCTION orca_warehouse_return_notice_source() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.type IN ('return.expected','return.reverse_booked') THEN INSERT INTO public.warehouse_return_notices(id,return_order_id,warehouse_id) SELECT NEW.id,r.id,r.origin_warehouse_id FROM public.return_orders r WHERE r.id=NEW.aggregate_id AND r.tenant_id=NEW.tenant_id AND r.origin_warehouse_id=NEW.warehouse_id ON CONFLICT(id) DO NOTHING; END IF; RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION orca_warehouse_return_notice_source() FROM PUBLIC;
CREATE TRIGGER warehouse_return_notice AFTER INSERT ON outbox_events FOR EACH ROW EXECUTE FUNCTION orca_warehouse_return_notice_source();
INSERT INTO warehouse_return_notices(id,return_order_id,warehouse_id) SELECT e.id,r.id,r.origin_warehouse_id FROM outbox_events e JOIN return_orders r ON r.id=e.aggregate_id AND r.tenant_id=e.tenant_id AND r.origin_warehouse_id=e.warehouse_id WHERE e.type IN ('return.expected','return.reverse_booked');
CREATE FUNCTION orca_warehouse_return_notice_claim() RETURNS TABLE(id uuid,"returnOrderId" uuid,recipient text,token uuid) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE n record; t uuid;
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true)<>'SYSTEM' OR current_setting('app.system_job',true)<>'returns_ingest' OR current_setting('app.orca_action',true)<>'returns.create' THEN RAISE EXCEPTION 'Restricted returns notifier required' USING ERRCODE='42501'; END IF;
 UPDATE public.warehouse_return_notices SET status='UNKNOWN',last_error_code='RETURN_NOTICE.ACK_UNKNOWN' WHERE status='SENDING' AND lease_until<transaction_timestamp();
 FOR n IN SELECT x.id,x.return_order_id,w.contact_email FROM public.warehouse_return_notices x JOIN public.warehouses w ON w.id=x.warehouse_id WHERE x.status='PENDING' AND x.attempts<5 AND x.available_at<=transaction_timestamp() ORDER BY x.available_at,x.id LIMIT 20 FOR UPDATE OF x SKIP LOCKED LOOP
  IF n.contact_email IS NULL OR length(n.contact_email)>320 OR n.contact_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' THEN
   UPDATE public.warehouse_return_notices SET attempts=attempts+1,available_at=transaction_timestamp()+interval '1 hour',last_error_code='RETURN_NOTICE.CONTACT_REQUIRED',status=CASE WHEN attempts>=4 THEN 'FAILED' ELSE 'PENDING' END WHERE warehouse_return_notices.id=n.id;
   CONTINUE;
  END IF;
  t=gen_random_uuid();
  UPDATE public.warehouse_return_notices SET status='SENDING',attempts=attempts+1,claim_token=t,lease_until=transaction_timestamp()+interval '2 minutes' WHERE warehouse_return_notices.id=n.id;
  RETURN QUERY SELECT n.id,n.return_order_id,n.contact_email,t;
 END LOOP;
END $$;
CREATE FUNCTION orca_warehouse_return_notice_outcome(notice uuid,token uuid,outcome text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true)<>'SYSTEM' OR current_setting('app.system_job',true)<>'returns_ingest' OR current_setting('app.orca_action',true)<>'returns.create' OR outcome NOT IN ('DELIVERED','PENDING','FAILED','UNKNOWN') THEN RAISE EXCEPTION 'Restricted return notice outcome required' USING ERRCODE='42501'; END IF;
 UPDATE public.warehouse_return_notices SET status=CASE WHEN outcome='PENDING' AND attempts>=5 THEN 'FAILED' ELSE outcome END,completed_at=CASE WHEN outcome='DELIVERED' THEN transaction_timestamp() ELSE NULL END,last_error_code=CASE WHEN outcome='DELIVERED' THEN NULL WHEN outcome='UNKNOWN' THEN 'RETURN_NOTICE.ACK_UNKNOWN' ELSE 'RETURN_NOTICE.SEND_FAILED' END,available_at=transaction_timestamp()+interval '1 minute',lease_until=NULL WHERE id=notice AND claim_token=token AND status='SENDING';
END $$;
REVOKE ALL ON FUNCTION orca_warehouse_return_notice_claim(),orca_warehouse_return_notice_outcome(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_warehouse_return_notice_claim(),orca_warehouse_return_notice_outcome(uuid,uuid,text) TO orca_worker_app;
CREATE FUNCTION orca_warehouse_return_notice_states(ids uuid[]) RETURNS TABLE("returnId" uuid,state text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT DISTINCT ON (r.id) r.id,n.status FROM public.return_orders r JOIN public.warehouse_return_notices n ON n.return_order_id=r.id JOIN public.outbox_events e ON e.id=n.id WHERE cardinality(ids)<=50 AND r.id=ANY(ids) AND current_setting('app.orca_action',true)='returns.read' AND public.orca_p3_actor(r.tenant_id,r.origin_warehouse_id) ORDER BY r.id,e.created_at DESC,e.id DESC
$$;
REVOKE ALL ON FUNCTION orca_warehouse_return_notice_states(uuid[]) FROM PUBLIC;
DO $$ DECLARE p text; BEGIN FOREACH p IN ARRAY ARRAY['app_user','orca_app'] LOOP IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=p) THEN EXECUTE format('GRANT EXECUTE ON FUNCTION orca_warehouse_return_notice_states(uuid[]) TO %I',p); END IF; END LOOP; END $$;
-- Read both the historical flat payload and the shared V1 shipment envelope.
DO $$ DECLARE d text; fn text; BEGIN FOREACH fn IN ARRAY ARRAY['orca_failed_return_next()','orca_ingest_failed_return(uuid)'] LOOP
 SELECT pg_get_functiondef(fn::regprocedure) INTO d;
 d=replace(d,$a$e.payload->>$a$,$a$coalesce(e.payload->'payload',e.payload)->>$a$);
 IF fn='orca_ingest_failed_return(uuid)' THEN d=replace(d,'SELECT return_order_id INTO result FROM public.return_event_receipts WHERE event_id=e.id;',$a$
 IF e.payload ? 'payload' AND ((e.payload->>'eventId') IS DISTINCT FROM e.id::text OR (e.payload->>'tenantId') IS DISTINCT FROM e.tenant_id::text OR (e.payload->>'warehouseId') IS DISTINCT FROM e.warehouse_id::text OR (e.payload->>'eventType') IS DISTINCT FROM e.type) THEN RAISE EXCEPTION 'Shipment envelope identity mismatch' USING ERRCODE='23514'; END IF;
 SELECT return_order_id INTO result FROM public.return_event_receipts WHERE event_id=e.id;$a$); END IF;
 EXECUTE d;
END LOOP; END $$;
-- These tables are never direct request/worker surfaces, including after legacy
-- bootstrap grants ALL TABLES. Only their migration-owned scoped functions access them.
DO $$ DECLARE t text; owner_name text; BEGIN FOREACH t IN ARRAY ARRAY['return_event_receipts','return_event_failures','warehouse_return_notices'] LOOP
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
 SELECT r.rolname INTO owner_name FROM pg_class c JOIN pg_roles r ON r.oid=c.relowner WHERE c.oid=t::regclass;
 EXECUTE format('CREATE POLICY internal_function_owner ON %I USING (current_user=%L) WITH CHECK (current_user=%L)',t,owner_name,owner_name);
END LOOP; END $$;
CREATE FUNCTION orca_reverse_tracking_failure(shipment uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE s public.shipments;
BEGIN
 SELECT * INTO s FROM public.shipments WHERE id=shipment FOR UPDATE;
 IF session_user<>'orca_worker_app' OR s.direction IS DISTINCT FROM 'RETURN' OR NOT public.orca_dispatch_scope(s.tenant_id,s.warehouse_id) OR s.return_order_id::text IS DISTINCT FROM current_setting('app.job_id',true) OR current_setting('app.orca_action',true)<>'shipment.update' THEN RAISE EXCEPTION 'Scoped reverse required' USING ERRCODE='42501'; END IF;
 UPDATE public.shipments SET tracking_failures=least(tracking_failures+1,1000000) WHERE id=s.id;
 IF s.tracking_failures>=2 THEN INSERT INTO public.operational_exceptions(id,tenant_id,warehouse_id,return_order_id,aggregate_type,aggregate_id,reason_code,status,correlation_id,evidence_refs,updated_at) VALUES(md5(s.id::text||':tracking-failure')::uuid,s.tenant_id,s.warehouse_id,s.return_order_id,'shipment',s.id,'RETURN_TRACKING_UNAVAILABLE','OPEN',s.id::text,jsonb_build_object('shipmentId',s.id,'returnOrderId',s.return_order_id),clock_timestamp()) ON CONFLICT(id) DO NOTHING; END IF;
END $$;
REVOKE ALL ON FUNCTION orca_reverse_tracking_failure(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_reverse_tracking_failure(uuid) TO orca_worker_app;
-- A row-lock command does not grant the booking worker arbitrary return UPDATE.
CREATE FUNCTION orca_reverse_lock_source(source uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r public.return_orders;
BEGIN
 SELECT * INTO r FROM public.return_orders WHERE id=source;
 IF session_user<>'orca_worker_app' OR r.id IS NULL OR NOT public.orca_dispatch_scope(r.tenant_id,r.origin_warehouse_id) OR r.id::text IS DISTINCT FROM current_setting('app.job_id',true) OR current_setting('app.orca_action',true)<>'shipment.create' THEN RAISE EXCEPTION 'Scoped reverse source required' USING ERRCODE='42501'; END IF;
 SELECT * INTO r FROM public.return_orders WHERE id=source FOR UPDATE;
 IF r.arrived_at IS NOT NULL OR r.status NOT IN ('AUTHORIZED','IN_TRANSIT') THEN RAISE EXCEPTION 'Reverse parcel already received' USING ERRCODE='23514'; END IF;
END $$;
REVOKE ALL ON FUNCTION orca_reverse_lock_source(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_reverse_lock_source(uuid) TO orca_worker_app;
-- Pending P3 events from the previous expand phase retain their business/event IDs.
-- Do not rewrite delivery status or invent a successful external acknowledgement.
UPDATE outbox_events e SET payload=jsonb_build_object('eventId',e.id,'eventType',e.type,'schemaVersion',1,'occurredAt',to_char(e.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'recordedAt',to_char(e.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'ownerScope','TENANT','tenantId',e.tenant_id,'warehouseId',e.warehouse_id,'payload',e.payload-'version') WHERE e.owner_scope='TENANT' AND e.tenant_id IS NOT NULL AND e.warehouse_id IS NOT NULL AND e.type IN ('return.requested','return.expected','return.disposition_reminded','lot.recalled') AND NOT (e.payload ? 'eventId');
COMMIT;

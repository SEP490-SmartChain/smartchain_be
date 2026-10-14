BEGIN;
SET LOCAL lock_timeout='10s';
ALTER TABLE dispatch_attempts ADD COLUMN fencing_token uuid;
ALTER TABLE shipments ALTER COLUMN booking_state SET DEFAULT 'INTENT';
-- Widen legacy amount without rounding historical cents; new booking values are integer VND.
ALTER TABLE shipments ALTER COLUMN shipping_fee TYPE numeric(22,2);
INSERT INTO standard_shipment_statuses(code,name,updated_at) VALUES
 ('BOOKING_PENDING','Booking pending',now()),('LABEL_CREATED','Waybill created',now()) ON CONFLICT(code) DO NOTHING;
ALTER TABLE shipments
 ADD COLUMN packing_record_id uuid,
 ADD COLUMN cod_amount_vnd numeric(20,0),
 ADD COLUMN rating_snapshot jsonb,
 ADD COLUMN dispatch_snapshot jsonb,
 ADD COLUMN candidate_index integer NOT NULL DEFAULT 0,
 ADD COLUMN retry_count integer NOT NULL DEFAULT 0,
 ADD COLUMN verify_count integer NOT NULL DEFAULT 0,
 ADD COLUMN next_attempt_at timestamptz NOT NULL DEFAULT now(),
 ADD COLUMN lease_token uuid,
 ADD COLUMN lease_until timestamptz,
 ADD COLUMN version integer NOT NULL DEFAULT 1,
 ADD COLUMN failure_code text;
ALTER TABLE shipments ADD CONSTRAINT shipment_packing_scope_fk
 FOREIGN KEY(tenant_id,packing_record_id,warehouse_id) REFERENCES packing_records(tenant_id,id,warehouse_id) ON DELETE RESTRICT;
ALTER TABLE shipments ADD CONSTRAINT shipment_recovery_bounds CHECK(
 candidate_index>=0 AND retry_count BETWEEN 0 AND 3 AND verify_count>=0 AND version>0
 AND (cod_amount_vnd IS NULL OR cod_amount_vnd>=0)
 AND ((lease_token IS NULL)=(lease_until IS NULL)));
CREATE INDEX shipment_recovery_due_idx ON shipments(next_attempt_at) WHERE active AND packing_record_id IS NOT NULL;
CREATE FUNCTION orca_dispatch_evidence_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' AND NEW.packing_record_id IS NOT NULL THEN
  IF NOT EXISTS(SELECT 1 FROM packing_records p WHERE p.id=NEW.packing_record_id
    AND p.fulfillment_order_id=NEW.fulfillment_order_id AND p.tenant_id=NEW.tenant_id AND p.warehouse_id=NEW.warehouse_id) THEN
   RAISE EXCEPTION 'Shipment packing identity mismatch' USING ERRCODE='23514';
  END IF;
  IF NEW.cod_amount_vnd IS NULL OR NEW.rating_snapshot IS NULL OR NEW.dispatch_snapshot IS NULL THEN
   RAISE EXCEPTION 'Dispatch requires frozen evidence and COD' USING ERRCODE='23514';
  END IF;
 END IF;
 IF TG_OP='UPDATE' AND OLD.packing_record_id IS NOT NULL AND
   (NEW.tenant_id,NEW.fulfillment_order_id,NEW.warehouse_id,NEW.packing_record_id,NEW.carrier_account_id,NEW.carrier_id,NEW.service_id,
     NEW.booking_ref,NEW.cod_amount_vnd,NEW.seller_freight_snapshot_vnd,NEW.purchase_expected_fee_vnd,NEW.rating_snapshot,NEW.dispatch_snapshot,NEW.chargeable_weight_g,NEW.shipping_fee)
   IS DISTINCT FROM
   (OLD.tenant_id,OLD.fulfillment_order_id,OLD.warehouse_id,OLD.packing_record_id,OLD.carrier_account_id,OLD.carrier_id,OLD.service_id,
     OLD.booking_ref,OLD.cod_amount_vnd,OLD.seller_freight_snapshot_vnd,OLD.purchase_expected_fee_vnd,OLD.rating_snapshot,OLD.dispatch_snapshot,OLD.chargeable_weight_g,OLD.shipping_fee) THEN
   RAISE EXCEPTION 'Frozen dispatch evidence is immutable' USING ERRCODE='23514';
 END IF;
 IF TG_OP='UPDATE' AND OLD.packing_record_id IS NOT NULL AND OLD.tracking_number IS NOT NULL AND NEW.tracking_number IS DISTINCT FROM OLD.tracking_number THEN
  RAISE EXCEPTION 'Confirmed tracking identity is immutable' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_dispatch_evidence_guard BEFORE INSERT OR UPDATE ON shipments FOR EACH ROW EXECUTE FUNCTION orca_dispatch_evidence_guard();
CREATE FUNCTION orca_dispatch_packing_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM shipments s WHERE s.packing_record_id=OLD.id) AND
 (NEW.id,NEW.tenant_id,NEW.fulfillment_order_id,NEW.warehouse_id,NEW.actual_weight_g,NEW.actual_length_cm,NEW.actual_width_cm,NEW.actual_height_cm,NEW.packed_at,NEW.content_verified_at,NEW.version)
 IS DISTINCT FROM
 (OLD.id,OLD.tenant_id,OLD.fulfillment_order_id,OLD.warehouse_id,OLD.actual_weight_g,OLD.actual_length_cm,OLD.actual_width_cm,OLD.actual_height_cm,OLD.packed_at,OLD.content_verified_at,OLD.version) THEN
 RAISE EXCEPTION 'Packing evidence is frozen by dispatch intent' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_dispatch_packing_guard BEFORE UPDATE ON packing_records FOR EACH ROW EXECUTE FUNCTION orca_dispatch_packing_guard();
-- Preserve existing records. New worker intents always carry explicit packing/COD/evidence.
CREATE FUNCTION orca_dispatch_scope(seller uuid,warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT session_user='orca_worker_app'
 AND current_setting('app.actor_scope',true)='SYSTEM'
 AND current_setting('app.system_job',true)='dispatch_booking'
 AND nullif(current_setting('app.seller_user',true),'') IS NULL
 AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND current_setting('app.orca_action',true) IN ('shipment.read','shipment.create','shipment.update')
 AND EXISTS(SELECT 1 FROM public.packing_records p
   WHERE p.id::text=current_setting('app.job_id',true)
   AND p.tenant_id::text=current_setting('app.current_tenant',true)
   AND p.content_verified_at IS NOT NULL AND p.packed_at IS NOT NULL
   AND (seller IS NULL OR p.tenant_id=seller)
   AND (warehouse IS NULL OR p.warehouse_id=warehouse))
$$;
REVOKE ALL ON FUNCTION orca_dispatch_scope(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_dispatch_scope(uuid,uuid) TO PUBLIC;
-- Only monetary allocation evidence for the current package's parent; no customer data.
CREATE FUNCTION orca_dispatch_order_amounts() RETURNS TABLE(id uuid,sequence_no integer,cod_vnd text,item_value_vnd text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT f.id,f.sequence_no,trim_scale(f.cod_amount)::text,trim_scale(coalesce(sum(i.qty*oi.unit_price),0))::text
 FROM public.packing_records p JOIN public.fulfillment_orders own ON own.id=p.fulfillment_order_id
 JOIN public.fulfillment_orders f ON f.parent_order_id=own.parent_order_id AND f.tenant_id=p.tenant_id
 LEFT JOIN public.fulfillment_order_items i ON i.fulfillment_order_id=f.id AND i.tenant_id=f.tenant_id
 LEFT JOIN public.order_items oi ON oi.id=i.parent_order_item_id AND oi.tenant_id=f.tenant_id
 WHERE p.id::text=current_setting('app.job_id',true) AND public.orca_dispatch_scope(p.tenant_id,p.warehouse_id)
 GROUP BY f.id,f.sequence_no,f.cod_amount
$$;
REVOKE ALL ON FUNCTION orca_dispatch_order_amounts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_dispatch_order_amounts() TO orca_worker_app;
-- Preserve all policies for unrelated jobs/actors. Scoped CASE prevents legacy SYSTEM
-- checks raising before the explicit packing-bound grant is evaluated.
DO $$ DECLARE r record; p record; scope text; discovery text; qual text; check_qual text; BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('packing_records','tenant_id','warehouse_id','r'),
  ('fulfillment_orders','tenant_id','warehouse_id','rw'),
  ('fulfillment_order_items','tenant_id','warehouse_id','r'),
  ('orders','tenant_id','NULL::uuid','r'),
  ('order_items','tenant_id','NULL::uuid','r'),
  ('tenants','id','NULL::uuid','r'),
  ('seller_contracts','tenant_id','NULL::uuid','r'),
  ('warehouses','NULL::uuid','id','r'),
  ('carrier_accounts','NULL::uuid','warehouse_id','r'),
  ('carriers','NULL::uuid','NULL::uuid','r'),
  ('carrier_services','NULL::uuid','NULL::uuid','r'),
  ('carrier_zones','NULL::uuid','NULL::uuid','r'),
  ('carrier_rate_cards','NULL::uuid','NULL::uuid','r'),
  ('seller_freight_tariff_versions','NULL::uuid','NULL::uuid','r'),
  ('seller_freight_tariff_lines','NULL::uuid','NULL::uuid','r'),
  ('routing_rules','tenant_id','warehouse_id','r'),
  ('routing_rule_versions','tenant_id','NULL::uuid','r'),
  ('dispatch_decisions','tenant_id','warehouse_id','ra'),
  ('dispatch_attempts','tenant_id','warehouse_id','raw'),
  ('shipments','tenant_id','warehouse_id','raw'),
  ('billable_events','tenant_id','NULL::uuid','ra'),
  ('operational_exceptions','tenant_id','warehouse_id','ra'),
  ('outbox_events','tenant_id','warehouse_id','rw')
 ) AS t(table_name,seller_column,warehouse_column,commands) LOOP
  scope=format('public.orca_dispatch_scope(%s,%s)',r.seller_column,r.warehouse_column);
  FOR p IN SELECT polname,polcmd,pg_get_expr(polqual,polrelid) qual,pg_get_expr(polwithcheck,polrelid) check_qual
   FROM pg_policy WHERE polrelid=r.table_name::regclass LOOP
   IF strpos(r.commands,p.polcmd::text)=0 THEN CONTINUE; END IF;
   discovery='false';
   IF r.table_name='outbox_events' AND p.polcmd='r' THEN
    discovery='session_user=''orca_worker_app'' AND current_setting(''app.actor_scope'',true)=''SYSTEM'' AND current_setting(''app.orca_action'',true)=''outbox.read'' AND nullif(current_setting(''app.job_id'',true),'''') IS NULL AND nullif(current_setting(''app.current_tenant'',true),'''') IS NULL AND nullif(current_setting(''app.seller_user'',true),'''') IS NULL AND nullif(current_setting(''app.platform_user'',true),'''') IS NULL AND owner_scope=''TENANT'' AND type=''package.packed'' AND tenant_id IS NOT NULL';
   END IF;
   IF r.table_name='shipments' AND p.polcmd='r' THEN
    discovery='session_user=''orca_worker_app'' AND current_setting(''app.actor_scope'',true)=''SYSTEM'' AND current_setting(''app.orca_action'',true)=''shipment.read'' AND nullif(current_setting(''app.job_id'',true),'''') IS NULL AND nullif(current_setting(''app.current_tenant'',true),'''') IS NULL AND nullif(current_setting(''app.seller_user'',true),'''') IS NULL AND nullif(current_setting(''app.platform_user'',true),'''') IS NULL AND active AND packing_record_id IS NOT NULL AND booking_state IN (''INTENT'',''REQUESTED'',''UNKNOWN'',''CONFIRMED'') AND next_attempt_at<=CURRENT_TIMESTAMP';
   END IF;
   qual=format('CASE WHEN current_setting(''app.system_job'',true)=''dispatch_booking'' THEN (%s OR (%s)) ELSE (%s) END',scope,discovery,coalesce(p.qual,'false'));
   check_qual=format('CASE WHEN current_setting(''app.system_job'',true)=''dispatch_booking'' THEN %s ELSE (%s) END',scope,coalesce(p.check_qual,p.qual,'false'));
   IF p.polcmd='r' THEN EXECUTE format('ALTER POLICY %I ON %I USING (%s)',p.polname,r.table_name,qual);
   ELSIF p.polcmd='a' THEN EXECUTE format('ALTER POLICY %I ON %I WITH CHECK (%s)',p.polname,r.table_name,check_qual);
   ELSE EXECUTE format('ALTER POLICY %I ON %I USING (%s) WITH CHECK (%s)',p.polname,r.table_name,qual,check_qual); END IF;
  END LOOP;
 END LOOP;
END $$;
GRANT SELECT ON packing_records,fulfillment_orders,fulfillment_order_items,orders,order_items,tenants,seller_contracts,
 warehouses,carrier_accounts,carriers,carrier_services,carrier_zones,carrier_rate_cards,
 seller_freight_tariff_versions,seller_freight_tariff_lines,routing_rules,routing_rule_versions,dispatch_decisions,dispatch_attempts,
 shipments,billable_events,operational_exceptions,outbox_events TO orca_worker_app;
GRANT INSERT ON shipments,dispatch_attempts,dispatch_decisions,billable_events,operational_exceptions TO orca_worker_app;
GRANT UPDATE(status,version,updated_at) ON fulfillment_orders TO orca_worker_app;
GRANT UPDATE(booking_state,outcome,duration_ms,lookup_evidence,updated_at) ON dispatch_attempts TO orca_worker_app;
GRANT UPDATE(booking_state,tracking_number,label_url,status,active,candidate_index,retry_count,verify_count,
 next_attempt_at,lease_token,lease_until,version,failure_code,updated_at) ON shipments TO orca_worker_app;
GRANT UPDATE(status,published_at,available_at,attempts,last_error,updated_at) ON outbox_events TO orca_worker_app;
-- Narrow metadata function: Ops health access does not grant SELECT of encrypted accounts.
CREATE FUNCTION orca_dispatch_defer_event(event_id uuid,reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'SYSTEM'
 OR current_setting('app.system_job',true) IS DISTINCT FROM 'dispatch_booking' OR current_setting('app.orca_action',true) IS DISTINCT FROM 'outbox.read'
 OR nullif(current_setting('app.job_id',true),'') IS NOT NULL OR nullif(current_setting('app.current_tenant',true),'') IS NOT NULL
 OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL
 OR reason IS NULL OR reason !~ '^[A-Z0-9_.]{1,100}$' THEN RAISE EXCEPTION 'Invalid event recovery context' USING ERRCODE='42501'; END IF;
 UPDATE public.outbox_events SET attempts=least(attempts+1,1000000),last_error=reason,
 available_at=now()+make_interval(secs=>least(300,5*power(2,least(attempts,6)))::integer),updated_at=now()
 WHERE id=event_id AND owner_scope='TENANT' AND tenant_id IS NOT NULL AND type='package.packed' AND status='PENDING';
END $$;
REVOKE ALL ON FUNCTION orca_dispatch_defer_event(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_dispatch_defer_event(uuid,text) TO orca_worker_app;
CREATE FUNCTION orca_dispatch_health_directory() RETURNS TABLE(
 account_id uuid,carrier_id uuid,warehouse_id uuid,environment "DeploymentEnvironment",status "CarrierAccountStatus")
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT a.id,a.carrier_id,a.warehouse_id,a.environment,a.status FROM public.carrier_accounts a
 WHERE current_setting('app.actor_scope',true)='PLATFORM'
 AND current_setting('app.orca_action',true)='integration_health.read'
 AND nullif(current_setting('app.seller_user',true),'') IS NULL
 AND public.orca_has_platform_role(ARRAY['ORCA_ADMIN','OPS_DISPATCHER'])
 AND public.orca_warehouse_allowed(a.warehouse_id)
 AND a.status<>'REVOKED'
$$;
REVOKE ALL ON FUNCTION orca_dispatch_health_directory() FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN
  GRANT EXECUTE ON FUNCTION orca_dispatch_health_directory() TO app_user;
 END IF;
END $$;
COMMIT;

-- D03 / C11: reverse waybill cancellation (UC-101 / SS-1307).
-- Keeps the existing public entry point and OUTBOUND behavior; adds a RETURN branch bound to
-- the return case (authorized, reverse parcel present, not arrived, not picked up), extends the
-- dispatch recovery discovery predicate to the cancel states, and voids the return-freight fee
-- once for a positively cancelled reverse waybill. No state/endpoint is invented.
BEGIN;

CREATE OR REPLACE FUNCTION orca_request_waybill_cancel(p_shipment_id uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE s public.shipments%ROWTYPE; fulfillment_status text;
BEGIN
 IF session_user NOT IN ('app_user','orca_app')
  OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'PLATFORM'
  OR current_setting('app.orca_action',true) IS DISTINCT FROM 'shipment.update'
  OR nullif(current_setting('app.platform_user',true),'') IS NULL
  OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
  OR NOT public.orca_has_platform_role(ARRAY['OPS_DISPATCHER','ORCA_ADMIN']) THEN
  RAISE EXCEPTION 'Invalid waybill cancellation context' USING ERRCODE='42501';
 END IF;
 SELECT * INTO s FROM public.shipments WHERE id=p_shipment_id FOR UPDATE;
 IF NOT FOUND OR NOT public.orca_warehouse_allowed(s.warehouse_id) THEN
  RAISE EXCEPTION 'SHIPMENT_NOT_FOUND' USING ERRCODE='P0002';
 END IF;
 IF s.booking_state::text='CANCELLED' THEN RETURN 'ALREADY_CANCELLED'; END IF;
 IF s.booking_state::text='CANCEL_REQUESTED' THEN RETURN 'ALREADY_REQUESTED'; END IF;
 IF s.booking_state::text='CANCEL_UNKNOWN' THEN
  -- An explicit operator retry must also reset the bounded retry counter, otherwise the relay
  -- predicate (verify_count < 5) keeps excluding the shipment and RETRY_SCHEDULED would lie.
  UPDATE public.shipments SET next_attempt_at=now(),verify_count=0,version=version+1,updated_at=now() WHERE id=s.id;
  RETURN 'RETRY_SCHEDULED';
 END IF;
 IF s.direction::text='OUTBOUND' THEN
  -- UC-101 precondition: the outbound parcel has not been handed over to the carrier.
  SELECT status::text INTO fulfillment_status FROM public.fulfillment_orders
   WHERE id=s.fulfillment_order_id AND tenant_id=s.tenant_id;
  IF s.booking_state::text<>'CONFIRMED' OR NOT s.active
   OR s.tracking_number IS NULL OR s.status<>'LABEL_CREATED'
   OR fulfillment_status IS DISTINCT FROM 'LABEL_CREATED' THEN
   RAISE EXCEPTION 'SHIPMENT_NOT_CANCELLABLE' USING ERRCODE='23514';
  END IF;
 ELSIF s.direction::text='RETURN' THEN
  -- A reverse waybill can only be cancelled before any carrier handover/arrival evidence.
  IF s.return_order_id IS NULL OR s.booking_state::text<>'CONFIRMED' OR NOT s.active
   OR s.tracking_number IS NULL OR s.status<>'LABEL_CREATED'
   OR s.picked_up_at IS NOT NULL OR s.delivered_at IS NOT NULL THEN
   RAISE EXCEPTION 'SHIPMENT_NOT_CANCELLABLE' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM public.return_orders ro
   WHERE ro.id=s.return_order_id AND ro.tenant_id=s.tenant_id
    AND ro.origin_warehouse_id=s.warehouse_id
    AND ro.status IN ('AUTHORIZED','IN_TRANSIT')
    AND ro.arrived_at IS NULL
    AND ro.authorized_by_platform_user_id IS NOT NULL
    AND ro.reverse_parcel IS NOT NULL;
  IF NOT FOUND THEN
   RAISE EXCEPTION 'SHIPMENT_NOT_CANCELLABLE' USING ERRCODE='23514';
  END IF;
 ELSE
  RAISE EXCEPTION 'SHIPMENT_NOT_CANCELLABLE' USING ERRCODE='23514';
 END IF;
 UPDATE public.shipments SET booking_state='CANCEL_REQUESTED',failure_code=NULL,next_attempt_at=now(),
  version=version+1,updated_at=now() WHERE id=s.id;
 RETURN 'REQUESTED';
END $$;
REVOKE ALL ON FUNCTION orca_request_waybill_cancel(uuid) FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN GRANT EXECUTE ON FUNCTION orca_request_waybill_cancel(uuid) TO app_user; END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='orca_app') THEN GRANT EXECUTE ON FUNCTION orca_request_waybill_cancel(uuid) TO orca_app; END IF;
END $$;

CREATE OR REPLACE FUNCTION orca_dispatch_void_freight(p_shipment_id uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE s public.shipments%ROWTYPE; fee public.billable_events%ROWTYPE; inserted integer;
BEGIN
 SELECT * INTO s FROM public.shipments WHERE id=p_shipment_id;
 IF NOT FOUND OR session_user<>'orca_worker_app'
  OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'SYSTEM'
  OR current_setting('app.system_job',true) IS DISTINCT FROM 'dispatch_booking'
  OR current_setting('app.orca_action',true) IS DISTINCT FROM 'shipment.update'
  OR current_setting('app.job_id',true) IS DISTINCT FROM
     (CASE WHEN s.direction::text='RETURN' THEN s.return_order_id::text ELSE s.packing_record_id::text END)
  OR current_setting('app.current_tenant',true) IS DISTINCT FROM s.tenant_id::text
  OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
  OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL
  OR s.booking_state::text<>'CANCELLED' THEN
  RAISE EXCEPTION 'Invalid freight reversal context' USING ERRCODE='42501';
 END IF;
 IF s.direction::text='RETURN' THEN
  SELECT * INTO fee FROM public.billable_events
   WHERE tenant_id=s.tenant_id AND fee_type='FREIGHT' AND ref_type='RETURN_ORDER'
    AND ref_id=s.return_order_id AND component_key='return-freight';
 ELSE
  SELECT * INTO fee FROM public.billable_events
   WHERE tenant_id=s.tenant_id AND fee_type='FREIGHT' AND ref_type='PACKING_RECORD'
    AND ref_id=s.packing_record_id AND component_key='outbound-freight';
 END IF;
 IF NOT FOUND THEN RETURN 'NO_FEE'; END IF;
 INSERT INTO public.freight_fee_reversals(id,tenant_id,billable_event_id,shipment_id,amount_vnd,reason)
  VALUES(gen_random_uuid(),s.tenant_id,fee.id,s.id,fee.amount_vnd,'WAYBILL_CANCELLED')
  ON CONFLICT(tenant_id,billable_event_id) DO NOTHING;
 GET DIAGNOSTICS inserted = ROW_COUNT;
 RETURN CASE WHEN inserted=1 THEN 'VOIDED' ELSE 'ALREADY_VOIDED' END;
END $$;
REVOKE ALL ON FUNCTION orca_dispatch_void_freight(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_dispatch_void_freight(uuid) TO orca_worker_app;

-- The worker role deliberately has no UPDATE privilege on return_orders, but a race-safe reverse
-- cancel recheck must lock the return case row. A narrow SECURITY DEFINER function grants only
-- that read-plus-lock for the caller's own dispatch_booking job; it cannot write the row.
CREATE FUNCTION orca_reverse_cancel_eligibility(p_return uuid,p_tenant uuid,p_warehouse uuid)
RETURNS TABLE(arrived_at timestamptz,status text,authorized boolean,has_parcel boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF session_user<>'orca_worker_app'
  OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'SYSTEM'
  OR current_setting('app.system_job',true) IS DISTINCT FROM 'dispatch_booking'
  OR current_setting('app.orca_action',true) IS DISTINCT FROM 'shipment.update'
  OR current_setting('app.job_id',true) IS DISTINCT FROM p_return::text
  OR current_setting('app.current_tenant',true) IS DISTINCT FROM p_tenant::text
  OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
  OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL
  OR NOT public.orca_dispatch_scope(p_tenant,p_warehouse) THEN
  RAISE EXCEPTION 'Invalid reverse cancellation recheck context' USING ERRCODE='42501';
 END IF;
 RETURN QUERY
  SELECT r.arrived_at,r.status::text,(r.authorized_by_platform_user_id IS NOT NULL),
   (r.reverse_parcel IS NOT NULL)
  FROM public.return_orders r
  WHERE r.id=p_return AND r.tenant_id=p_tenant AND r.origin_warehouse_id=p_warehouse
  FOR UPDATE;
END $$;
REVOKE ALL ON FUNCTION orca_reverse_cancel_eligibility(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_reverse_cancel_eligibility(uuid,uuid,uuid) TO orca_worker_app;

-- Shipment discovery for dispatch_booking must include operator cancellation states so the worker
-- can see/replay the request. The existing policy expression (resource/role/warehouse + P3 actor
-- branches) is preserved verbatim; the dispatch_booking branch is only widened via an additional
-- OR so returns/recall/trace and order-cancellation reads keep working.
DO $$
DECLARE p record; discovery text;
BEGIN
 discovery := 'session_user=''orca_worker_app'' AND current_setting(''app.actor_scope'',true)=''SYSTEM'''
  ||' AND current_setting(''app.orca_action'',true)=''shipment.read'''
  ||' AND nullif(current_setting(''app.job_id'',true),'''') IS NULL'
  ||' AND nullif(current_setting(''app.current_tenant'',true),'''') IS NULL'
  ||' AND nullif(current_setting(''app.seller_user'',true),'''') IS NULL'
  ||' AND nullif(current_setting(''app.platform_user'',true),'''') IS NULL'
  ||' AND active AND packing_record_id IS NOT NULL'
  ||' AND booking_state IN (''INTENT'',''REQUESTED'',''UNKNOWN'',''CONFIRMED'',''CANCEL_REQUESTED'',''CANCEL_UNKNOWN'')'
  ||' AND next_attempt_at<=CURRENT_TIMESTAMP';
 FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) old_qual FROM pg_policy
  WHERE polrelid='public.shipments'::regclass AND polcmd::text='r' LOOP
  EXECUTE format(
   'ALTER POLICY %I ON public.shipments USING ((%s) OR (current_setting(''app.system_job'',true)=''dispatch_booking'' AND (%s)))',
   p.polname,p.old_qual,discovery);
 END LOOP;
END $$;

COMMIT;

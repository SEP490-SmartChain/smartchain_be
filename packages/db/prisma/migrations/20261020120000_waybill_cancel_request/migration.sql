-- SS-1315 / UC-101: an Ops Dispatcher or ORCA Admin requests cancellation of a confirmed waybill.
-- The request is persisted as the shipment state CANCEL_REQUESTED (the dispatch relay already scans
-- shipments); the worker then calls the carrier and only a positive confirmation reaches CANCELLED.
-- One SECURITY DEFINER function owns the transition so the API role gets no general shipment write.
BEGIN;

CREATE FUNCTION orca_request_waybill_cancel(p_shipment_id uuid) RETURNS text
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
  -- Operator asks for an immediate re-check of an uncertain cancellation.
  UPDATE public.shipments SET next_attempt_at=now(),version=version+1,updated_at=now() WHERE id=s.id;
  RETURN 'RETRY_SCHEDULED';
 END IF;
 SELECT status::text INTO fulfillment_status FROM public.fulfillment_orders
  WHERE id=s.fulfillment_order_id AND tenant_id=s.tenant_id;
 -- UC-101 precondition: the parcel has not been handed over to the carrier.
 IF s.booking_state::text<>'CONFIRMED' OR NOT s.active OR s.direction::text<>'OUTBOUND'
  OR s.tracking_number IS NULL OR s.status<>'LABEL_CREATED' OR fulfillment_status IS DISTINCT FROM 'LABEL_CREATED' THEN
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

COMMIT;

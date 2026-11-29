BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.orca_p4_parent_ready(parent public.orders) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $$
  SELECT (parent.status IN ('ALLOCATED', 'DISPATCHED') OR (
    (parent.excel_ship_policy IS NOT NULL OR parent.dispatch_mode IS NOT DISTINCT FROM 'SELLER_REVIEW')
      AND parent.status IN ('IN_TRANSIT', 'PARTIALLY_DELIVERED')
  )) AND parent.hold_reason IS NULL
$$;

CREATE TABLE public.packed_seller_dispatch_reviews (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  order_id uuid NOT NULL,
  fulfillment_order_id uuid NOT NULL,
  packing_record_id uuid NOT NULL REFERENCES public.packing_records(id),
  order_version integer NOT NULL,
  packing_version integer NOT NULL,
  reason text NOT NULL CHECK (reason IN ('PRICE_CHANGED', 'SERVICE_UNAVAILABLE')),
  previous_amount_vnd numeric(20,0) NOT NULL,
  previous_carrier_name text,
  previous_service_name text,
  offers jsonb NOT NULL CHECK (jsonb_typeof(offers) = 'array'),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  approved_option_id uuid,
  approved_at timestamptz,
  approved_by uuid,
  CONSTRAINT packed_seller_dispatch_reviews_tenant_id_order_id_fkey
    FOREIGN KEY (tenant_id, order_id) REFERENCES public.orders(tenant_id, id) ON DELETE RESTRICT,
  CHECK ((approved_at IS NULL) = (approved_option_id IS NULL)
    AND (approved_at IS NULL) = (approved_by IS NULL))
);
CREATE INDEX packed_dispatch_review_latest_idx ON public.packed_seller_dispatch_reviews
  (packing_record_id, created_at DESC, id DESC);
CREATE INDEX packed_dispatch_review_order_idx ON public.packed_seller_dispatch_reviews (tenant_id, order_id);
ALTER TABLE public.packed_seller_dispatch_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.packed_seller_dispatch_reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY orca_read_guard ON public.packed_seller_dispatch_reviews
  AS RESTRICTIVE USING (false) WITH CHECK (false);

CREATE FUNCTION public.orca_dispatch_review_subject()
RETURNS TABLE(packing_id uuid, packing_version integer, tenant_id uuid,
  parcel_id uuid, warehouse_id uuid, parcel_number integer, order_id uuid, order_code text, order_version integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT p.id, p.version, p.tenant_id, f.id, f.warehouse_id, f.sequence_no, o.id, o.external_order_code, o.version
  FROM public.packing_records p
  JOIN public.fulfillment_orders f ON (f.tenant_id, f.id) = (p.tenant_id, p.fulfillment_order_id)
  JOIN public.orders o ON (o.tenant_id, o.id) = (f.tenant_id, f.parent_order_id)
  WHERE session_user = 'orca_worker_app'
    AND current_setting('app.actor_scope', true) = 'SYSTEM'
    AND current_setting('app.system_job', true) = 'dispatch_booking'
    AND current_setting('app.orca_action', true) IN ('shipment.read', 'shipment.create', 'shipment.update')
    AND p.id = nullif(current_setting('app.job_id', true), '')::uuid
    AND p.tenant_id = nullif(current_setting('app.current_tenant', true), '')::uuid
    AND o.dispatch_mode = 'SELLER_REVIEW'
    AND public.orca_p4_parent_ready(o)
    AND p.packed_at IS NOT NULL AND p.content_verified_at IS NOT NULL
$$;

CREATE FUNCTION public.orca_read_packed_dispatch_terms() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT jsonb_build_object('deliveryTier', first.delivery_tier, 'estimated', terms.item,
    'approved', approved.item)
  FROM public.orca_dispatch_review_subject() subject
  JOIN public.seller_dispatch_options first ON (first.tenant_id, first.order_id) = (subject.tenant_id, subject.order_id)
    AND first.approved_at IS NOT NULL
  CROSS JOIN LATERAL (SELECT item FROM jsonb_array_elements(first.parcels) item
    WHERE item->>'parcelRef' = subject.parcel_id::text AND item->>'warehouseId' = subject.warehouse_id::text) terms
  LEFT JOIN LATERAL (
    SELECT review.approved_option_id, review.offers
    FROM public.packed_seller_dispatch_reviews review
    WHERE review.packing_record_id = subject.packing_id
      AND review.packing_version = subject.packing_version
      AND review.approved_at IS NOT NULL
    ORDER BY review.created_at DESC, review.id DESC LIMIT 1
  ) last ON true
  LEFT JOIN LATERAL (
    SELECT offer.value AS item FROM jsonb_array_elements(last.offers) AS offer(value)
    WHERE offer.value->>'optionRef' = last.approved_option_id::text
  ) approved ON true
$$;

CREATE FUNCTION public.orca_stage_packed_dispatch_review(
  expected_order integer, expected_packing integer, reason_code text, new_offers jsonb, expires timestamptz
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE subject record; prior public.packed_seller_dispatch_reviews; first_terms jsonb; event_id uuid;
BEGIN
  SELECT * INTO subject FROM public.orca_dispatch_review_subject();
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM public.orders o WHERE (o.tenant_id, o.id) = (subject.tenant_id, subject.order_id) FOR UPDATE;
  SELECT * INTO subject FROM public.orca_dispatch_review_subject();
  IF NOT FOUND OR subject.order_version <> expected_order OR subject.packing_version <> expected_packing
    OR EXISTS (SELECT 1 FROM public.shipments s WHERE (s.tenant_id, s.packing_record_id) = (subject.tenant_id, subject.packing_id)
      AND s.direction = 'OUTBOUND' AND s.active) THEN RETURN false; END IF;
  first_terms := public.orca_read_packed_dispatch_terms();
  IF first_terms IS NULL OR reason_code NOT IN ('PRICE_CHANGED', 'SERVICE_UNAVAILABLE')
    OR jsonb_typeof(new_offers) IS DISTINCT FROM 'array' OR expires <= clock_timestamp() THEN
    RETURN false;
  END IF;
  SELECT * INTO prior FROM public.packed_seller_dispatch_reviews r
    WHERE r.packing_record_id = subject.packing_id ORDER BY r.created_at DESC, r.id DESC LIMIT 1;
  IF prior.id IS NOT NULL AND prior.approved_at IS NULL AND prior.reason = reason_code
    AND prior.packing_version = expected_packing
    AND (SELECT jsonb_agg(item - 'optionRef') FROM jsonb_array_elements(prior.offers) item)
      IS NOT DISTINCT FROM (SELECT jsonb_agg(item - 'optionRef') FROM jsonb_array_elements(new_offers) item) THEN
    UPDATE public.packed_seller_dispatch_reviews
      SET order_version = expected_order, expires_at = expires
      WHERE id = prior.id;
    RETURN true;
  END IF;
  event_id := gen_random_uuid();
  first_terms := coalesce(nullif(first_terms->'approved', 'null'::jsonb), first_terms->'estimated');
  INSERT INTO public.packed_seller_dispatch_reviews
    (id, tenant_id, order_id, fulfillment_order_id, packing_record_id, order_version, packing_version,
     reason, previous_amount_vnd, previous_carrier_name, previous_service_name, offers, expires_at)
  VALUES (event_id, subject.tenant_id, subject.order_id, subject.parcel_id, subject.packing_id,
    expected_order, expected_packing, reason_code, (first_terms->>'amountVnd')::numeric,
    first_terms->>'carrierName', first_terms->>'serviceName', new_offers, expires);
  IF jsonb_array_length(new_offers) > 0 THEN
    INSERT INTO public.outbox_events
      (id, tenant_id, owner_scope, aggregate_type, aggregate_id, type, payload, updated_at)
    VALUES (event_id, subject.tenant_id, 'TENANT', 'shipment', subject.packing_id, 'shipment.seller_review_required',
      jsonb_strip_nulls(jsonb_build_object('orderId', subject.order_id, 'fulfillmentOrderId', subject.parcel_id,
      'orderCode', subject.order_code, 'parcelNumber', subject.parcel_number, 'reason', reason_code,
      'previousCarrierName', first_terms->>'carrierName', 'previousServiceName', first_terms->>'serviceName',
      'previousAmountVnd', first_terms->>'amountVnd',
      'amountVnd', CASE WHEN reason_code = 'PRICE_CHANGED' THEN new_offers->0->>'amountVnd' END)), now());
  END IF;
  RETURN true;
END $$;

CREATE FUNCTION public.orca_seller_dispatch_review(target_order uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE seller uuid := nullif(current_setting('app.current_tenant', true), '')::uuid;
        target public.orders;
        result jsonb;
BEGIN
  IF current_setting('app.actor_scope', true) IS DISTINCT FROM 'TENANT'
    OR current_setting('app.orca_action', true) NOT IN ('orders.read', 'orders.update')
    OR nullif(current_setting('app.api_key_id', true), '') IS NOT NULL
    OR public.orca_has_seller_role(ARRAY['SELLER_OWNER']) IS NOT TRUE THEN
    RAISE EXCEPTION 'Seller Owner order scope required' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO target FROM public.orders o WHERE (o.tenant_id, o.id) = (seller, target_order);
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('fulfillmentOrderId', r.fulfillment_order_id,
    'parcelNumber', f.sequence_no, 'reviewRef', r.id, 'reason', r.reason,
    'previousAmountVnd', r.previous_amount_vnd::text, 'previousCarrierName', r.previous_carrier_name,
    'previousServiceName', r.previous_service_name, 'options', coalesce((
      SELECT jsonb_agg(jsonb_build_object('optionRef', item->>'optionRef', 'carrierName', item->>'carrierName',
        'serviceName', item->>'serviceName', 'amountVnd', item->>'amountVnd',
        'codVnd', CASE WHEN target.excel_ship_policy = 'CUSTOMER_CARRIER_QUOTE' THEN item->>'codVnd' END))
      FROM jsonb_array_elements(r.offers) item
    ), '[]'::jsonb), 'expiresAt', to_char(r.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
    ORDER BY f.sequence_no), '[]'::jsonb) INTO result
  FROM public.fulfillment_orders f
  JOIN public.packing_records p ON (p.tenant_id, p.fulfillment_order_id) = (f.tenant_id, f.id)
  CROSS JOIN LATERAL (
    SELECT * FROM public.packed_seller_dispatch_reviews review WHERE review.packing_record_id = p.id
      AND review.packing_version = p.version
    ORDER BY review.created_at DESC, review.id DESC LIMIT 1
  ) r
  WHERE (f.tenant_id, f.parent_order_id) = (seller, target_order) AND r.approved_at IS NULL
    AND public.orca_p4_parent_ready(target)
    AND NOT EXISTS (SELECT 1 FROM public.shipments s WHERE (s.tenant_id, s.packing_record_id) = (seller, p.id)
      AND s.direction = 'OUTBOUND' AND s.active);
  RETURN jsonb_build_object('awaitingInitial', target.dispatch_mode IS NOT DISTINCT FROM 'SELLER_REVIEW'
    AND target.status = 'ALLOCATED' AND target.hold_reason IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.seller_dispatch_options approved
      WHERE (approved.tenant_id, approved.order_id) = (seller, target_order) AND approved.approved_at IS NOT NULL),
    'parcels', result);
END $$;

CREATE FUNCTION public.orca_confirm_packed_dispatch_review(target_order uuid, review_ref uuid, option_ref uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE seller uuid := nullif(current_setting('app.current_tenant', true), '')::uuid;
        owner uuid := nullif(current_setting('app.seller_user', true), '')::uuid;
        target public.orders;
        review public.packed_seller_dispatch_reviews;
        packing public.packing_records;
        markup_version integer;
BEGIN
  IF current_setting('app.actor_scope', true) IS DISTINCT FROM 'TENANT'
    OR current_setting('app.orca_action', true) IS DISTINCT FROM 'orders.update'
    OR nullif(current_setting('app.api_key_id', true), '') IS NOT NULL
    OR public.orca_has_seller_role(ARRAY['SELLER_OWNER']) IS NOT TRUE THEN
    RAISE EXCEPTION 'Seller Owner order scope required' USING ERRCODE = '42501';
  END IF;
  SELECT version INTO STRICT markup_version FROM public.freight_markup_settings WHERE id = 1 FOR SHARE;
  SELECT * INTO target FROM public.orders o WHERE (o.tenant_id, o.id) = (seller, target_order) FOR UPDATE;
  IF NOT FOUND OR target.dispatch_mode IS DISTINCT FROM 'SELLER_REVIEW'
    OR public.orca_p4_parent_ready(target) IS NOT TRUE THEN RETURN false; END IF;
  SELECT * INTO review FROM public.packed_seller_dispatch_reviews r
    WHERE (r.tenant_id, r.order_id, r.id) = (seller, target_order, review_ref) FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF review.approved_at IS NOT NULL THEN RETURN review.approved_option_id = option_ref; END IF;
  SELECT * INTO packing FROM public.packing_records p
    WHERE (p.tenant_id, p.id) = (seller, review.packing_record_id) FOR SHARE;
  IF packing.id IS NULL OR packing.version <> review.packing_version
    OR review.expires_at <= clock_timestamp()
    OR EXISTS (SELECT 1 FROM public.packed_seller_dispatch_reviews newer
      WHERE newer.packing_record_id = review.packing_record_id AND (newer.created_at, newer.id) > (review.created_at, review.id))
    OR EXISTS (SELECT 1 FROM public.shipments s WHERE (s.tenant_id, s.packing_record_id) = (seller, packing.id)
      AND s.direction = 'OUTBOUND' AND s.active)
    OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(review.offers) item
      WHERE item->>'optionRef' = option_ref::text AND item->>'markupVersion' = markup_version::text)
  THEN RETURN false; END IF;
  UPDATE public.packed_seller_dispatch_reviews SET approved_option_id = option_ref,
    approved_by = owner, approved_at = clock_timestamp() WHERE id = review_ref;
  UPDATE public.outbox_events SET available_at = clock_timestamp(), attempts = 0, updated_at = now()
    WHERE tenant_id = seller AND aggregate_id = packing.id AND type = 'package.packed' AND status = 'PENDING';
  RETURN true;
END $$;

CREATE FUNCTION public.orca_dispatch_review_states(order_refs uuid[])
RETURNS TABLE (id uuid, state text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT o.id, CASE
    WHEN o.status = 'ALLOCATED' AND NOT EXISTS (
      SELECT 1 FROM public.seller_dispatch_options s
      WHERE (s.tenant_id, s.order_id) = (o.tenant_id, o.id) AND s.approved_at IS NOT NULL
    ) THEN 'AWAITING_INITIAL'
    WHEN jsonb_array_length(public.orca_seller_dispatch_review(o.id)->'parcels') > 0 THEN 'AWAITING_PACKED'
  END
  FROM public.orders o
  WHERE o.id = ANY(order_refs) AND o.dispatch_mode = 'SELLER_REVIEW' AND public.orca_p4_parent_ready(o)
    AND o.tenant_id = nullif(current_setting('app.current_tenant', true), '')::uuid
    AND current_setting('app.actor_scope', true) = 'TENANT'
    AND current_setting('app.orca_action', true) = 'orders.read'
    AND nullif(current_setting('app.api_key_id', true), '') IS NULL
    AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
$$;

CREATE FUNCTION public.orca_assert_manual_dispatch_terms() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE mode text; terms jsonb; accepted jsonb;
BEGIN
  IF NEW.direction <> 'OUTBOUND' OR (TG_OP = 'UPDATE' AND
    (NEW.booking_state <> 'REQUESTED' OR OLD.booking_state = 'REQUESTED')) THEN RETURN NEW; END IF;
  SELECT o.dispatch_mode INTO mode FROM public.fulfillment_orders f
    JOIN public.orders o ON (o.tenant_id, o.id) = (f.tenant_id, f.parent_order_id)
    WHERE (f.tenant_id, f.id) = (NEW.tenant_id, NEW.fulfillment_order_id);
  IF mode IS DISTINCT FROM 'SELLER_REVIEW' THEN RETURN NEW; END IF;
  terms := public.orca_read_packed_dispatch_terms();
  accepted := coalesce(nullif(terms->'approved', 'null'::jsonb), terms->'estimated');
  IF NEW.packing_record_id::text IS DISTINCT FROM current_setting('app.job_id', true)
    OR NEW.tenant_id::text IS DISTINCT FROM current_setting('app.current_tenant', true)
    OR accepted IS NULL OR accepted->>'carrierId' IS DISTINCT FROM NEW.carrier_id::text
    OR accepted->>'serviceId' IS DISTINCT FROM NEW.service_id::text
    OR accepted->>'amountVnd' IS DISTINCT FROM NEW.seller_freight_snapshot_vnd::text
    OR (nullif(terms->'approved', 'null'::jsonb) IS NOT NULL
      AND accepted->>'codVnd' IS DISTINCT FROM trim_scale(NEW.cod_amount_vnd)::text)
    OR jsonb_array_length(NEW.dispatch_snapshot->'candidates') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'Seller approval does not match dispatch terms' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER orca_assert_manual_dispatch_terms BEFORE INSERT OR UPDATE OF booking_state ON public.shipments
  FOR EACH ROW EXECUTE FUNCTION public.orca_assert_manual_dispatch_terms();

CREATE FUNCTION public.orca_reopen_manual_dispatch(shipment_ref uuid, lease_ref uuid, reason_code text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE subject record;
BEGIN
  SELECT * INTO subject FROM public.orca_dispatch_review_subject();
  IF NOT FOUND OR current_setting('app.orca_action', true) IS DISTINCT FROM 'shipment.update'
    OR reason_code NOT IN ('DISPATCH.SELLER_REQUOTE_REQUIRED', 'DISPATCH.SELLER_SERVICE_REJECTED') THEN
    RETURN false;
  END IF;
  UPDATE public.shipments s SET booking_state = 'FAILED', active = false, failure_code = reason_code,
    lease_token = NULL, lease_until = NULL, version = version + 1, updated_at = now()
  WHERE (s.id, s.tenant_id, s.packing_record_id) = (shipment_ref, subject.tenant_id, subject.packing_id)
    AND s.active AND s.direction = 'OUTBOUND' AND s.tracking_number IS NULL AND s.lease_token = lease_ref
    AND ((reason_code = 'DISPATCH.SELLER_REQUOTE_REQUIRED' AND s.booking_state = 'INTENT')
      OR (reason_code = 'DISPATCH.SELLER_SERVICE_REJECTED' AND s.booking_state = 'REQUESTED'
        AND EXISTS (SELECT 1 FROM public.dispatch_attempts a WHERE a.tenant_id = s.tenant_id
          AND a.fulfillment_order_id = s.fulfillment_order_id AND a.booking_ref = s.booking_ref
          AND a.fencing_token = s.lease_token AND a.outcome = 'HTTP_ERROR' AND a.booking_state = 'FAILED')));
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.outbox_events SET status = 'PENDING', published_at = NULL, available_at = clock_timestamp(),
    attempts = 0, updated_at = now()
    WHERE tenant_id = subject.tenant_id AND aggregate_id = subject.packing_id AND type = 'package.packed'
      AND status IN ('PENDING', 'PUBLISHED');
  RETURN true;
END $$;

REVOKE ALL ON FUNCTION public.orca_dispatch_review_subject(), public.orca_read_packed_dispatch_terms(),
  public.orca_stage_packed_dispatch_review(integer, integer, text, jsonb, timestamptz),
  public.orca_seller_dispatch_review(uuid), public.orca_confirm_packed_dispatch_review(uuid, uuid, uuid),
  public.orca_dispatch_review_states(uuid[]), public.orca_assert_manual_dispatch_terms(),
  public.orca_reopen_manual_dispatch(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.orca_read_packed_dispatch_terms(),
  public.orca_stage_packed_dispatch_review(integer, integer, text, jsonb, timestamptz),
  public.orca_reopen_manual_dispatch(uuid, uuid, text) TO orca_worker_app;
DO $$
DECLARE principal text;
BEGIN
  FOR principal IN SELECT rolname FROM pg_roles WHERE rolname IN ('app_user', 'orca_app') LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_seller_dispatch_review(uuid), public.orca_confirm_packed_dispatch_review(uuid, uuid, uuid), public.orca_dispatch_review_states(uuid[]) TO %I', principal);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.orca_auto_cod_freeze_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE policy text; packing_version integer; order_version integer; goods numeric;
        cod_freeze jsonb; quoted numeric; prior record;
BEGIN
  IF NEW.direction <> 'OUTBOUND' THEN RETURN NEW; END IF;
  SELECT o.excel_ship_policy,o.version,f.cod_amount,p.version INTO policy,order_version,goods,packing_version
  FROM public.fulfillment_orders f JOIN public.orders o ON (o.tenant_id,o.id)=(f.tenant_id,f.parent_order_id)
  LEFT JOIN public.packing_records p ON (p.tenant_id,p.fulfillment_order_id)=(f.tenant_id,f.id)
    AND p.id=NEW.packing_record_id
  WHERE (f.tenant_id,f.id)=(NEW.tenant_id,NEW.fulfillment_order_id);
  IF policy IS DISTINCT FROM 'CUSTOMER_CARRIER_QUOTE' THEN
    IF NEW.dispatch_snapshot->>'version' = '3' THEN
      RAISE EXCEPTION 'Carrier COD snapshot requires an AUTO order' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  cod_freeze := NEW.dispatch_snapshot->'autoCodFreeze';
  IF (NEW.dispatch_snapshot->>'version' = '3' AND jsonb_typeof(cod_freeze) = 'object'
      AND cod_freeze->>'goodsDueVnd' ~ '^(0|[1-9][0-9]{0,11})$'
      AND cod_freeze->>'quotedFeeVnd' ~ '^(0|[1-9][0-9]{0,11})$'
      AND cod_freeze->>'finalCodVnd' = trim_scale(NEW.cod_amount_vnd)::text
      AND cod_freeze->>'orderVersion' = order_version::text AND cod_freeze->>'packingVersion' = packing_version::text
      AND cod_freeze->>'carrierAccountId' = NEW.carrier_account_id::text AND cod_freeze->>'carrierId' = NEW.carrier_id::text
      AND cod_freeze->>'serviceId' = NEW.service_id::text AND cod_freeze->>'quotedAt' IS NOT NULL AND cod_freeze->>'expiresAt' IS NOT NULL
      AND NEW.booking_state = 'INTENT' AND NEW.active AND NEW.booking_ref IS NOT NULL) IS NOT TRUE THEN
    RAISE EXCEPTION 'Carrier COD freeze does not match the booking intent' USING ERRCODE='23514';
  END IF;
  quoted := (cod_freeze->>'quotedFeeVnd')::numeric;
  IF (cod_freeze->>'goodsDueVnd')::numeric <> goods OR goods+quoted <> NEW.cod_amount_vnd
    OR NEW.cod_amount_vnd > 50000000 OR NEW.seller_freight_snapshot_vnd IS DISTINCT FROM quoted
    OR NEW.purchase_expected_fee_vnd + coalesce((NEW.dispatch_snapshot->>'freightMarkupVnd')::numeric, 0) IS DISTINCT FROM quoted
    OR (cod_freeze->>'quotedAt')::timestamptz > clock_timestamp()
    OR (cod_freeze->>'expiresAt')::timestamptz <= clock_timestamp() THEN
    RAISE EXCEPTION 'Carrier COD amount or quote time is invalid' USING ERRCODE='23514';
  END IF;
  SELECT s.auto_cod_held_at,s.auto_cod_approved_at,s.auto_cod_approved_by INTO prior
  FROM public.shipments s
  WHERE (s.tenant_id,s.fulfillment_order_id,s.packing_record_id)=(NEW.tenant_id,NEW.fulfillment_order_id,NEW.packing_record_id)
    AND s.direction='OUTBOUND' AND NOT s.active AND s.booking_state='FAILED' AND s.tracking_number IS NULL
    AND s.auto_cod_approved_at IS NOT NULL AND s.cod_amount_vnd=NEW.cod_amount_vnd
    AND (s.carrier_account_id,s.carrier_id,s.service_id)=(NEW.carrier_account_id,NEW.carrier_id,NEW.service_id)
    AND s.dispatch_snapshot->'autoCodFreeze'->>'packingVersion'=cod_freeze->>'packingVersion'
    AND s.dispatch_snapshot->'autoCodFreeze'->>'orderVersion'=cod_freeze->>'orderVersion'
    AND s.dispatch_snapshot->'autoCodFreeze'->>'goodsDueVnd'=cod_freeze->>'goodsDueVnd'
    AND s.dispatch_snapshot->'autoCodFreeze'->>'quotedFeeVnd'=cod_freeze->>'quotedFeeVnd'
  ORDER BY s.auto_cod_approved_at DESC LIMIT 1;
  NEW.auto_cod_held_at := prior.auto_cod_held_at;
  NEW.auto_cod_approved_at := prior.auto_cod_approved_at;
  NEW.auto_cod_approved_by := prior.auto_cod_approved_by;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION orca_dispatch_freight_source()
RETURNS TABLE(billable_event_id uuid,tenant_id uuid,package_id uuid,amount_vnd numeric,event_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT b.id,p.tenant_id,p.id,b.amount_vnd,b.event_at
 FROM public.packing_records p
 JOIN public.shipments s ON s.packing_record_id=p.id AND s.tenant_id=p.tenant_id
   AND s.warehouse_id=p.warehouse_id AND s.fulfillment_order_id=p.fulfillment_order_id
 JOIN public.billable_events b ON b.tenant_id=p.tenant_id AND b.ref_id=p.id
   AND b.fee_type='FREIGHT' AND b.ref_type='PACKING_RECORD' AND b.component_key='outbound-freight'
 WHERE current_setting('app.orca_action',true)='shipment.update'
   AND public.orca_dispatch_scope(p.tenant_id,p.warehouse_id)
   AND p.id::text=current_setting('app.job_id',true)
   AND s.direction='OUTBOUND' AND s.booking_state='CONFIRMED' AND length(btrim(s.tracking_number))>0
   AND s.dispatch_snapshot->>'sellerFeeVnd' ~ '^(0|[1-9][0-9]{0,19})$'
   AND s.dispatch_snapshot->>'sellerFeeVnd'=s.seller_freight_snapshot_vnd::text
   AND b.amount_vnd=coalesce(s.carrier_charged_fee_vnd
     + coalesce((s.dispatch_snapshot->>'freightMarkupVnd')::numeric, 0), s.seller_freight_snapshot_vnd)
   AND b.unit_price_vnd=b.amount_vnd
   AND b.amount_vnd=trunc(b.amount_vnd) AND b.amount_vnd>=0
   AND b.quantity=1 AND b.unit='PARCEL' AND b.service_tariff_version_id IS NULL
   AND b.freight_tariff_version_id::text=s.dispatch_snapshot->>'freightTariffId'
   AND b.tariff_version_ref=b.freight_tariff_version_id
   AND b.calculation_snapshot=s.rating_snapshot
 UNION ALL
 SELECT b.id,r.tenant_id,r.id,b.amount_vnd,b.event_at
 FROM public.return_orders r
 JOIN public.packing_records p ON p.fulfillment_order_id=r.fulfillment_order_id
   AND p.tenant_id=r.tenant_id AND p.warehouse_id=r.origin_warehouse_id
 JOIN public.shipments s ON s.return_order_id=r.id AND s.packing_record_id=p.id
   AND s.tenant_id=r.tenant_id AND s.warehouse_id=r.origin_warehouse_id
   AND s.fulfillment_order_id=r.fulfillment_order_id
 JOIN public.billable_events b ON b.tenant_id=r.tenant_id AND b.ref_id=r.id
   AND b.fee_type='FREIGHT' AND b.ref_type='RETURN_ORDER' AND b.component_key='return-freight'
 WHERE current_setting('app.orca_action',true)='shipment.update'
   AND public.orca_dispatch_scope(r.tenant_id,r.origin_warehouse_id)
   AND r.id::text=current_setting('app.job_id',true)
   AND r.return_kind='POST_DELIVERY'
   AND (r.authorized_by_platform_user_id IS NOT NULL OR r.auto_authorized_at IS NOT NULL)
   AND r.reverse_parcel IS NOT NULL
   AND s.direction='RETURN' AND s.booking_state='CONFIRMED' AND length(btrim(s.tracking_number))>0
   AND s.booking_ref='orca-r-'||r.id::text AND s.cod_amount_vnd=0
   AND s.dispatch_snapshot->>'sellerFeeVnd' ~ '^(0|[1-9][0-9]{0,19})$'
   AND s.dispatch_snapshot->>'sellerFeeVnd'=s.seller_freight_snapshot_vnd::text
   AND b.amount_vnd=coalesce(s.carrier_charged_fee_vnd,s.seller_freight_snapshot_vnd)
   AND b.unit_price_vnd=b.amount_vnd
   AND b.amount_vnd=trunc(b.amount_vnd) AND b.amount_vnd>=0
   AND b.quantity=1 AND b.unit='PARCEL' AND b.service_tariff_version_id IS NULL
   AND b.freight_tariff_version_id::text=s.dispatch_snapshot->>'freightTariffId'
   AND b.tariff_version_ref=b.freight_tariff_version_id
   AND b.calculation_snapshot=s.rating_snapshot
$$;

COMMIT;

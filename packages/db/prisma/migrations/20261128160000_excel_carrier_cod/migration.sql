BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE public.orders ADD COLUMN excel_ship_policy text;
ALTER TABLE public.orders DROP CONSTRAINT orders_payment_breakdown_check;
ALTER TABLE public.orders ADD CONSTRAINT orders_payment_breakdown_check CHECK (
  CASE WHEN excel_ship_policy = 'CUSTOMER_CARRIER_QUOTE' THEN
    discount_amount IS NOT NULL AND goods_paid_amount IS NOT NULL
    AND discount_amount BETWEEN 0 AND total_amount
    AND goods_paid_amount BETWEEN 0 AND total_amount - discount_amount
    AND cod_amount = total_amount - discount_amount - goods_paid_amount
    AND shipping_charge_amount IS NULL AND shipping_paid_amount IS NULL
  ELSE
    (discount_amount IS NULL AND goods_paid_amount IS NULL AND shipping_charge_amount IS NULL AND shipping_paid_amount IS NULL)
    OR
    (discount_amount IS NOT NULL AND goods_paid_amount IS NOT NULL AND shipping_charge_amount IS NOT NULL AND shipping_paid_amount IS NOT NULL
     AND discount_amount BETWEEN 0 AND total_amount
     AND goods_paid_amount BETWEEN 0 AND total_amount - discount_amount
     AND shipping_charge_amount BETWEEN 0 AND 999999999999
     AND shipping_paid_amount BETWEEN 0 AND shipping_charge_amount
     AND (shipping_fee_payer = 'RECIPIENT' OR (shipping_charge_amount = 0 AND shipping_paid_amount = 0))
     AND cod_amount = total_amount - discount_amount - goods_paid_amount
     AND customer_shipping_fee = shipping_charge_amount - shipping_paid_amount
     AND cod_amount + customer_shipping_fee <= 999999999999)
  END
);
ALTER TABLE public.orders ADD CONSTRAINT orders_excel_ship_policy_check CHECK (
  excel_ship_policy IS NULL OR (
    kind = 'SALES' AND collection_mode IS NULL AND discount_amount IS NOT NULL
    AND (
      (excel_ship_policy = 'SHOP_PAYS' AND shipping_fee_payer = 'SENDER'
       AND customer_shipping_fee = 0 AND shipping_charge_amount = 0 AND shipping_paid_amount = 0)
      OR (excel_ship_policy = 'CUSTOMER_FIXED' AND shipping_fee_payer = 'RECIPIENT'
       AND shipping_charge_amount IS NOT NULL AND shipping_paid_amount = 0)
      OR (excel_ship_policy = 'CUSTOMER_CARRIER_QUOTE' AND shipping_fee_payer = 'RECIPIENT'
       AND customer_shipping_fee = 0)
    )
  ) IS TRUE
);
CREATE FUNCTION public.orca_excel_ship_policy_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.excel_ship_policy IS DISTINCT FROM OLD.excel_ship_policy THEN
    RAISE EXCEPTION 'Excel shipping policy is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER orca_excel_ship_policy_immutable BEFORE UPDATE OF excel_ship_policy ON public.orders
FOR EACH ROW EXECUTE FUNCTION public.orca_excel_ship_policy_immutable();

ALTER TABLE public.shipments
  ADD COLUMN auto_cod_held_at timestamptz,
  ADD COLUMN auto_cod_approved_at timestamptz,
  ADD COLUMN auto_cod_approved_by uuid,
  ADD CONSTRAINT shipments_auto_cod_approval_check CHECK (
    (auto_cod_approved_at IS NULL) = (auto_cod_approved_by IS NULL)
    AND (auto_cod_approved_at IS NULL OR (auto_cod_held_at IS NOT NULL AND auto_cod_approved_at >= auto_cod_held_at))
    AND (auto_cod_held_at IS NULL OR (direction = 'OUTBOUND' AND dispatch_snapshot->>'version' = '3') IS TRUE)
  );

-- The same seller policy and recipient refusal evidence apply before and after packing.
CREATE FUNCTION public.orca_order_cod_is_risky(own public.orders, amount numeric) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE enabled boolean; threshold numeric;
BEGIN
  IF own.kind <> 'SALES' OR amount <= 0 THEN RETURN false; END IF;
  SELECT value='true' INTO enabled FROM public.tenant_settings
  WHERE tenant_id=own.tenant_id AND key='HOLD_RISKY_COD' AND deleted_at IS NULL;
  IF enabled IS NOT TRUE THEN RETURN false; END IF;
  SELECT value::numeric INTO threshold FROM public.tenant_settings
  WHERE tenant_id=own.tenant_id AND key='HOLD_COD_MIN_AMOUNT' AND deleted_at IS NULL AND value~'^[1-9][0-9]{0,11}$';
  RETURN amount>=coalesce(threshold,1000000) OR EXISTS(
    SELECT 1 FROM public.orders previous
    JOIN public.fulfillment_orders f ON f.parent_order_id=previous.id AND f.tenant_id=previous.tenant_id
    JOIN public.shipments s ON s.fulfillment_order_id=f.id AND s.tenant_id=previous.tenant_id
    JOIN public.tracking_events e ON e.shipment_id=s.id AND e.tenant_id=previous.tenant_id
    WHERE previous.tenant_id=own.tenant_id AND previous.id<>own.id AND previous.recipient_phone=own.recipient_phone
      AND e.event_code='RECIPIENT_REFUSED' AND e.event_time<=now());
END $$;
REVOKE ALL ON FUNCTION public.orca_order_cod_is_risky(public.orders,numeric) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.orca_order_requires_cod_hold(parent_ref uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE own public.orders;
BEGIN
  IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'SYSTEM'
    OR current_setting('app.system_job',true) IS DISTINCT FROM 'order_normalize'
    OR current_setting('app.orca_action',true) IS DISTINCT FROM 'orders.update'
    OR parent_ref::text IS DISTINCT FROM current_setting('app.job_id',true)
    OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL
    OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
  THEN RAISE EXCEPTION 'Scoped normalizer required' USING ERRCODE='42501'; END IF;
  SELECT * INTO own FROM public.orders WHERE id=parent_ref AND tenant_id::text=current_setting('app.current_tenant',true);
  RETURN own.id IS NOT NULL AND public.orca_order_cod_is_risky(own,own.cod_amount);
END $$;

-- Enforce the money equation at insert, and reuse only an approval for identical parcel terms.
CREATE FUNCTION public.orca_auto_cod_freeze_guard() RETURNS trigger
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
    OR NEW.cod_amount_vnd > 50000000 OR NEW.purchase_expected_fee_vnd IS DISTINCT FROM quoted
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
CREATE TRIGGER orca_auto_cod_freeze_guard BEFORE INSERT ON public.shipments
FOR EACH ROW EXECUTE FUNCTION public.orca_auto_cod_freeze_guard();

-- Preserve immutable packing evidence after any send. An unsent AUTO intent
-- can be superseded if a subsequent packing revision is recorded.
CREATE OR REPLACE FUNCTION public.orca_dispatch_packing_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF (NEW.id,NEW.tenant_id,NEW.fulfillment_order_id,NEW.warehouse_id,NEW.actual_weight_g,NEW.actual_length_cm,NEW.actual_width_cm,NEW.actual_height_cm,NEW.packed_at,NEW.content_verified_at,NEW.version)
    IS NOT DISTINCT FROM
    (OLD.id,OLD.tenant_id,OLD.fulfillment_order_id,OLD.warehouse_id,OLD.actual_weight_g,OLD.actual_length_cm,OLD.actual_width_cm,OLD.actual_height_cm,OLD.packed_at,OLD.content_verified_at,OLD.version)
  THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM public.shipments WHERE packing_record_id=OLD.id) AND (
    (NEW.id,NEW.tenant_id,NEW.fulfillment_order_id,NEW.warehouse_id) IS DISTINCT FROM (OLD.id,OLD.tenant_id,OLD.fulfillment_order_id,OLD.warehouse_id)
    OR NEW.version <= OLD.version OR EXISTS (
      SELECT 1 FROM public.shipments s WHERE s.packing_record_id=OLD.id AND (
        s.dispatch_snapshot->>'version' IS DISTINCT FROM '3' OR s.booking_state NOT IN ('INTENT','FAILED') OR EXISTS (
          SELECT 1 FROM public.dispatch_attempts a WHERE a.tenant_id=s.tenant_id AND a.fulfillment_order_id=s.fulfillment_order_id
            AND a.booking_ref=s.booking_ref
        )
      )
    )
  ) THEN RAISE EXCEPTION 'Packing evidence is frozen by dispatch intent' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.orca_dispatch_packing_guard() FROM PUBLIC;

CREATE FUNCTION public.orca_p4_parent_ready(parent public.orders) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public AS $$
  SELECT (parent.status IN ('ALLOCATED','DISPATCHED') OR (
    parent.excel_ship_policy IS NOT NULL AND parent.status IN ('IN_TRANSIT','PARTIALLY_DELIVERED')
  )) AND parent.hold_reason IS NULL
$$;
REVOKE ALL ON FUNCTION public.orca_p4_parent_ready(public.orders) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.orca_dispatch_parent_ready(parcel_ref uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE own public.orders;
BEGIN
  IF current_setting('app.orca_action',true) NOT IN ('shipment.create','shipment.update') THEN RETURN false; END IF;
  SELECT o.* INTO own FROM public.orders o
  JOIN public.fulfillment_orders f ON (f.tenant_id,f.parent_order_id)=(o.tenant_id,o.id)
  JOIN public.packing_records p ON (p.tenant_id,p.fulfillment_order_id)=(f.tenant_id,f.id)
  WHERE f.id=parcel_ref AND p.id::text=current_setting('app.job_id',true)
    AND public.orca_dispatch_scope(p.tenant_id,p.warehouse_id)
  FOR UPDATE OF o;
  RETURN own.id IS NOT NULL AND public.orca_p4_parent_ready(own);
END $$;

CREATE OR REPLACE FUNCTION public.orca_fulfillment_parent(parcel uuid,lock_parent boolean)
RETURNS TABLE(id uuid,status text,ready boolean,code text,"recipientName" text,"recipientPhone" text,"recipientAddress" text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE own public.fulfillment_orders; parent public.orders;
BEGIN
  SELECT * INTO own FROM public.fulfillment_orders WHERE fulfillment_orders.id=parcel;
  IF own.id IS NULL OR public.orca_pack_actor(own.warehouse_id) IS NOT TRUE THEN RETURN; END IF;
  IF lock_parent THEN SELECT * INTO parent FROM public.orders WHERE orders.id=own.parent_order_id FOR UPDATE;
  ELSE SELECT * INTO parent FROM public.orders WHERE orders.id=own.parent_order_id; END IF;
  RETURN QUERY SELECT parent.id,parent.status::text,public.orca_p4_parent_ready(parent),
    parent.external_order_code,parent.recipient_name,parent.recipient_phone,parent.recipient_address;
END $$;

-- Call under the outbound parent, fulfillment and lease locks in the same transaction as REQUESTED.
CREATE FUNCTION public.orca_dispatch_auto_cod_gate(shipment_ref uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE intent public.shipments; own public.orders;
BEGIN
  IF current_setting('app.orca_action',true) IS DISTINCT FROM 'shipment.update' THEN RETURN false; END IF;
  SELECT s.* INTO intent FROM public.shipments s
  WHERE s.id=shipment_ref AND s.packing_record_id::text=current_setting('app.job_id',true)
    AND public.orca_dispatch_scope(s.tenant_id,s.warehouse_id) AND s.active
    AND s.booking_state='INTENT' AND s.direction='OUTBOUND' AND s.dispatch_snapshot->>'version'='3'
  FOR UPDATE;
  IF intent.id IS NULL THEN RETURN false; END IF;
  PERFORM 1 FROM public.packing_records WHERE (tenant_id,id)=(intent.tenant_id,intent.packing_record_id) FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT o.* INTO own FROM public.orders o JOIN public.fulfillment_orders f ON (f.tenant_id,f.parent_order_id)=(o.tenant_id,o.id)
  WHERE (f.tenant_id,f.id)=(intent.tenant_id,intent.fulfillment_order_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('order-policy:'||own.tenant_id::text,0));
  IF intent.auto_cod_approved_at IS NOT NULL OR NOT public.orca_order_cod_is_risky(own,intent.cod_amount_vnd) THEN
    RETURN true;
  END IF;
  UPDATE public.shipments SET auto_cod_held_at=clock_timestamp() WHERE id=intent.id AND auto_cod_held_at IS NULL;
  RETURN false;
END $$;
REVOKE ALL ON FUNCTION public.orca_dispatch_auto_cod_gate(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.orca_dispatch_auto_cod_gate(uuid) TO orca_worker_app;

CREATE FUNCTION public.orca_confirm_dispatch_auto_cod(order_ref uuid, shipment_ref uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE seller uuid; actor uuid; changed uuid; order_version integer;
BEGIN
  IF current_setting('app.actor_scope',true) IS DISTINCT FROM 'TENANT'
    OR current_setting('app.orca_action',true) IS DISTINCT FROM 'orders.update'
    OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL
    OR nullif(current_setting('app.api_key_id',true),'') IS NOT NULL
    OR nullif(current_setting('app.system_job',true),'') IS NOT NULL
    OR public.orca_has_seller_role(ARRAY['SELLER_OWNER']) IS NOT TRUE THEN
    RAISE EXCEPTION 'Seller Owner scope required' USING ERRCODE='42501';
  END IF;
  seller := nullif(current_setting('app.current_tenant',true),'')::uuid;
  actor := nullif(current_setting('app.seller_user',true),'')::uuid;
  SELECT o.version INTO order_version FROM public.orders o WHERE (o.tenant_id,o.id)=(seller,order_ref)
    AND o.excel_ship_policy='CUSTOMER_CARRIER_QUOTE' AND public.orca_p4_parent_ready(o) FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.shipments s SET auto_cod_approved_at=coalesce(s.auto_cod_approved_at,clock_timestamp()),
    auto_cod_approved_by=coalesce(s.auto_cod_approved_by,actor),next_attempt_at=least(s.next_attempt_at,clock_timestamp())
  FROM public.fulfillment_orders f JOIN public.packing_records p ON (p.tenant_id,p.fulfillment_order_id)=(f.tenant_id,f.id)
  WHERE (s.tenant_id,s.id)=(seller,shipment_ref) AND (f.tenant_id,f.id,f.parent_order_id)=(seller,s.fulfillment_order_id,order_ref)
    AND s.active AND s.direction='OUTBOUND' AND s.booking_state='INTENT'
    AND s.dispatch_snapshot->'autoCodFreeze'->>'orderVersion'=order_version::text
    AND s.packing_record_id=p.id AND s.dispatch_snapshot->'autoCodFreeze'->>'packingVersion'=p.version::text
    AND s.auto_cod_held_at IS NOT NULL RETURNING s.id INTO changed;
  RETURN changed IS NOT NULL;
END $$;
REVOKE ALL ON FUNCTION public.orca_confirm_dispatch_auto_cod(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.orca_confirm_dispatch_auto_cod(uuid,uuid) TO app_user;

CREATE FUNCTION public.orca_auto_cod_approval_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.auto_cod_held_at IS DISTINCT FROM OLD.auto_cod_held_at AND (
    OLD.auto_cod_held_at IS NOT NULL OR NEW.auto_cod_held_at IS NULL
    OR public.orca_dispatch_scope(OLD.tenant_id,OLD.warehouse_id) IS NOT TRUE
  ) THEN RAISE EXCEPTION 'Invalid carrier COD hold' USING ERRCODE='42501'; END IF;
  IF (NEW.auto_cod_approved_at,NEW.auto_cod_approved_by) IS DISTINCT FROM (OLD.auto_cod_approved_at,OLD.auto_cod_approved_by) AND (
    OLD.auto_cod_approved_at IS NOT NULL OR NEW.auto_cod_approved_at IS NULL
    OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'TENANT'
    OR current_setting('app.orca_action',true) IS DISTINCT FROM 'orders.update'
    OR current_setting('app.current_tenant',true) IS DISTINCT FROM OLD.tenant_id::text
    OR current_setting('app.seller_user',true) IS DISTINCT FROM NEW.auto_cod_approved_by::text
    OR public.orca_has_seller_role(ARRAY['SELLER_OWNER']) IS NOT TRUE
  ) THEN RAISE EXCEPTION 'Invalid carrier COD approval' USING ERRCODE='42501'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER orca_auto_cod_approval_guard BEFORE UPDATE OF auto_cod_held_at,auto_cod_approved_at,auto_cod_approved_by ON public.shipments
FOR EACH ROW EXECUTE FUNCTION public.orca_auto_cod_approval_guard();

CREATE OR REPLACE FUNCTION public.orca_shipment_charged_fee_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_OP='INSERT' AND NEW.carrier_charged_fee_vnd IS NOT NULL THEN
    RAISE EXCEPTION 'Carrier charged fee is recorded only at confirmation' USING ERRCODE='23514';
  END IF;
  IF TG_OP='UPDATE' AND NEW.carrier_charged_fee_vnd IS DISTINCT FROM OLD.carrier_charged_fee_vnd THEN
    IF OLD.carrier_charged_fee_vnd IS NOT NULL THEN
      RAISE EXCEPTION 'Carrier charged fee is immutable' USING ERRCODE='23514';
    END IF;
    IF NEW.booking_state<>'CONFIRMED' OR length(btrim(coalesce(NEW.tracking_number,'')))=0
      OR (NEW.dispatch_snapshot->>'version' IN ('2','3')) IS NOT TRUE THEN
      RAISE EXCEPTION 'Carrier charged fee requires a confirmed API-priced booking' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

COMMIT;

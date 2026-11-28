BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.orca_seller_parcel_freight_reviews(order_refs uuid[])
RETURNS TABLE ("orderId" uuid, "fulfillmentOrderId" uuid, freight jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  seller uuid := nullif(current_setting('app.current_tenant', true), '')::uuid;
BEGIN
  IF NOT coalesce(cardinality(order_refs) BETWEEN 1 AND 100, false)
    OR current_setting('app.actor_scope', true) IS DISTINCT FROM 'TENANT'
    OR current_setting('app.orca_action', true) IS DISTINCT FROM 'orders.read'
    OR nullif(current_setting('app.platform_user', true), '') IS NOT NULL
    OR nullif(current_setting('app.api_key_id', true), '') IS NOT NULL
    OR public.orca_has_seller_role(ARRAY['SELLER_OWNER']) IS NOT TRUE THEN
    RETURN;
  END IF;

  RETURN QUERY
    SELECT o.id, f.id,
      CASE WHEN review.approved_at IS NULL AND review.id IS NOT NULL
             AND public.orca_p4_parent_ready(o)
             AND NOT EXISTS (
               SELECT 1 FROM public.shipments s
               WHERE (s.tenant_id, s.packing_record_id) = (seller, p.id)
                 AND s.active AND s.direction = 'OUTBOUND'
             )
        THEN jsonb_build_object(
          'state', 'REVIEW_REQUIRED', 'reason', review.reason,
          'previousAmountVnd', review.previous_amount_vnd::text,
          'newAmountVnd', CASE WHEN review.reason = 'PRICE_CHANGED' THEN available.amount END,
          'canChoose', available.amount IS NOT NULL)
        ELSE jsonb_build_object('state', 'APPROVED', 'amountVnd',
          coalesce(approved.amount, review.previous_amount_vnd::text, original.item->>'amountVnd'))
      END
    FROM public.orders o
    JOIN public.tenants t ON t.id = o.tenant_id AND t.deleted_at IS NULL
    JOIN public.seller_dispatch_options first_choice
      ON (first_choice.tenant_id, first_choice.order_id) = (seller, o.id)
      AND first_choice.approved_at IS NOT NULL
    CROSS JOIN LATERAL jsonb_array_elements(first_choice.parcels) original(item)
    JOIN public.fulfillment_orders f ON (f.tenant_id, f.parent_order_id) = (seller, o.id)
      AND f.id::text = original.item->>'parcelRef'
      AND f.warehouse_id::text = original.item->>'warehouseId'
    LEFT JOIN public.packing_records p ON (p.tenant_id, p.fulfillment_order_id) = (seller, f.id)
    LEFT JOIN LATERAL (
      SELECT r.id, r.approved_at, r.approved_option_id, r.reason,
        r.previous_amount_vnd, r.expires_at, r.offers
      FROM public.packed_seller_dispatch_reviews r
      WHERE (r.tenant_id, r.order_id, r.fulfillment_order_id, r.packing_record_id, r.packing_version)
          = (seller, o.id, f.id, p.id, p.version)
      ORDER BY r.created_at DESC, r.id DESC LIMIT 1
    ) review ON true
    LEFT JOIN LATERAL (
      SELECT option_item.value->>'amountVnd' AS amount FROM jsonb_array_elements(review.offers) option_item(value)
      WHERE option_item.value->>'optionRef' = review.approved_option_id::text
      LIMIT 1
    ) approved ON true
    LEFT JOIN LATERAL (
      SELECT option_item.value->>'amountVnd' AS amount
      FROM jsonb_array_elements(review.offers) option_item(value)
      JOIN public.freight_markup_settings markup ON markup.id = 1
        AND markup.version::text = option_item.value->>'markupVersion'
      WHERE review.approved_at IS NULL AND review.expires_at > statement_timestamp()
      LIMIT 1
    ) available ON true
    WHERE o.tenant_id = seller AND o.id = ANY(order_refs)
      AND o.kind = 'SALES' AND o.dispatch_mode = 'SELLER_REVIEW'
      AND o.status <> 'CANCELLED' AND f.status <> 'CANCELLED';
END $$;

REVOKE ALL ON FUNCTION public.orca_seller_parcel_freight_reviews(uuid[]) FROM PUBLIC;
DO $$
DECLARE principal text;
BEGIN
  FOR principal IN SELECT rolname FROM pg_roles WHERE rolname IN ('app_user', 'orca_app') LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_seller_parcel_freight_reviews(uuid[]) TO %I', principal);
  END LOOP;
END $$;

-- A completed outbound booking retains its recorded seller freight after delivery.
CREATE OR REPLACE FUNCTION public.orca_seller_order_freight_projection(p_order_ids uuid[])
RETURNS TABLE(
  "orderId" uuid,
  "kind" text,
  "status" text,
  "version" integer,
  "deliveryTier" text,
  "toProvinceCode" text,
  "toWardCode" text,
  "toDistrictCode" text,
  "collectionMode" text,
  "codAmountVnd" text,
  "customerShippingFeeVnd" text,
  "shippingFeePayer" text,
  "declaredValueVnd" text,
  "totalItemQty" integer,
  "scopeFingerprint" text,
  "eligibleWarehouseIds" uuid[],
  "children" jsonb
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  seller uuid := nullif(current_setting('app.current_tenant', true), '')::uuid;
  business_day date := (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  v_service_status text;
  v_contract_id uuid;
  v_contract_kind text;
  v_contract_version integer;
  v_contract_plan_version_id uuid;
  v_contract_selection jsonb;
  v_applied_id uuid;
  v_applied_plan_version_id uuid;
  v_applied_selection jsonb;
  v_plan_allowance integer;
  v_plan_code text;
  v_selection jsonb;
  v_ever_configured boolean := false;
  v_ids uuid[];
  v_eligible_ids uuid[] := ARRAY[]::uuid[];
  v_scope_mode text := 'NO_CONTRACT';
  v_scope_fp text;
BEGIN
  IF current_setting('app.actor_scope', true) IS DISTINCT FROM 'TENANT'
     OR nullif(current_setting('app.seller_user', true), '') IS NULL
     OR nullif(current_setting('app.platform_user', true), '') IS NOT NULL
     OR seller IS NULL
     OR current_setting('app.orca_action', true) IS DISTINCT FROM 'orders.read'
     OR NOT public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
     OR p_order_ids IS NULL
     OR cardinality(p_order_ids) < 1
     OR cardinality(p_order_ids) > 100 THEN
    RETURN;
  END IF;

  SELECT t.service_status::text
  INTO v_service_status
  FROM public.tenants t
  WHERE t.id = seller
    AND t.deleted_at IS NULL;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF v_service_status IN ('SUSPENDED', 'CLOSED') THEN
    v_scope_mode := 'TENANT_SUSPENDED';
  ELSE
    SELECT c.id, c.contract_kind::text, c.version, c.plan_version_id, c.asn_warehouse_selection
    INTO v_contract_id, v_contract_kind, v_contract_version, v_contract_plan_version_id, v_contract_selection
    FROM public.tenants t
    JOIN public.seller_contracts c
      ON c.id = t.current_contract_id AND c.tenant_id = t.id
    WHERE t.id = seller
      AND t.deleted_at IS NULL
      AND (
        (c.contract_kind = 'STANDARD' AND c.status IN ('ACCEPTED', 'CONFIRMED'))
        OR (c.contract_kind = 'CUSTOM' AND c.status = 'CONFIRMED')
      )
      AND c.effective_from <= business_day
      AND (c.effective_to IS NULL OR c.effective_to > business_day);

    IF FOUND THEN
      SELECT pc.id, pc.plan_version_id, pc.asn_warehouse_selection
      INTO v_applied_id, v_applied_plan_version_id, v_applied_selection
      FROM public.seller_plan_changes pc
      WHERE pc.tenant_id = seller
        AND pc.contract_id = v_contract_id
        AND pc.status = 'APPLIED'
        AND pc.effective_on <= business_day
      ORDER BY pc.effective_on DESC, pc.created_at DESC, pc.id DESC
      LIMIT 1;

      v_ever_configured := (v_contract_selection IS NOT NULL) OR EXISTS (
        SELECT 1
        FROM public.seller_plan_changes pc
        WHERE pc.tenant_id = seller
          AND pc.contract_id = v_contract_id
          AND pc.status = 'APPLIED'
          AND pc.effective_on <= business_day
          AND pc.asn_warehouse_selection IS NOT NULL
      );

      SELECT v.warehouse_allowance, sp.code
      INTO v_plan_allowance, v_plan_code
      FROM public.service_plan_versions v
      JOIN public.subscription_plans sp ON sp.id = v.plan_id
      WHERE v.id = coalesce(v_applied_plan_version_id, v_contract_plan_version_id);

      IF FOUND THEN
        v_selection := CASE WHEN v_applied_id IS NOT NULL THEN v_applied_selection ELSE v_contract_selection END;
        IF v_selection IS NULL THEN
          v_scope_mode := CASE WHEN v_ever_configured THEN 'INCONSISTENT' ELSE 'LEGACY' END;
        ELSIF v_contract_kind = 'CUSTOM'
              OR v_plan_code = 'ENTERPRISE'
              OR NOT public.orca_valid_asn_warehouse_selection(v_selection) THEN
          v_scope_mode := 'INCONSISTENT';
        ELSE
          SELECT array_agg(elem::uuid ORDER BY elem::uuid)
          INTO v_ids
          FROM jsonb_array_elements_text(v_selection -> 'warehouseIds') AS elem;
          IF coalesce(cardinality(v_ids), 0) >= 1
             AND NOT (v_plan_code = 'BASIC' AND cardinality(v_ids) <> 1)
             AND NOT (v_plan_code = 'STANDARD' AND cardinality(v_ids) > least(3, v_plan_allowance))
             AND NOT (v_plan_code NOT IN ('BASIC', 'STANDARD') AND cardinality(v_ids) > v_plan_allowance) THEN
            v_scope_mode := 'SELECTED';
            SELECT coalesce(array_agg(w.id ORDER BY w.id), ARRAY[]::uuid[])
            INTO v_eligible_ids
            FROM public.warehouses w
            WHERE w.id = ANY(v_ids)
              AND w.ownership_scope = 'PLATFORM'
              AND w.status = 'ACTIVE'
              AND w.deleted_at IS NULL;
          ELSE
            v_scope_mode := 'INCONSISTENT';
          END IF;
        END IF;
      END IF;
    END IF;
  END IF;

  v_scope_fp := concat_ws(':',
    v_service_status,
    v_scope_mode,
    coalesce(v_contract_id::text, ''),
    coalesce(v_contract_version::text, ''),
    coalesce(v_applied_id::text, ''),
    coalesce(array_to_string(v_eligible_ids, ','), '')
  );

  RETURN QUERY
    SELECT
      o.id,
      o.kind::text,
      o.status::text,
      o.version,
      o.delivery_tier,
      o.to_province_code,
      o.to_ward_code,
      o.to_district_code,
      o.collection_mode,
      trim_scale(o.cod_amount)::text,
      trim_scale(o.customer_shipping_fee)::text,
      o.shipping_fee_payer::text,
      trim_scale(o.declared_value)::text,
      coalesce((SELECT sum(oi.qty)::integer FROM public.order_items oi WHERE oi.tenant_id = o.tenant_id AND oi.order_id = o.id), 0),
      v_scope_fp,
      v_eligible_ids,
      coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'fulfillmentOrderId', fo.id,
          'sequenceNo', fo.sequence_no,
          'warehouseId', fo.warehouse_id,
          'warehouseCode', w.code,
          'warehouseName', w.name,
          'warehouseActive', (w.ownership_scope = 'PLATFORM' AND w.status = 'ACTIVE' AND w.deleted_at IS NULL),
          'status', fo.status::text,
          'version', fo.version,
          'codVnd', trim_scale(fo.cod_amount)::text,
          'itemQty', coalesce((
            SELECT sum(foi.qty)::integer
            FROM public.fulfillment_order_items foi
            WHERE foi.tenant_id = fo.tenant_id AND foi.fulfillment_order_id = fo.id
          ), 0),
          'itemValueVnd', trim_scale(coalesce((
            SELECT sum(foi.qty * oi.unit_price)
            FROM public.fulfillment_order_items foi
            JOIN public.order_items oi ON oi.id = foi.parent_order_item_id AND oi.tenant_id = fo.tenant_id
            WHERE foi.tenant_id = fo.tenant_id AND foi.fulfillment_order_id = fo.id
          ), 0))::text,
          'packing', (
            SELECT CASE WHEN pr.id IS NULL THEN NULL ELSE jsonb_build_object(
              'id', pr.id,
              'version', pr.version,
              'packedAt', pr.packed_at,
              'contentVerifiedAt', pr.content_verified_at,
              'actualWeightG', pr.actual_weight_g,
              'actualLengthCm', pr.actual_length_cm,
              'actualWidthCm', pr.actual_width_cm,
              'actualHeightCm', pr.actual_height_cm
            ) END
            FROM public.packing_records pr
            WHERE pr.tenant_id = fo.tenant_id AND pr.fulfillment_order_id = fo.id
            LIMIT 1
          ),
          'outboundShipment', (
            (
              SELECT jsonb_build_object(
                'hasConfirmed', coalesce(bool_or(s.booking_state IN ('CONFIRMED', 'COMPLETED')), false),
                'hasPending', coalesce(bool_or(
                  s.booking_state IN ('INTENT', 'REQUESTED', 'UNKNOWN', 'CANCEL_REQUESTED', 'CANCEL_UNKNOWN')
                ), false),
                'fingerprint', coalesce(string_agg(
                  concat_ws(':', s.id::text, s.booking_state::text, s.version::text, coalesce(s.tracking_number, '')),
                  '|' ORDER BY s.id ASC
                ), '')
              )
              FROM public.shipments s
              WHERE s.tenant_id = fo.tenant_id
                AND s.fulfillment_order_id = fo.id
                AND s.direction = 'OUTBOUND'
            ) || coalesce((
              SELECT jsonb_build_object(
                'trackingNumber', nullif(btrim(s2.tracking_number), ''),
                'carrierCode', c.code
              )
              FROM public.shipments s2
              JOIN public.carriers c ON c.id = s2.carrier_id
              WHERE s2.tenant_id = fo.tenant_id
                AND s2.fulfillment_order_id = fo.id
                AND s2.direction = 'OUTBOUND'
                AND length(btrim(coalesce(s2.tracking_number, ''))) > 0
                AND s2.booking_state IN ('CONFIRMED', 'COMPLETED', 'CANCEL_REQUESTED', 'CANCEL_UNKNOWN', 'CANCELLED')
              ORDER BY s2.active DESC, (s2.booking_state IN ('CONFIRMED', 'COMPLETED')) DESC, s2.created_at DESC, s2.id DESC
              LIMIT 1
            ), jsonb_build_object('trackingNumber', NULL, 'carrierCode', NULL))
          ),
          'recordedFreight', (
            SELECT jsonb_build_object(
              'billableEventId', b.id,
              'amountVnd', trim_scale(b.amount_vnd)::text,
              'recordedAt', b.event_at
            )
            FROM public.packing_records pr
            JOIN public.billable_events b
              ON b.tenant_id = pr.tenant_id
             AND b.fee_type = 'FREIGHT'
             AND b.ref_type = 'PACKING_RECORD'
             AND b.ref_id = pr.id
             AND b.component_key = 'outbound-freight'
            WHERE pr.tenant_id = fo.tenant_id
              AND pr.fulfillment_order_id = fo.id
              AND EXISTS (
                SELECT 1
                FROM public.shipments s
                WHERE s.tenant_id = pr.tenant_id
                  AND s.fulfillment_order_id = fo.id
                  AND s.packing_record_id = pr.id
                  AND s.direction = 'OUTBOUND'
                  AND length(btrim(coalesce(s.tracking_number, ''))) > 0
                  AND s.booking_state IN ('CONFIRMED', 'COMPLETED', 'CANCELLED', 'CANCEL_REQUESTED', 'CANCEL_UNKNOWN')
              )
            ORDER BY b.event_at DESC, b.id DESC
            LIMIT 1
          )
        ) ORDER BY fo.sequence_no ASC)
        FROM public.fulfillment_orders fo
        JOIN public.warehouses w ON w.id = fo.warehouse_id
        WHERE fo.tenant_id = o.tenant_id AND fo.parent_order_id = o.id
      ), '[]'::jsonb)
    FROM public.orders o
    WHERE o.tenant_id = seller
      AND o.id = ANY(p_order_ids);
END $$;

COMMIT;

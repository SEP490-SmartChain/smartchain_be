-- ORCA-SELLER-FREIGHT-001: Scoped DB routines for Seller Owner freight estimation (D1, D2, D6).
-- Security boundary:
-- - freight_quote.read is NEVER added to orca_resource_allowed(), so direct table SELECTs
--   on carrier_accounts, routing_rules, routing_rule_versions, inventory_stocks, and
--   billable_events return 0 rows under freight_quote.read.
-- - Execution is restricted to app_user / orca_app (never PUBLIC, never orca_worker_app).
-- - Each SECURITY DEFINER routine re-validates TENANT scope, pure SELLER_OWNER role,
--   seller identity, contract effectiveness in Asia/Ho_Chi_Minh business day, and D2
--   selected warehouse membership.

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION public.orca_seller_freight_warehouse_scope()
RETURNS TABLE("mode" text, "warehouseIds" uuid[])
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
  v_active_ids uuid[];
  v_count integer;
BEGIN
  IF current_setting('app.actor_scope', true) IS DISTINCT FROM 'TENANT'
     OR nullif(current_setting('app.seller_user', true), '') IS NULL
     OR nullif(current_setting('app.platform_user', true), '') IS NOT NULL
     OR seller IS NULL
     OR current_setting('app.orca_action', true) IS DISTINCT FROM 'freight_quote.read'
     OR NOT public.orca_has_seller_role(ARRAY['SELLER_OWNER']) THEN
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
    RETURN QUERY SELECT 'TENANT_SUSPENDED'::text, ARRAY[]::uuid[];
    RETURN;
  END IF;

  SELECT c.id, c.contract_kind::text, c.plan_version_id, c.asn_warehouse_selection
  INTO v_contract_id, v_contract_kind, v_contract_plan_version_id, v_contract_selection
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

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'NO_CONTRACT'::text, ARRAY[]::uuid[];
    RETURN;
  END IF;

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

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'NO_CONTRACT'::text, ARRAY[]::uuid[];
    RETURN;
  END IF;

  IF v_applied_id IS NOT NULL THEN
    v_selection := v_applied_selection;
  ELSE
    v_selection := v_contract_selection;
  END IF;

  IF v_selection IS NULL THEN
    IF v_ever_configured THEN
      RETURN QUERY SELECT 'INCONSISTENT'::text, ARRAY[]::uuid[];
    ELSE
      RETURN QUERY SELECT 'LEGACY'::text, ARRAY[]::uuid[];
    END IF;
    RETURN;
  END IF;

  IF v_contract_kind = 'CUSTOM'
     OR v_plan_code = 'ENTERPRISE'
     OR NOT public.orca_valid_asn_warehouse_selection(v_selection) THEN
    RETURN QUERY SELECT 'INCONSISTENT'::text, ARRAY[]::uuid[];
    RETURN;
  END IF;

  SELECT array_agg(elem::uuid ORDER BY elem::uuid)
  INTO v_ids
  FROM jsonb_array_elements_text(v_selection -> 'warehouseIds') AS elem;

  v_count := coalesce(cardinality(v_ids), 0);
  IF v_count < 1 THEN
    RETURN QUERY SELECT 'INCONSISTENT'::text, ARRAY[]::uuid[];
    RETURN;
  END IF;

  IF v_plan_code = 'BASIC' AND v_count <> 1 THEN
    RETURN QUERY SELECT 'INCONSISTENT'::text, ARRAY[]::uuid[];
    RETURN;
  END IF;

  IF v_plan_code = 'STANDARD' AND v_count > least(3, v_plan_allowance) THEN
    RETURN QUERY SELECT 'INCONSISTENT'::text, ARRAY[]::uuid[];
    RETURN;
  END IF;

  IF v_plan_code NOT IN ('BASIC', 'STANDARD') AND v_count > v_plan_allowance THEN
    RETURN QUERY SELECT 'INCONSISTENT'::text, ARRAY[]::uuid[];
    RETURN;
  END IF;

  SELECT coalesce(array_agg(w.id ORDER BY w.id), ARRAY[]::uuid[])
  INTO v_active_ids
  FROM public.warehouses w
  WHERE w.id = ANY(v_ids)
    AND w.ownership_scope = 'PLATFORM'
    AND w.status = 'ACTIVE'
    AND w.deleted_at IS NULL;

  RETURN QUERY SELECT 'SELECTED'::text, v_active_ids;
END $$;

CREATE FUNCTION public.orca_seller_freight_origins()
RETURNS TABLE("scopeMode" text, "warehouseId" uuid, "code" text, "name" text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_mode text;
  v_ids uuid[];
BEGIN
  SELECT s.mode, s."warehouseIds"
  INTO v_mode, v_ids
  FROM public.orca_seller_freight_warehouse_scope() s;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF v_mode <> 'SELECTED' OR coalesce(cardinality(v_ids), 0) = 0 THEN
    RETURN QUERY SELECT v_mode, NULL::uuid, NULL::text, NULL::text;
    RETURN;
  END IF;

  RETURN QUERY
    SELECT v_mode, w.id, w.code, w.name
    FROM public.warehouses w
    WHERE w.id = ANY(v_ids)
      AND w.ownership_scope = 'PLATFORM'
      AND w.status = 'ACTIVE'
      AND w.deleted_at IS NULL
    ORDER BY w.name ASC, w.id ASC;
END $$;

CREATE FUNCTION public.orca_seller_freight_quote_material(
  p_warehouse_id uuid,
  p_environment "DeploymentEnvironment",
  p_to_province_code text,
  p_to_ward_code text
)
RETURNS TABLE(
  "status" text,
  "origin" jsonb,
  "originGeo" jsonb,
  "destinationGeo" jsonb,
  "accounts" jsonb,
  "services" jsonb,
  "zones" jsonb,
  "rules" jsonb,
  "endpoints" jsonb
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  seller uuid := nullif(current_setting('app.current_tenant', true), '')::uuid;
  v_mode text;
  v_ids uuid[];
  v_warehouse record;
  v_origin_geo jsonb;
  v_dest_geo jsonb;
  v_origin_province text;
  v_dest_province text;
  v_accounts jsonb;
  v_services jsonb;
  v_zones jsonb;
  v_rules jsonb;
  v_endpoints jsonb;
BEGIN
  SELECT s.mode, s."warehouseIds"
  INTO v_mode, v_ids
  FROM public.orca_seller_freight_warehouse_scope() s;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF v_mode IN ('TENANT_SUSPENDED', 'NO_CONTRACT', 'INCONSISTENT') THEN
    RETURN QUERY SELECT v_mode, NULL::jsonb, NULL::jsonb, NULL::jsonb, NULL::jsonb, NULL::jsonb, NULL::jsonb, NULL::jsonb, NULL::jsonb;
    RETURN;
  END IF;

  IF v_mode <> 'SELECTED'
     OR p_warehouse_id IS NULL
     OR p_environment IS NULL
     OR NOT (p_warehouse_id = ANY(v_ids)) THEN
    RETURN QUERY SELECT 'ORIGIN_UNAVAILABLE'::text, NULL::jsonb, NULL::jsonb, NULL::jsonb, NULL::jsonb, NULL::jsonb, NULL::jsonb, NULL::jsonb, NULL::jsonb;
    RETURN;
  END IF;

  SELECT w.id, w.code, w.name, w.province_code, w.ward_code
  INTO v_warehouse
  FROM public.warehouses w
  WHERE w.id = p_warehouse_id
    AND w.ownership_scope = 'PLATFORM'
    AND w.status = 'ACTIVE'
    AND w.deleted_at IS NULL;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'ORIGIN_UNAVAILABLE'::text, NULL::jsonb, NULL::jsonb, NULL::jsonb, NULL::jsonb, NULL::jsonb, NULL::jsonb, NULL::jsonb, NULL::jsonb;
    RETURN;
  END IF;

  SELECT
    CASE
      WHEN p1.type = 'PROVINCE' THEN p1.code
      WHEN p2.type = 'PROVINCE' THEN p2.code
      ELSE NULL
    END,
    jsonb_build_object(
      'code', d.code,
      'type', d.type::text,
      'name', d.name,
      'parent', CASE
        WHEN p1.code IS NULL THEN NULL
        ELSE jsonb_build_object(
          'code', p1.code,
          'type', p1.type::text,
          'name', p1.name,
          'parent', CASE
            WHEN p2.code IS NULL THEN NULL
            ELSE jsonb_build_object('code', p2.code, 'type', p2.type::text, 'name', p2.name, 'parent', NULL)
          END
        )
      END,
      'locationMappings', coalesce((
        SELECT jsonb_agg(jsonb_build_object('carrierId', m.carrier_id, 'carrierLocationCode', m.carrier_location_code))
        FROM public.carrier_location_mappings m
        WHERE m.division_code = d.code
      ), '[]'::jsonb)
    )
  INTO v_origin_province, v_origin_geo
  FROM public.admin_divisions d
  LEFT JOIN public.admin_divisions p1 ON p1.code = d.parent_code
  LEFT JOIN public.admin_divisions p2 ON p2.code = p1.parent_code
  WHERE d.code = v_warehouse.ward_code
    AND d.type = 'WARD';

  IF NOT FOUND OR v_origin_province IS NULL THEN
    RETURN QUERY SELECT 'ORIGIN_UNAVAILABLE'::text, NULL::jsonb, NULL::jsonb, NULL::jsonb, NULL::jsonb, NULL::jsonb, NULL::jsonb, NULL::jsonb, NULL::jsonb;
    RETURN;
  END IF;

  SELECT
    CASE
      WHEN p1.type = 'PROVINCE' THEN p1.code
      WHEN p2.type = 'PROVINCE' THEN p2.code
      ELSE NULL
    END,
    jsonb_build_object(
      'code', d.code,
      'type', d.type::text,
      'name', d.name,
      'parent', CASE
        WHEN p1.code IS NULL THEN NULL
        ELSE jsonb_build_object(
          'code', p1.code,
          'type', p1.type::text,
          'name', p1.name,
          'parent', CASE
            WHEN p2.code IS NULL THEN NULL
            ELSE jsonb_build_object('code', p2.code, 'type', p2.type::text, 'name', p2.name, 'parent', NULL)
          END
        )
      END,
      'locationMappings', coalesce((
        SELECT jsonb_agg(jsonb_build_object('carrierId', m.carrier_id, 'carrierLocationCode', m.carrier_location_code))
        FROM public.carrier_location_mappings m
        WHERE m.division_code = d.code
      ), '[]'::jsonb)
    )
  INTO v_dest_province, v_dest_geo
  FROM public.admin_divisions d
  LEFT JOIN public.admin_divisions p1 ON p1.code = d.parent_code
  LEFT JOIN public.admin_divisions p2 ON p2.code = p1.parent_code
  WHERE d.code = p_to_ward_code
    AND d.type = 'WARD';

  IF NOT FOUND OR v_dest_province IS NULL OR v_dest_province IS DISTINCT FROM p_to_province_code THEN
    RETURN QUERY SELECT
      'INVALID_ADDRESS'::text,
      jsonb_build_object('id', v_warehouse.id, 'code', v_warehouse.code, 'name', v_warehouse.name),
      NULL::jsonb, NULL::jsonb, NULL::jsonb, NULL::jsonb, NULL::jsonb, NULL::jsonb, NULL::jsonb;
    RETURN;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', ca.id,
    'carrierId', ca.carrier_id,
    'carrierCode', c.code,
    'environment', ca.environment::text,
    'keyVersion', ca.key_version,
    'encryptedCredentials', ca.encrypted_credentials,
    'pickupMapping', ca.pickup_mapping
  ) ORDER BY ca.id ASC), '[]'::jsonb)
  INTO v_accounts
  FROM public.carrier_accounts ca
  JOIN public.carriers c ON c.id = ca.carrier_id
  WHERE ca.warehouse_id = v_warehouse.id
    AND ca.environment = p_environment
    AND ca.status = 'CONNECTED'
    AND c.is_active = true
    AND c.deleted_at IS NULL
    AND c.code IN ('GHN', 'GHTK');

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', cs.id,
    'code', cs.code,
    'carrierId', cs.carrier_id,
    'maxWeightG', cs.max_weight_g,
    'maxLengthCm', cs.max_length_cm,
    'maxWidthCm', cs.max_width_cm,
    'maxHeightCm', cs.max_height_cm,
    'maxDimensionSumCm', cs.max_dimension_sum_cm
  ) ORDER BY cs.id ASC), '[]'::jsonb)
  INTO v_services
  FROM public.carrier_services cs
  JOIN public.carriers c ON c.id = cs.carrier_id
  WHERE cs.is_active = true
    AND cs.deleted_at IS NULL
    AND c.is_active = true
    AND c.deleted_at IS NULL
    AND c.code IN ('GHN', 'GHTK');

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'carrierId', cz.carrier_id,
    'etaDays', cz.eta_days
  ) ORDER BY cz.carrier_id ASC), '[]'::jsonb)
  INTO v_zones
  FROM public.carrier_zones cz
  WHERE cz.from_province = v_origin_province
    AND cz.to_province = v_dest_province;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', r.id,
    'publishedVersion', r.published_version,
    'snapshot', rv.snapshot
  ) ORDER BY r.id ASC), '[]'::jsonb)
  INTO v_rules
  FROM public.routing_rules r
  JOIN public.routing_rule_versions rv
    ON rv.rule_id = r.id
   AND rv.version = r.published_version
   AND rv.tenant_id IS NULL
   AND rv.ownership_scope = 'PLATFORM'
  WHERE r.tenant_id IS NULL
    AND r.ownership_scope = 'PLATFORM'
    AND r.kind = 'CARRIER'
    AND r.is_active = true
    AND r.deleted_at IS NULL
    AND r.published_version IS NOT NULL
    AND (r.warehouse_id IS NULL OR r.warehouse_id = v_warehouse.id)
    AND (r.exception_tenant_id IS NULL OR r.exception_tenant_id = seller);

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'carrierCode', c.code,
    'environment', ce.environment::text,
    'baseUrl', ce.base_url,
    'apiVersion', ce.api_version
  ) ORDER BY c.code ASC, ce.api_version NULLS FIRST), '[]'::jsonb)
  INTO v_endpoints
  FROM public.carrier_endpoints ce
  JOIN public.carriers c ON c.id = ce.carrier_id
  WHERE ce.environment = p_environment
    AND ce.is_active = true
    AND ce.deleted_at IS NULL
    AND c.is_active = true
    AND c.deleted_at IS NULL
    AND c.code IN ('GHN', 'GHTK');

  RETURN QUERY SELECT
    'OK'::text,
    jsonb_build_object('id', v_warehouse.id, 'code', v_warehouse.code, 'name', v_warehouse.name),
    v_origin_geo,
    v_dest_geo,
    v_accounts,
    v_services,
    v_zones,
    v_rules,
    v_endpoints;
END $$;

CREATE FUNCTION public.orca_seller_order_freight_projection(p_order_ids uuid[])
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
                'hasConfirmed', coalesce(bool_or(s.booking_state = 'CONFIRMED'), false),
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
                  AND s.booking_state IN ('CONFIRMED', 'CANCELLED', 'CANCEL_REQUESTED', 'CANCEL_UNKNOWN')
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

REVOKE ALL ON FUNCTION public.orca_seller_freight_warehouse_scope() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.orca_seller_freight_origins() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.orca_seller_freight_quote_material(uuid, "DeploymentEnvironment", text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.orca_seller_order_freight_projection(uuid[]) FROM PUBLIC;

DO $$
DECLARE principal text;
BEGIN
  FOREACH principal IN ARRAY ARRAY['app_user', 'orca_app'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = principal) THEN
      EXECUTE format(
        'GRANT EXECUTE ON FUNCTION public.orca_seller_freight_warehouse_scope(), public.orca_seller_freight_origins(), public.orca_seller_freight_quote_material(uuid, "DeploymentEnvironment", text, text), public.orca_seller_order_freight_projection(uuid[]) TO %I',
        principal
      );
    END IF;
  END LOOP;
END $$;

COMMIT;

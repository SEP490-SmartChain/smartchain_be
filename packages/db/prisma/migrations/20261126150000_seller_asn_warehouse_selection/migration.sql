BEGIN;

ALTER TABLE public.seller_contracts
  ADD COLUMN asn_warehouse_selection jsonb;

ALTER TABLE public.seller_plan_changes
  ADD COLUMN asn_warehouse_selection jsonb;

CREATE FUNCTION public.orca_valid_asn_warehouse_selection(selection jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = pg_catalog, public
AS $$
  SELECT
    jsonb_typeof(selection) = 'object'
    AND (SELECT count(*) FROM jsonb_object_keys(selection)) = 2
    AND selection ? 'version'
    AND selection ? 'warehouseIds'
    AND selection -> 'version' = '1'::jsonb
    AND jsonb_typeof(selection -> 'warehouseIds') = 'array'
    AND jsonb_array_length(selection -> 'warehouseIds') BETWEEN 1 AND 3
    AND NOT EXISTS (
      SELECT 1
      FROM (
        SELECT
          elem,
          ord,
          lag(elem #>> '{}') OVER (ORDER BY ord) AS prev_id
        FROM jsonb_array_elements(selection -> 'warehouseIds') WITH ORDINALITY AS t(elem, ord)
      ) items
      WHERE jsonb_typeof(items.elem) <> 'string'
        OR (items.elem #>> '{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        OR (items.prev_id IS NOT NULL AND (items.elem #>> '{}') <= items.prev_id)
    );
$$;

GRANT EXECUTE ON FUNCTION public.orca_valid_asn_warehouse_selection(jsonb) TO PUBLIC;

ALTER TABLE public.seller_contracts
  ADD CONSTRAINT seller_contracts_asn_warehouse_selection_valid
  CHECK (asn_warehouse_selection IS NULL OR public.orca_valid_asn_warehouse_selection(asn_warehouse_selection));

ALTER TABLE public.seller_plan_changes
  ADD CONSTRAINT seller_plan_changes_asn_warehouse_selection_valid
  CHECK (asn_warehouse_selection IS NULL OR public.orca_valid_asn_warehouse_selection(asn_warehouse_selection));

CREATE FUNCTION public.orca_seller_contract_warehouse_selection_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.contract_kind = 'CUSTOM' AND NEW.asn_warehouse_selection IS NOT NULL THEN
    RAISE EXCEPTION 'custom_contract_warehouse_selection_forbidden' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.asn_warehouse_selection IS DISTINCT FROM OLD.asn_warehouse_selection THEN
    RAISE EXCEPTION 'seller_contract_warehouse_selection_immutable' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER orca_seller_contract_warehouse_selection_guard
  BEFORE INSERT OR UPDATE ON public.seller_contracts
  FOR EACH ROW
  EXECUTE FUNCTION public.orca_seller_contract_warehouse_selection_guard();

CREATE FUNCTION public.orca_asn_warehouse_scope()
RETURNS TABLE("mode" text, "warehouseIds" uuid[], "warehouseAllowance" integer)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  seller uuid := nullif(current_setting('app.current_tenant', true), '')::uuid;
  action text := current_setting('app.orca_action', true);
  business_day date := (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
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
  v_count integer;
BEGIN
  IF current_setting('app.actor_scope', true) IS DISTINCT FROM 'TENANT'
     OR seller IS NULL THEN
    RETURN;
  END IF;

  IF NOT (
    (
      action IN ('asn.create', 'asn.update')
      AND coalesce(public.orca_resource_allowed('asn', seller, NULL::uuid, split_part(action, '.', 2)), false)
    )
    OR (
      action = 'inventory.read'
      AND coalesce(public.orca_resource_allowed('inventory', seller, NULL::uuid, 'read'), false)
    )
  ) THEN
    RETURN;
  END IF;

  SELECT c.id, c.contract_kind, c.plan_version_id, c.asn_warehouse_selection
  INTO v_contract_id, v_contract_kind, v_contract_plan_version_id, v_contract_selection
  FROM public.tenants t
  JOIN public.seller_contracts c
    ON c.id = t.current_contract_id AND c.tenant_id = t.id
  WHERE t.id = seller
    AND c.status IN ('ACCEPTED', 'CONFIRMED')
    AND c.effective_from <= business_day
    AND (c.effective_to IS NULL OR c.effective_to > business_day);

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'NO_CONTRACT'::text, NULL::uuid[], NULL::integer;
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
    RETURN QUERY SELECT 'NO_CONTRACT'::text, NULL::uuid[], NULL::integer;
    RETURN;
  END IF;

  IF v_applied_id IS NOT NULL THEN
    v_selection := v_applied_selection;
  ELSE
    v_selection := v_contract_selection;
  END IF;

  IF v_selection IS NULL THEN
    IF v_ever_configured THEN
      RETURN QUERY SELECT 'INCONSISTENT'::text, NULL::uuid[], v_plan_allowance;
    ELSE
      RETURN QUERY SELECT 'LEGACY'::text, NULL::uuid[], v_plan_allowance;
    END IF;
    RETURN;
  END IF;

  IF v_contract_kind = 'CUSTOM'
     OR v_plan_code = 'ENTERPRISE'
     OR NOT public.orca_valid_asn_warehouse_selection(v_selection) THEN
    RETURN QUERY SELECT 'INCONSISTENT'::text, NULL::uuid[], v_plan_allowance;
    RETURN;
  END IF;

  SELECT array_agg(elem::uuid ORDER BY elem::uuid)
  INTO v_ids
  FROM jsonb_array_elements_text(v_selection -> 'warehouseIds') AS elem;

  v_count := coalesce(cardinality(v_ids), 0);
  IF v_count < 1 THEN
    RETURN QUERY SELECT 'INCONSISTENT'::text, NULL::uuid[], v_plan_allowance;
    RETURN;
  END IF;

  IF v_plan_code = 'BASIC' AND v_count <> 1 THEN
    RETURN QUERY SELECT 'INCONSISTENT'::text, NULL::uuid[], v_plan_allowance;
    RETURN;
  END IF;

  IF v_plan_code = 'STANDARD' AND v_count > least(3, v_plan_allowance) THEN
    RETURN QUERY SELECT 'INCONSISTENT'::text, NULL::uuid[], v_plan_allowance;
    RETURN;
  END IF;

  IF v_plan_code NOT IN ('BASIC', 'STANDARD') AND v_count > v_plan_allowance THEN
    RETURN QUERY SELECT 'INCONSISTENT'::text, NULL::uuid[], v_plan_allowance;
    RETURN;
  END IF;

  RETURN QUERY SELECT 'SELECTED'::text, v_ids, v_plan_allowance;
END $$;

REVOKE ALL ON FUNCTION public.orca_asn_warehouse_scope() FROM PUBLIC;
DO $$
DECLARE principal text;
BEGIN
  FOREACH principal IN ARRAY ARRAY['app_user', 'orca_app'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = principal) THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_asn_warehouse_scope() TO %I', principal);
    END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.orca_asn_warehouse_storage_capacity(warehouse uuid)
RETURNS TABLE("warehouseId" uuid, "availableVolumeM3" text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF current_setting('app.actor_scope', true) IS DISTINCT FROM 'TENANT'
     OR current_setting('app.orca_action', true) IS DISTINCT FROM 'asn.create'
     OR NOT coalesce(public.orca_resource_allowed(
       'asn', nullif(current_setting('app.current_tenant', true), '')::uuid, warehouse, 'create'
     ), false) THEN
    RETURN;
  END IF;

  RETURN QUERY
    WITH scope AS (
      SELECT s.mode, s."warehouseIds"
      FROM public.orca_asn_warehouse_scope() s
    ), target AS (
      SELECT w.id
      FROM public.warehouses w
      WHERE w.id = warehouse
        AND w.ownership_scope = 'PLATFORM'
        AND w.status = 'ACTIVE'
        AND w.deleted_at IS NULL
        AND EXISTS (
          SELECT 1
          FROM scope sc
          WHERE sc.mode = 'LEGACY'
             OR (sc.mode = 'SELECTED' AND w.id = ANY(sc."warehouseIds"))
        )
    ), bins AS (
      SELECT b.id, b.max_volume_m3
      FROM target w
      JOIN public.bin_locations b ON b.warehouse_id = w.id AND b.is_active
      JOIN public.warehouse_zones z ON z.id = b.zone_id AND z.warehouse_id = w.id
      WHERE z.is_active AND z.zone_type = 'STORAGE'
    ), occupied AS (
      SELECT s.bin_id, sum(s.on_hand_qty::numeric * s.unit_volume_m3) AS volume,
        bool_or(s.unit_volume_m3 IS NULL OR s.unit_volume_m3 <= 0) AS unknown_volume
      FROM bins b
      JOIN public.inventory_stocks s ON s.bin_id = b.id AND s.warehouse_id = warehouse
      WHERE s.on_hand_qty > 0
      GROUP BY s.bin_id
    ), reserved AS (
      SELECT t.to_bin_id, sum((t.qty - t.confirmed_qty)::numeric * s.unit_volume_m3) AS volume,
        bool_or(s.unit_volume_m3 IS NULL OR s.unit_volume_m3 <= 0) AS unknown_volume
      FROM bins b
      JOIN public.putaway_tasks t ON t.to_bin_id = b.id AND t.warehouse_id = warehouse
      LEFT JOIN public.inventory_stocks s ON s.tenant_id = t.tenant_id
        AND s.warehouse_id = warehouse AND s.lot_id = t.lot_id
        AND s.bin_id = t.from_bin_id AND s.stock_state = 'RECEIVING'
      WHERE t.task_kind = 'INBOUND' AND t.status IN ('OPEN', 'ASSIGNED')
        AND t.qty > t.confirmed_qty
      GROUP BY t.to_bin_id
    ), totals AS (
      SELECT CASE
        WHEN coalesce(bool_or(o.unknown_volume), false)
          OR coalesce(bool_or(r.unknown_volume), false) THEN NULL
        ELSE coalesce(sum(greatest(b.max_volume_m3 - coalesce(o.volume, 0)
          - coalesce(r.volume, 0), 0)), 0)::text
      END AS available
      FROM bins b
      LEFT JOIN occupied o ON o.bin_id = b.id
      LEFT JOIN reserved r ON r.to_bin_id = b.id
    )
    SELECT w.id, totals.available FROM target w CROSS JOIN totals;
END $$;

REVOKE ALL ON FUNCTION public.orca_asn_warehouse_storage_capacity(uuid) FROM PUBLIC;
DO $$
DECLARE principal text;
BEGIN
  FOREACH principal IN ARRAY ARRAY['app_user', 'orca_app'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = principal) THEN
      EXECUTE format(
        'GRANT EXECUTE ON FUNCTION public.orca_asn_warehouse_storage_capacity(uuid) TO %I', principal
      );
    END IF;
  END LOOP;
END $$;

CREATE FUNCTION public.orca_plan_change_worker_warehouse_check(selected_ids uuid[])
RETURNS TABLE("allSelectedActive" boolean, "requiredWarehouseIds" uuid[])
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  seller uuid := nullif(current_setting('app.current_tenant', true), '')::uuid;
  expected_count integer := coalesce(cardinality(selected_ids), 0);
  active_count integer := 0;
  required_ids uuid[];
BEGIN
  IF seller IS NULL
     OR current_setting('app.system_job', true) IS DISTINCT FROM 'commercial_plan_change'
     OR current_setting('app.orca_action', true) IS DISTINCT FROM 'contract.update'
     OR NOT coalesce(public.orca_commercial_worker_scope(seller), false) THEN
    RETURN;
  END IF;

  IF expected_count > 0 THEN
    SELECT count(DISTINCT w.id)::integer
    INTO active_count
    FROM public.warehouses w
    WHERE w.id = ANY(selected_ids)
      AND w.ownership_scope = 'PLATFORM'
      AND w.status = 'ACTIVE'
      AND w.deleted_at IS NULL;
  END IF;

  SELECT coalesce(array_agg(u.warehouse_id ORDER BY u.warehouse_id), ARRAY[]::uuid[])
  INTO required_ids
  FROM (
    SELECT s.warehouse_id
    FROM public.inventory_stocks s
    WHERE s.tenant_id = seller AND s.on_hand_qty > 0
    UNION
    SELECT a.warehouse_id
    FROM public.inbound_shipments a
    WHERE a.tenant_id = seller
      AND a.status IN ('SUBMITTED', 'ARRIVED', 'RECEIVING', 'DISCREPANCY', 'READY_FOR_PUTAWAY')
  ) u;

  RETURN QUERY SELECT (active_count = expected_count), required_ids;
END $$;

REVOKE ALL ON FUNCTION public.orca_plan_change_worker_warehouse_check(uuid[]) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'orca_worker_app') THEN
    GRANT EXECUTE ON FUNCTION public.orca_plan_change_worker_warehouse_check(uuid[]) TO orca_worker_app;
  END IF;
END $$;

COMMIT;

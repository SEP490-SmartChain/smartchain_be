BEGIN;

CREATE FUNCTION public.orca_asn_warehouse_quota(asn_id uuid)
RETURNS TABLE(
  "warehouseId" uuid, "warehouseAllowance" integer, "occupiedWarehouseCount" integer,
  "projectedWarehouseCount" integer, "declaredVolumeM3" text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  seller uuid := nullif(current_setting('app.current_tenant', true), '')::uuid;
  action text := current_setting('app.orca_action', true);
  business_day date := (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
BEGIN
  IF current_setting('app.actor_scope', true) IS DISTINCT FROM 'TENANT'
     OR NOT coalesce(action IN ('asn.create', 'asn.update'), false)
     OR NOT coalesce(public.orca_resource_allowed('asn', seller, NULL::uuid, split_part(action, '.', 2)), false) THEN
    RETURN;
  END IF;

  RETURN QUERY
    WITH draft AS (
      SELECT a.id, a.warehouse_id
      FROM public.inbound_shipments a
      WHERE a.id = asn_id AND a.tenant_id = seller AND a.status = 'DRAFT'
    ), used AS (
      SELECT s.warehouse_id FROM public.inventory_stocks s
      WHERE s.tenant_id = seller AND s.on_hand_qty > 0
      UNION
      SELECT a.warehouse_id FROM public.inbound_shipments a
      WHERE a.tenant_id = seller
        AND a.status IN ('SUBMITTED', 'ARRIVED', 'RECEIVING', 'DISCREPANCY', 'READY_FOR_PUTAWAY')
    ), allowance AS (
      SELECT v.warehouse_allowance
      FROM public.tenants t
      JOIN public.seller_contracts c ON c.id = t.current_contract_id AND c.tenant_id = t.id
      LEFT JOIN LATERAL (
        SELECT pc.plan_version_id FROM public.seller_plan_changes pc
        WHERE pc.tenant_id = seller AND pc.contract_id = c.id
          AND pc.status = 'APPLIED' AND pc.effective_on <= business_day
        ORDER BY pc.effective_on DESC, pc.created_at DESC, pc.id DESC LIMIT 1
      ) applied ON true
      JOIN public.service_plan_versions v ON v.id = coalesce(applied.plan_version_id, c.plan_version_id)
      WHERE t.id = seller AND c.status IN ('ACCEPTED', 'CONFIRMED')
        AND c.effective_from <= business_day
        AND (c.effective_to IS NULL OR c.effective_to > business_day)
    ), declared AS (
      SELECT CASE WHEN count(*) = 0 OR bool_or(m.volume IS NULL OR m.volume <= 0)
        THEN NULL ELSE sum(l.declared_qty * m.volume)::text END AS volume
      FROM draft d
      JOIN public.inbound_lines l ON l.inbound_shipment_id = d.id AND l.tenant_id = seller
      JOIN public.products p ON p.id = l.product_id AND p.tenant_id = seller
      CROSS JOIN LATERAL (SELECT round(p.length_cm*p.width_cm*p.height_cm/1000000, 6) AS volume) m
    )
    SELECT d.warehouse_id, (SELECT a.warehouse_allowance FROM allowance a),
      (SELECT count(*)::integer FROM used),
      (SELECT count(*)::integer FROM (SELECT u.warehouse_id FROM used u UNION SELECT d.warehouse_id) projected),
      declared.volume
    FROM draft d CROSS JOIN declared;
END $$;

REVOKE ALL ON FUNCTION public.orca_asn_warehouse_quota(uuid) FROM PUBLIC;
DO $$
DECLARE principal text;
BEGIN
  FOREACH principal IN ARRAY ARRAY['app_user', 'orca_app'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = principal) THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_asn_warehouse_quota(uuid) TO %I', principal);
    END IF;
  END LOOP;
END $$;

COMMIT;

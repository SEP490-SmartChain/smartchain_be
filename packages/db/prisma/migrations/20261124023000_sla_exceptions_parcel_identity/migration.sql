-- Enrich orca_sla_exceptions with operational parcel identity (order_code, parcel_no,
-- fulfillment_order_id, fulfillment_status) for both fulfillment_order and shipment SLA alerts.
-- Privacy invariant (UC-104 / UC-166): exposes warehouse operational identifiers only —
-- zero recipient PII, money/COD, hold reasons, or manual operator identifiers.
BEGIN;

-- Drop dependent overloads in reverse dependency order before extending RETURNS TABLE.
DROP FUNCTION IF EXISTS public.orca_sla_exceptions(boolean, integer, timestamptz);
DROP FUNCTION IF EXISTS public.orca_sla_exceptions(boolean, integer, timestamptz, uuid, text);
DROP FUNCTION IF EXISTS public.orca_sla_exceptions(boolean, integer, timestamptz, uuid, text, uuid);

CREATE FUNCTION public.orca_sla_exceptions(
  p_open_only boolean,
  p_limit integer,
  p_before timestamptz,
  p_warehouse_id uuid,
  p_reason_code text,
  p_before_id uuid
)
RETURNS TABLE(
  id uuid,
  reason_code text,
  status text,
  aggregate_type text,
  aggregate_id uuid,
  warehouse_id uuid,
  warehouse_code text,
  tracking_number text,
  ready_at text,
  deadline text,
  last_progress_at text,
  stall_hours integer,
  assigned_to_me boolean,
  is_assigned boolean,
  resolution_ref text,
  created_at timestamptz,
  updated_at timestamptz,
  can_retry_label boolean,
  fulfillment_order_id uuid,
  order_code text,
  parcel_no integer,
  fulfillment_status text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  actor uuid := nullif(current_setting('app.platform_user', true), '')::uuid;
BEGIN
  IF current_setting('app.actor_scope', true) IS DISTINCT FROM 'PLATFORM' OR actor IS NULL
    OR nullif(current_setting('app.seller_user', true), '') IS NOT NULL
    OR current_setting('app.orca_action', true) IS DISTINCT FROM 'shipment.read'
    OR NOT public.orca_has_platform_role(ARRAY['ORCA_ADMIN', 'OPS_DISPATCHER', 'WAREHOUSE_MANAGER'])
    OR p_limit NOT BETWEEN 1 AND 101 THEN
    RAISE EXCEPTION 'Invalid SLA queue context' USING ERRCODE = '42501';
  END IF;

  IF p_reason_code IS NOT NULL AND p_reason_code NOT IN (
    'SLA.HANDOVER_OVERDUE',
    'SLA.TRACKING_STALLED',
    'DISPATCH.LABEL_RETRIES_EXHAUSTED'
  ) THEN
    RAISE EXCEPTION 'Invalid SLA exception reason filter' USING ERRCODE = '23514';
  END IF;

  RETURN QUERY
  SELECT
    e.id,
    e.reason_code,
    e.status::text,
    e.aggregate_type,
    e.aggregate_id,
    e.warehouse_id,
    w.code,
    COALESCE(
      s.tracking_number,
      (
        SELECT s2.tracking_number
        FROM public.shipments s2
        WHERE e.aggregate_type = 'fulfillment_order'
          AND s2.fulfillment_order_id = e.aggregate_id
          AND s2.tenant_id = e.tenant_id
          AND s2.warehouse_id = e.warehouse_id
          AND s2.active
          AND s2.tracking_number IS NOT NULL
        ORDER BY s2.created_at DESC
        LIMIT 1
      )
    ),
    e.evidence_refs->>'readyAt',
    e.evidence_refs->>'deadline',
    e.evidence_refs->>'lastProgressAt',
    (e.evidence_refs->>'stallHours')::integer,
    e.assigned_to_platform_user_id IS NOT DISTINCT FROM actor,
    e.assigned_to_platform_user_id IS NOT NULL,
    e.resolution_ref,
    e.created_at,
    e.updated_at,
    CASE WHEN e.reason_code = 'DISPATCH.LABEL_RETRIES_EXHAUSTED'
      THEN e.evidence_refs->>'retryScheduledAt' IS NULL AND EXISTS(
        SELECT 1 FROM public.shipments sl
        WHERE sl.id = e.aggregate_id
          AND sl.tenant_id = e.tenant_id
          AND sl.warehouse_id = e.warehouse_id
          AND sl.active
          AND sl.booking_state = 'CONFIRMED'
          AND sl.label_url IS NULL
          AND sl.label_retry_count >= 5
      )
      ELSE false
    END,
    fo.id,
    o.external_order_code,
    fo.sequence_no,
    fo.status::text
  FROM public.operational_exceptions e
  JOIN public.warehouses w ON w.id = e.warehouse_id
  LEFT JOIN public.shipments s
    ON e.aggregate_type = 'shipment'
   AND s.id = e.aggregate_id
   AND s.tenant_id = e.tenant_id
   AND (s.warehouse_id IS NULL OR s.warehouse_id = e.warehouse_id)
  LEFT JOIN public.fulfillment_orders fo
    ON fo.tenant_id = e.tenant_id
   AND fo.warehouse_id = e.warehouse_id
   AND fo.id = CASE
     WHEN e.aggregate_type = 'fulfillment_order' THEN e.aggregate_id
     WHEN e.aggregate_type = 'shipment' THEN s.fulfillment_order_id
     ELSE NULL
   END
  LEFT JOIN public.orders o
    ON o.tenant_id = fo.tenant_id
   AND o.id = fo.parent_order_id
  WHERE e.reason_code IN ('SLA.HANDOVER_OVERDUE', 'SLA.TRACKING_STALLED', 'DISPATCH.LABEL_RETRIES_EXHAUSTED')
    AND public.orca_warehouse_allowed(e.warehouse_id)
    AND (NOT p_open_only OR e.status IN ('OPEN', 'ASSIGNED'))
    AND (
      p_before IS NULL
      OR (p_before_id IS NULL AND e.created_at < p_before)
      OR (p_before_id IS NOT NULL AND (e.created_at, e.id) < (p_before, p_before_id))
    )
    AND (p_warehouse_id IS NULL OR e.warehouse_id = p_warehouse_id)
    AND (p_reason_code IS NULL OR e.reason_code = p_reason_code)
  ORDER BY e.created_at DESC, e.id DESC
  LIMIT p_limit;
END $$;

-- Preserve 5-argument and 3-argument overloads for backward compatibility.
CREATE FUNCTION public.orca_sla_exceptions(
  p_open_only boolean,
  p_limit integer,
  p_before timestamptz,
  p_warehouse_id uuid,
  p_reason_code text
)
RETURNS TABLE(
  id uuid,
  reason_code text,
  status text,
  aggregate_type text,
  aggregate_id uuid,
  warehouse_id uuid,
  warehouse_code text,
  tracking_number text,
  ready_at text,
  deadline text,
  last_progress_at text,
  stall_hours integer,
  assigned_to_me boolean,
  is_assigned boolean,
  resolution_ref text,
  created_at timestamptz,
  updated_at timestamptz,
  can_retry_label boolean,
  fulfillment_order_id uuid,
  order_code text,
  parcel_no integer,
  fulfillment_status text
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, public AS $$
  SELECT * FROM public.orca_sla_exceptions(p_open_only, p_limit, p_before, p_warehouse_id, p_reason_code, NULL::uuid);
$$;

CREATE FUNCTION public.orca_sla_exceptions(
  p_open_only boolean,
  p_limit integer,
  p_before timestamptz
)
RETURNS TABLE(
  id uuid,
  reason_code text,
  status text,
  aggregate_type text,
  aggregate_id uuid,
  warehouse_id uuid,
  warehouse_code text,
  tracking_number text,
  ready_at text,
  deadline text,
  last_progress_at text,
  stall_hours integer,
  assigned_to_me boolean,
  is_assigned boolean,
  resolution_ref text,
  created_at timestamptz,
  updated_at timestamptz,
  can_retry_label boolean,
  fulfillment_order_id uuid,
  order_code text,
  parcel_no integer,
  fulfillment_status text
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, public AS $$
  SELECT * FROM public.orca_sla_exceptions(p_open_only, p_limit, p_before, NULL::uuid, NULL::text, NULL::uuid);
$$;

-- Narrow role-specific grants.
REVOKE ALL ON FUNCTION
  public.orca_sla_exceptions(boolean, integer, timestamptz),
  public.orca_sla_exceptions(boolean, integer, timestamptz, uuid, text),
  public.orca_sla_exceptions(boolean, integer, timestamptz, uuid, text, uuid)
FROM PUBLIC;

DO $$ DECLARE p text; BEGIN
  FOREACH p IN ARRAY ARRAY['app_user', 'orca_app'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = p) THEN
      EXECUTE format(
        'GRANT EXECUTE ON FUNCTION public.orca_sla_exceptions(boolean, integer, timestamptz), public.orca_sla_exceptions(boolean, integer, timestamptz, uuid, text), public.orca_sla_exceptions(boolean, integer, timestamptz, uuid, text, uuid) TO %I',
        p
      );
    END IF;
  END LOOP;
END $$;

COMMIT;

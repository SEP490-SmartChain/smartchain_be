-- ORCA-EXC-WORK-001: Read-only unified exception worklist projection (operations + SLA/dispatch).
-- Combines operational_exceptions across both exception.read and shipment.read scopes inside one
-- MVCC snapshot so items, counts.{all,mine,unassigned}, dedup by ID, priority ranking and
-- deep-link highlight remain consistent across pages without exposing recipient PII or financials.
BEGIN;

CREATE FUNCTION public.orca_try_parse_timestamptz(raw text)
RETURNS timestamptz
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public AS $$
BEGIN
  IF raw IS NULL OR length(btrim(raw)) = 0 THEN
    RETURN NULL;
  END IF;
  RETURN btrim(raw)::timestamptz;
EXCEPTION WHEN others THEN
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public.orca_try_parse_timestamptz(text) FROM PUBLIC;

CREATE FUNCTION public.orca_exception_worklist(
  p_state text,
  p_ownership text,
  p_warehouse_id uuid,
  p_source text,
  p_type text,
  p_reason text,
  p_highlight uuid,
  p_limit integer,
  p_cursor_mode text,
  p_cursor_tier integer,
  p_cursor_primary_ts timestamptz,
  p_cursor_created_at timestamptz,
  p_cursor_updated_at timestamptz,
  p_cursor_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  actor uuid := nullif(current_setting('app.platform_user', true), '')::uuid;
  ctx_tenant uuid := nullif(current_setting('app.current_tenant', true), '')::uuid;
  ctx_warehouse uuid := nullif(current_setting('app.warehouse', true), '')::uuid;
  is_admin boolean;
  is_ops boolean;
  is_manager boolean;
  can_claim_sla_role boolean;
  eff_warehouse_id uuid;
  eff_state text := coalesce(p_state, 'ACTIVE');
  eff_ownership text := coalesce(p_ownership, 'ALL');
  eff_limit integer := coalesce(p_limit, 50);
  result_json jsonb;
BEGIN
  IF session_user NOT IN ('app_user', 'orca_app')
    OR current_setting('app.actor_scope', true) IS DISTINCT FROM 'PLATFORM'
    OR actor IS NULL
    OR nullif(current_setting('app.seller_user', true), '') IS NOT NULL
    OR nullif(current_setting('app.system_job', true), '') IS NOT NULL
    OR current_setting('app.orca_action', true) IS DISTINCT FROM 'exception.read'
    OR NOT public.orca_has_platform_role(ARRAY['ORCA_ADMIN', 'OPS_DISPATCHER', 'WAREHOUSE_MANAGER'])
  THEN
    RAISE EXCEPTION 'Exception worklist read authority required' USING ERRCODE = '42501';
  END IF;

  is_admin := public.orca_has_platform_role(ARRAY['ORCA_ADMIN']);
  is_ops := public.orca_has_platform_role(ARRAY['OPS_DISPATCHER']);
  is_manager := public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']);
  can_claim_sla_role := is_admin OR is_ops;

  IF NOT is_admin AND NOT EXISTS (
    SELECT 1
    FROM public.platform_user_warehouses a
    WHERE a.platform_user_id = actor
      AND public.orca_exception_user_warehouse(actor, a.warehouse_id)
  ) THEN
    RAISE EXCEPTION 'Active warehouse assignment required' USING ERRCODE = '42501';
  END IF;

  IF ctx_warehouse IS NOT NULL AND p_warehouse_id IS NOT NULL AND ctx_warehouse IS DISTINCT FROM p_warehouse_id THEN
    RAISE EXCEPTION 'Conflicting warehouse scope' USING ERRCODE = '42501';
  END IF;

  eff_warehouse_id := coalesce(p_warehouse_id, ctx_warehouse);

  IF eff_warehouse_id IS NOT NULL
    AND NOT is_admin
    AND NOT public.orca_exception_user_warehouse(actor, eff_warehouse_id)
  THEN
    RAISE EXCEPTION 'Warehouse outside operator scope' USING ERRCODE = '42501';
  END IF;

  IF eff_state NOT IN ('ACTIVE', 'OPEN', 'ASSIGNED', 'RESOLVED', 'ALL') THEN
    RAISE EXCEPTION 'Invalid worklist state filter' USING ERRCODE = '22023';
  END IF;

  IF eff_ownership NOT IN ('ALL', 'MINE', 'UNASSIGNED') THEN
    RAISE EXCEPTION 'Invalid worklist ownership filter' USING ERRCODE = '22023';
  END IF;

  IF eff_limit NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'Invalid worklist limit' USING ERRCODE = '22023';
  END IF;

  IF p_source IS NOT NULL AND p_source NOT IN ('OPERATIONS', 'SLA') THEN
    RAISE EXCEPTION 'Invalid worklist source filter' USING ERRCODE = '22023';
  END IF;

  IF p_type IS NOT NULL AND p_type NOT IN ('ORDER', 'DISPATCH', 'PICK_WAVE', 'QUEUE', 'OTHER') THEN
    RAISE EXCEPTION 'Invalid worklist type filter' USING ERRCODE = '22023';
  END IF;

  IF p_reason IS NOT NULL AND p_reason NOT IN (
    'SLA.HANDOVER_OVERDUE',
    'SLA.TRACKING_STALLED',
    'DISPATCH.LABEL_RETRIES_EXHAUSTED'
  ) THEN
    RAISE EXCEPTION 'Invalid worklist reason filter' USING ERRCODE = '22023';
  END IF;

  IF (p_source = 'SLA' AND p_type IS NOT NULL)
    OR (p_source = 'OPERATIONS' AND p_reason IS NOT NULL)
    OR (p_type IS NOT NULL AND p_reason IS NOT NULL)
  THEN
    RAISE EXCEPTION 'Incompatible worklist source and sub-filter' USING ERRCODE = '22023';
  END IF;

  IF p_cursor_id IS NULL THEN
    IF p_cursor_mode IS NOT NULL
      OR p_cursor_tier IS NOT NULL
      OR p_cursor_primary_ts IS NOT NULL
      OR p_cursor_created_at IS NOT NULL
      OR p_cursor_updated_at IS NOT NULL
    THEN
      RAISE EXCEPTION 'Incomplete worklist cursor' USING ERRCODE = '22023';
    END IF;
  ELSE
    IF eff_state = 'RESOLVED' THEN
      IF p_cursor_mode IS DISTINCT FROM 'RESOLVED' OR p_cursor_updated_at IS NULL THEN
        RAISE EXCEPTION 'Invalid resolved worklist cursor' USING ERRCODE = '22023';
      END IF;
    ELSE
      IF p_cursor_mode IS DISTINCT FROM 'PRIORITY'
        OR p_cursor_tier IS NULL
        OR p_cursor_tier NOT BETWEEN 1 AND 4
        OR (p_cursor_tier < 4 AND (p_cursor_primary_ts IS NULL OR p_cursor_created_at IS NULL))
        OR (p_cursor_tier = 4 AND p_cursor_updated_at IS NULL)
      THEN
        RAISE EXCEPTION 'Invalid priority worklist cursor' USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;

  WITH prefiltered AS (
    SELECT
      e.id,
      e.tenant_id,
      e.warehouse_id,
      e.order_id,
      e.aggregate_type,
      e.aggregate_id,
      e.reason_code,
      e.status::text AS status_text,
      e.version,
      e.assigned_to_platform_user_id,
      e.resolution_ref,
      e.evidence_refs,
      e.created_at,
      e.updated_at
    FROM public.operational_exceptions e
    WHERE (
      (eff_state = 'ACTIVE' AND e.status IN ('OPEN', 'ASSIGNED'))
      OR (eff_state = 'OPEN' AND e.status = 'OPEN')
      OR (eff_state = 'ASSIGNED' AND e.status = 'ASSIGNED')
      OR (eff_state = 'RESOLVED' AND e.status = 'RESOLVED')
      OR eff_state = 'ALL'
    )
      AND (eff_warehouse_id IS NULL OR e.warehouse_id = eff_warehouse_id)
      AND (ctx_tenant IS NULL OR e.tenant_id = ctx_tenant)
      AND (p_reason IS NULL OR e.reason_code = p_reason)
      AND (
        p_source IS DISTINCT FROM 'SLA'
        OR (
          e.warehouse_id IS NOT NULL
          AND e.reason_code IN ('SLA.HANDOVER_OVERDUE', 'SLA.TRACKING_STALLED', 'DISPATCH.LABEL_RETRIES_EXHAUSTED')
        )
      )
      AND (
        p_type IS NULL
        OR (p_type = 'ORDER' AND lower(e.aggregate_type) = 'order')
        OR (p_type = 'DISPATCH' AND lower(e.aggregate_type) IN ('packing', 'shipment', 'package', 'fulfillment_order', 'dispatch'))
        OR (p_type = 'PICK_WAVE' AND lower(e.aggregate_type) = 'pick_wave_request')
        OR (p_type = 'QUEUE' AND lower(e.aggregate_type) = 'queue')
        OR (
          p_type = 'OTHER'
          AND lower(e.aggregate_type) NOT IN (
            'order', 'packing', 'shipment', 'package', 'fulfillment_order', 'dispatch', 'pick_wave_request', 'queue'
          )
        )
      )
  ),
  scoped AS (
    SELECT
      p.*,
      w.code AS warehouse_code,
      w.name AS warehouse_name,
      coalesce(
        p.warehouse_id IS NOT NULL
        AND w.id IS NOT NULL
        AND p.reason_code IN ('SLA.HANDOVER_OVERDUE', 'SLA.TRACKING_STALLED', 'DISPATCH.LABEL_RETRIES_EXHAUSTED')
        AND public.orca_warehouse_allowed(p.warehouse_id),
        false
      ) AS in_sla,
      coalesce(
        public.orca_exception_scope(
          p.tenant_id,
          p.warehouse_id,
          p.order_id,
          p.aggregate_type,
          p.aggregate_id,
          false
        ),
        false
      ) AS in_ops
    FROM prefiltered p
    LEFT JOIN public.warehouses w
      ON w.id = p.warehouse_id
  ),
  deduped AS (
    SELECT
      s.*,
      CASE WHEN s.in_sla THEN 'SLA' ELSE 'OPERATIONS' END AS canonical_source,
      CASE
        WHEN lower(s.aggregate_type) = 'order' THEN 'ORDER'
        WHEN lower(s.aggregate_type) IN ('packing', 'shipment', 'package', 'fulfillment_order', 'dispatch') THEN 'DISPATCH'
        WHEN lower(s.aggregate_type) = 'pick_wave_request' THEN 'PICK_WAVE'
        WHEN lower(s.aggregate_type) = 'queue' THEN 'QUEUE'
        ELSE 'OTHER'
      END AS ops_type,
      sh.tracking_number AS direct_tracking_number,
      sh.booking_state::text AS shipment_booking_state,
      sh.label_url AS shipment_label_url,
      fo.id AS fulfillment_order_id,
      fo.sequence_no AS parcel_no,
      fo.status::text AS fulfillment_status,
      o.external_order_code AS order_code,
      o.status::text AS order_status,
      o.hold_reason AS order_hold_reason,
      public.orca_try_parse_timestamptz(s.evidence_refs->>'deadline') AS deadline_ts
    FROM scoped s
    LEFT JOIN public.packing_records pr
      ON lower(s.aggregate_type) IN ('packing', 'package')
     AND pr.id = s.aggregate_id
    LEFT JOIN public.shipments sh
      ON lower(s.aggregate_type) = 'shipment'
     AND sh.id = s.aggregate_id
     AND (NOT s.in_sla OR (sh.tenant_id = s.tenant_id AND (sh.warehouse_id IS NULL OR sh.warehouse_id = s.warehouse_id)))
    LEFT JOIN public.fulfillment_orders fo
      ON fo.id = coalesce(
        pr.fulfillment_order_id,
        sh.fulfillment_order_id,
        CASE WHEN lower(s.aggregate_type) IN ('fulfillment_order', 'dispatch') THEN s.aggregate_id ELSE NULL END
      )
     AND (NOT s.in_sla OR (fo.tenant_id = s.tenant_id AND fo.warehouse_id = s.warehouse_id))
    LEFT JOIN public.orders o
      ON o.id = CASE
        WHEN s.in_sla THEN fo.parent_order_id
        ELSE coalesce(
          s.order_id,
          fo.parent_order_id,
          CASE WHEN lower(s.aggregate_type) = 'order' THEN s.aggregate_id ELSE NULL END
        )
      END
     AND (NOT s.in_sla OR o.tenant_id = fo.tenant_id)
    WHERE (s.in_sla OR s.in_ops)
      AND (p_source IS NULL OR (CASE WHEN s.in_sla THEN 'SLA' ELSE 'OPERATIONS' END) = p_source)
      AND (p_type IS NULL OR NOT s.in_sla)
      AND (p_reason IS NULL OR s.in_sla)
  ),
  ranked AS (
    SELECT
      d.*,
      CASE
        WHEN d.status_text = 'RESOLVED' THEN 4
        WHEN d.in_sla AND d.reason_code = 'SLA.HANDOVER_OVERDUE' THEN 1
        WHEN d.in_sla AND d.reason_code = 'DISPATCH.LABEL_RETRIES_EXHAUSTED' THEN 2
        WHEN NOT d.in_sla
          AND lower(d.aggregate_type) = 'order'
          AND (
            d.order_status IN ('FAILED', 'MANUAL_REVIEW')
            OR (
              d.order_status IN ('RECEIVED', 'VALIDATED', 'BACKORDER')
              AND d.evidence_refs->>'queueState' IN ('FAILED', 'DLQ')
            )
          ) THEN 2
        WHEN NOT d.in_sla
          AND lower(d.aggregate_type) IN ('packing', 'package', 'shipment', 'fulfillment_order', 'dispatch')
          AND (
            d.fulfillment_status IN ('PACKED_AWAITING_LABEL', 'LABEL_VERIFYING', 'DISPATCH_FAILED')
            OR (
              d.shipment_booking_state IN ('FAILED', 'UNKNOWN')
              AND d.shipment_label_url IS NULL
            )
            OR (
              lower(d.aggregate_type) <> 'shipment'
              AND EXISTS (
                SELECT 1
                FROM public.shipments sl
                WHERE (
                  (lower(d.aggregate_type) IN ('packing', 'package') AND sl.packing_record_id = d.aggregate_id)
                  OR (lower(d.aggregate_type) IN ('fulfillment_order', 'dispatch') AND sl.fulfillment_order_id = d.aggregate_id)
                )
                  AND sl.tenant_id = d.tenant_id
                  AND sl.label_url IS NULL
                  AND sl.booking_state::text IN ('FAILED', 'UNKNOWN')
              )
            )
          ) THEN 2
        ELSE 3
      END AS priority_tier,
      CASE
        WHEN d.status_text <> 'RESOLVED'
          AND d.in_sla
          AND d.reason_code = 'SLA.HANDOVER_OVERDUE'
        THEN coalesce(d.deadline_ts, d.created_at)
        ELSE d.created_at
      END AS primary_ts
    FROM deduped d
  ),
  counts_agg AS (
    SELECT
      count(*)::integer AS all_count,
      count(*) FILTER (WHERE r.assigned_to_platform_user_id IS NOT DISTINCT FROM actor)::integer AS mine_count,
      count(*) FILTER (WHERE r.assigned_to_platform_user_id IS NULL)::integer AS unassigned_count
    FROM ranked r
  ),
  owned AS (
    SELECT r.*
    FROM ranked r
    WHERE eff_ownership = 'ALL'
      OR (eff_ownership = 'MINE' AND r.assigned_to_platform_user_id IS NOT DISTINCT FROM actor)
      OR (eff_ownership = 'UNASSIGNED' AND r.assigned_to_platform_user_id IS NULL)
  ),
  paged_raw AS (
    SELECT
      o.*,
      row_number() OVER (
        ORDER BY
          CASE WHEN eff_state = 'RESOLVED' THEN 0 ELSE o.priority_tier END ASC,
          CASE WHEN eff_state <> 'RESOLVED' AND o.priority_tier < 4 THEN o.primary_ts END ASC NULLS LAST,
          CASE WHEN eff_state <> 'RESOLVED' AND o.priority_tier < 4 THEN o.created_at END ASC NULLS LAST,
          CASE WHEN eff_state <> 'RESOLVED' AND o.priority_tier < 4 THEN o.id END ASC NULLS LAST,
          CASE WHEN eff_state = 'RESOLVED' OR o.priority_tier = 4 THEN o.updated_at END DESC NULLS LAST,
          CASE WHEN eff_state = 'RESOLVED' OR o.priority_tier = 4 THEN o.id END DESC NULLS LAST
      ) AS rn
    FROM owned o
    WHERE (
      p_cursor_id IS NULL
      OR (
        eff_state = 'RESOLVED'
        AND (o.updated_at, o.id) < (p_cursor_updated_at, p_cursor_id)
      )
      OR (
        eff_state <> 'RESOLVED'
        AND (
          o.priority_tier > p_cursor_tier
          OR (
            o.priority_tier = p_cursor_tier
            AND o.priority_tier < 4
            AND (o.primary_ts, o.created_at, o.id) > (p_cursor_primary_ts, p_cursor_created_at, p_cursor_id)
          )
          OR (
            o.priority_tier = p_cursor_tier
            AND o.priority_tier = 4
            AND (o.updated_at, o.id) < (p_cursor_updated_at, p_cursor_id)
          )
        )
      )
    )
    ORDER BY
      CASE WHEN eff_state = 'RESOLVED' THEN 0 ELSE o.priority_tier END ASC,
      CASE WHEN eff_state <> 'RESOLVED' AND o.priority_tier < 4 THEN o.primary_ts END ASC NULLS LAST,
      CASE WHEN eff_state <> 'RESOLVED' AND o.priority_tier < 4 THEN o.created_at END ASC NULLS LAST,
      CASE WHEN eff_state <> 'RESOLVED' AND o.priority_tier < 4 THEN o.id END ASC NULLS LAST,
      CASE WHEN eff_state = 'RESOLVED' OR o.priority_tier = 4 THEN o.updated_at END DESC NULLS LAST,
      CASE WHEN eff_state = 'RESOLVED' OR o.priority_tier = 4 THEN o.id END DESC NULLS LAST
    LIMIT eff_limit + 1
  ),
  page_meta AS (
    SELECT (count(*) > eff_limit) AS has_next FROM paged_raw
  ),
  page_rows AS (
    SELECT * FROM paged_raw WHERE rn <= eff_limit
  ),
  focused_raw AS (
    SELECT o.*
    FROM owned o
    WHERE p_highlight IS NOT NULL
      AND (
        o.id = p_highlight
        OR o.aggregate_id = p_highlight
        OR o.fulfillment_order_id = p_highlight
      )
    ORDER BY
      CASE WHEN o.id = p_highlight THEN 0 ELSE 1 END ASC,
      CASE WHEN eff_state = 'RESOLVED' THEN 0 ELSE o.priority_tier END ASC,
      CASE WHEN eff_state <> 'RESOLVED' AND o.priority_tier < 4 THEN o.primary_ts END ASC NULLS LAST,
      CASE WHEN eff_state <> 'RESOLVED' AND o.priority_tier < 4 THEN o.created_at END ASC NULLS LAST,
      CASE WHEN eff_state <> 'RESOLVED' AND o.priority_tier < 4 THEN o.id END ASC NULLS LAST,
      CASE WHEN eff_state = 'RESOLVED' OR o.priority_tier = 4 THEN o.updated_at END DESC NULLS LAST,
      CASE WHEN eff_state = 'RESOLVED' OR o.priority_tier = 4 THEN o.id END DESC NULLS LAST
    LIMIT 1
  ),
  selected_targets AS (
    SELECT * FROM (
      SELECT id, tenant_id, warehouse_id, aggregate_type, aggregate_id, reason_code, status_text,
        version, assigned_to_platform_user_id, resolution_ref, evidence_refs, created_at, updated_at,
        warehouse_code, warehouse_name, in_sla, in_ops, canonical_source, ops_type,
        direct_tracking_number, shipment_booking_state, fulfillment_order_id, parcel_no,
        fulfillment_status, order_code, order_status, order_hold_reason, deadline_ts,
        priority_tier, primary_ts
      FROM page_rows
      UNION
      SELECT id, tenant_id, warehouse_id, aggregate_type, aggregate_id, reason_code, status_text,
        version, assigned_to_platform_user_id, resolution_ref, evidence_refs, created_at, updated_at,
        warehouse_code, warehouse_name, in_sla, in_ops, canonical_source, ops_type,
        direct_tracking_number, shipment_booking_state, fulfillment_order_id, parcel_no,
        fulfillment_status, order_code, order_status, order_hold_reason, deadline_ts,
        priority_tier, primary_ts
      FROM focused_raw
    ) u
  ),
  computed_targets AS (
    SELECT
      st.id,
      st.canonical_source,
      st.in_sla,
      st.in_ops,
      st.ops_type,
      CASE
        WHEN st.reason_code ~ '^[A-Z0-9_.-]{1,80}$' THEN st.reason_code
        ELSE 'OPERATIONS.UNCLASSIFIED'
      END AS safe_reason_code,
      st.status_text,
      st.priority_tier,
      st.version,
      st.aggregate_type,
      st.aggregate_id,
      st.order_code,
      st.parcel_no,
      st.fulfillment_order_id,
      st.fulfillment_status,
      coalesce(
        st.direct_tracking_number,
        CASE
          WHEN st.in_sla AND st.aggregate_type = 'fulfillment_order' THEN (
            SELECT s2.tracking_number
            FROM public.shipments s2
            WHERE s2.fulfillment_order_id = st.aggregate_id
              AND s2.tenant_id = st.tenant_id
              AND s2.warehouse_id = st.warehouse_id
              AND s2.active
              AND s2.tracking_number IS NOT NULL
            ORDER BY s2.created_at DESC
            LIMIT 1
          )
          ELSE NULL
        END
      ) AS resolved_tracking_number,
      st.warehouse_id,
      st.warehouse_code,
      st.warehouse_name,
      CASE
        WHEN st.in_ops THEN (
          SELECT left(t.name, 200)
          FROM public.tenants t
          WHERE t.id = st.tenant_id
        )
        ELSE NULL
      END AS seller_name,
      CASE
        WHEN st.in_ops
          OR (
            st.in_sla
            AND st.reason_code = 'SLA.HANDOVER_OVERDUE'
            AND st.fulfillment_order_id IS NOT NULL
            AND st.warehouse_id IS NOT NULL
          )
        THEN st.tenant_id
        ELSE NULL
      END AS seller_id,
      CASE
        WHEN st.in_sla THEN coalesce(st.fulfillment_status, st.shipment_booking_state)
        ELSE coalesce(
          st.shipment_booking_state,
          st.fulfillment_status,
          pwr.status,
          st.order_status,
          CASE
            WHEN st.evidence_refs->>'queueState' IN ('FAILED', 'DLQ', 'COMPLETED')
            THEN st.evidence_refs->>'queueState'
            ELSE NULL
          END
        )
      END AS source_status,
      CASE
        WHEN st.assigned_to_platform_user_id IS NOT DISTINCT FROM actor THEN 'MINE'
        WHEN st.assigned_to_platform_user_id IS NULL THEN 'UNASSIGNED'
        ELSE 'OTHER'
      END AS ownership_relation,
      (st.assigned_to_platform_user_id IS NOT NULL) AS is_assigned,
      (st.assigned_to_platform_user_id IS NOT DISTINCT FROM actor) AS is_assigned_to_me,
      coalesce(
        st.in_ops
        AND NOT st.in_sla
        AND lower(st.aggregate_type) = 'order'
        AND (
          st.reason_code IN ('VALIDATION_FAILED', 'ORDERS.INVALID_ADDRESS')
          OR st.order_hold_reason IS NOT DISTINCT FROM 'VALIDATION_FAILED'
        ),
        false
      ) AS has_address_error_evidence,
      coalesce(
        st.in_ops
        AND NOT st.in_sla
        AND st.status_text <> 'RESOLVED'
        AND is_ops
        AND lower(st.aggregate_type) = 'order'
        AND (
          st.reason_code IN ('VALIDATION_FAILED', 'ORDERS.INVALID_ADDRESS')
          OR st.order_hold_reason IS NOT DISTINCT FROM 'VALIDATION_FAILED'
        )
        AND public.orca_order_exception_can_correct(st.id),
        false
      ) AS can_correct_address,
      coalesce(
        st.in_sla
        AND st.status_text <> 'RESOLVED'
        AND st.reason_code = 'DISPATCH.LABEL_RETRIES_EXHAUSTED'
        AND (st.evidence_refs->>'retryScheduledAt') IS NOT NULL,
        false
      ) AS is_label_retry_scheduled,
      coalesce(
        st.in_sla
        AND st.status_text <> 'RESOLVED'
        AND st.reason_code = 'DISPATCH.LABEL_RETRIES_EXHAUSTED'
        AND can_claim_sla_role
        AND (st.assigned_to_platform_user_id IS NOT DISTINCT FROM actor)
        AND (st.evidence_refs->>'retryScheduledAt') IS NULL
        AND EXISTS (
          SELECT 1
          FROM public.shipments sl
          WHERE sl.id = st.aggregate_id
            AND sl.tenant_id = st.tenant_id
            AND sl.warehouse_id = st.warehouse_id
            AND sl.active
            AND sl.booking_state = 'CONFIRMED'
            AND sl.label_url IS NULL
            AND sl.label_retry_count >= 5
        ),
        false
      ) AS can_retry_label,
      coalesce(
        st.in_sla
        AND st.status_text <> 'RESOLVED'
        AND can_claim_sla_role
        AND st.assigned_to_platform_user_id IS NULL,
        false
      ) AS can_claim_sla,
      coalesce(
        st.in_ops
        AND is_ops
        AND public.orca_exception_assignee_allowed(st.id, actor),
        false
      ) AS can_manage_operations,
      CASE
        WHEN st.in_sla
          AND st.status_text <> 'RESOLVED'
          AND st.reason_code = 'SLA.HANDOVER_OVERDUE'
          AND st.fulfillment_order_id IS NOT NULL
          AND st.warehouse_id IS NOT NULL
        THEN CASE
          WHEN st.fulfillment_status IN ('CREATED', 'STOCK_RESERVED', 'RATED', 'ALLOCATION_FAILED', 'PICK_ASSIGNED', 'PICKING') THEN 'PICKING'
          WHEN st.fulfillment_status IN ('PICKED', 'PACKED_AWAITING_LABEL', 'LABEL_VERIFYING') THEN 'PACKING'
          WHEN st.fulfillment_status IN ('PACKED', 'LABEL_CREATED', 'DISPATCHED') THEN 'HANDOVER'
          ELSE NULL
        END
        ELSE NULL
      END AS workflow_step,
      CASE
        WHEN st.in_sla THEN to_char(public.orca_try_parse_timestamptz(st.evidence_refs->>'readyAt') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        ELSE NULL
      END AS ready_at,
      CASE
        WHEN st.in_sla THEN to_char(st.deadline_ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        ELSE NULL
      END AS deadline,
      CASE
        WHEN st.in_sla THEN to_char(public.orca_try_parse_timestamptz(st.evidence_refs->>'lastProgressAt') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        ELSE NULL
      END AS last_progress_at,
      CASE
        WHEN st.in_sla AND (st.evidence_refs->>'stallHours') ~ '^[0-9]{1,6}$'
        THEN (st.evidence_refs->>'stallHours')::integer
        ELSE NULL
      END AS stall_hours,
      CASE
        WHEN st.resolution_ref IN ('AUTO:HANDED_OVER', 'AUTO:CARRIER_PROGRESS') THEN st.resolution_ref
        ELSE NULL
      END AS resolution,
      to_char(st.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_iso,
      to_char(st.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_iso,
      to_char(st.primary_ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_primary_ts_us,
      to_char(st.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_created_at_us,
      to_char(st.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_updated_at_us
    FROM selected_targets st
    LEFT JOIN public.pick_wave_requests pwr
      ON lower(st.aggregate_type) = 'pick_wave_request'
     AND pwr.id = st.aggregate_id
  ),
  enriched AS (
    SELECT
      ct.id,
      ct.canonical_source,
      ct.in_ops AS has_operations_detail,
      ct.ops_type,
      ct.safe_reason_code,
      ct.status_text,
      ct.priority_tier,
      ct.version,
      left(
        CASE
          WHEN ct.order_code IS NOT NULL THEN ct.order_code || CASE WHEN ct.parcel_no IS NOT NULL THEN ' / ' || ct.parcel_no::text ELSE '' END
          WHEN ct.in_sla AND ct.resolved_tracking_number IS NOT NULL THEN ct.resolved_tracking_number
          ELSE upper(ct.aggregate_type) || '-' || left(ct.id::text, 8)
        END,
        160
      ) AS reference,
      ct.aggregate_type,
      ct.aggregate_id,
      ct.order_code,
      ct.parcel_no,
      ct.fulfillment_order_id,
      ct.fulfillment_status,
      ct.resolved_tracking_number AS tracking_number,
      ct.warehouse_id,
      ct.warehouse_code,
      ct.warehouse_name,
      ct.seller_id,
      ct.seller_name,
      ct.source_status,
      ct.ownership_relation,
      ct.is_assigned,
      ct.is_assigned_to_me,
      ct.has_address_error_evidence,
      ct.is_label_retry_scheduled,
      ct.ready_at,
      ct.deadline,
      ct.last_progress_at,
      ct.stall_hours,
      ct.resolution,
      ct.created_at_iso,
      ct.updated_at_iso,
      ct.cursor_primary_ts_us,
      ct.cursor_created_at_us,
      ct.cursor_updated_at_us,
      ct.workflow_step,
      ct.can_correct_address,
      ct.can_claim_sla,
      ct.can_retry_label,
      ct.can_manage_operations,
      CASE
        WHEN ct.status_text = 'RESOLVED' THEN 'VIEW_DETAIL'
        WHEN ct.in_sla AND ct.safe_reason_code = 'SLA.HANDOVER_OVERDUE' THEN
          CASE WHEN is_manager AND ct.workflow_step IS NOT NULL THEN 'OPEN_WORKFLOW_STEP' ELSE 'VIEW_DETAIL' END
        WHEN ct.in_sla AND ct.safe_reason_code = 'DISPATCH.LABEL_RETRIES_EXHAUSTED' THEN
          CASE
            WHEN ct.can_retry_label THEN 'RETRY_LABEL'
            WHEN ct.can_claim_sla THEN 'CLAIM_SLA'
            ELSE 'VIEW_DETAIL'
          END
        WHEN ct.in_sla AND ct.safe_reason_code = 'SLA.TRACKING_STALLED' THEN
          CASE WHEN ct.can_claim_sla THEN 'CLAIM_SLA' ELSE 'VIEW_DETAIL' END
        WHEN ct.can_correct_address THEN 'CORRECT_ADDRESS'
        ELSE 'VIEW_DETAIL'
      END AS primary_kind
    FROM computed_targets ct
  ),
  item_payloads AS (
    SELECT
      e.id,
      jsonb_build_object(
        'id', e.id,
        'source', e.canonical_source,
        'hasOperationsDetail', e.has_operations_detail,
        'type', e.ops_type,
        'reasonCode', e.safe_reason_code,
        'status', e.status_text,
        'priorityTier', e.priority_tier,
        'version', e.version,
        'reference', e.reference,
        'aggregateType', e.aggregate_type,
        'aggregateId', e.aggregate_id,
        'orderCode', e.order_code,
        'parcelNo', e.parcel_no,
        'fulfillmentOrderId', e.fulfillment_order_id,
        'fulfillmentStatus', e.fulfillment_status,
        'trackingNumber', e.tracking_number,
        'warehouseId', e.warehouse_id,
        'warehouseCode', e.warehouse_code,
        'warehouseName', e.warehouse_name,
        'sellerId', e.seller_id,
        'sellerName', e.seller_name,
        'sourceStatus', e.source_status,
        'ownership', e.ownership_relation,
        'isAssigned', e.is_assigned,
        'isAssignedToMe', e.is_assigned_to_me,
        'hasAddressErrorEvidence', e.has_address_error_evidence,
        'isLabelRetryScheduled', e.is_label_retry_scheduled,
        'readyAt', e.ready_at,
        'deadline', e.deadline,
        'lastProgressAt', e.last_progress_at,
        'stallHours', e.stall_hours,
        'resolution', e.resolution,
        'createdAt', e.created_at_iso,
        'updatedAt', e.updated_at_iso,
        'actions', jsonb_build_object(
          'primaryKind', e.primary_kind,
          'workflowStep', e.workflow_step,
          'canCorrectAddress', e.can_correct_address,
          'canClaimSla', e.can_claim_sla,
          'canRetryLabel', e.can_retry_label,
          'canManageOperations', e.can_manage_operations
        ),
        '_cursorPrimaryTsUs', e.cursor_primary_ts_us,
        '_cursorCreatedAtUs', e.cursor_created_at_us,
        '_cursorUpdatedAtUs', e.cursor_updated_at_us
      ) AS payload
    FROM enriched e
  ),
  allowed_warehouses AS (
    SELECT w.id, w.code, w.name
    FROM public.warehouses w
    WHERE w.deleted_at IS NULL
      AND (is_admin OR public.orca_exception_user_warehouse(actor, w.id))
    ORDER BY w.name, w.id
    LIMIT 1000
  )
  SELECT jsonb_build_object(
    'items', coalesce(
      (
        SELECT jsonb_agg(ip.payload ORDER BY pr.rn)
        FROM page_rows pr
        JOIN item_payloads ip ON ip.id = pr.id
      ),
      '[]'::jsonb
    ),
    'hasNext', coalesce((SELECT pm.has_next FROM page_meta pm), false),
    'counts', (
      SELECT jsonb_build_object(
        'all', ca.all_count,
        'mine', ca.mine_count,
        'unassigned', ca.unassigned_count
      )
      FROM counts_agg ca
    ),
    'warehouses', coalesce(
      (
        SELECT jsonb_agg(
          jsonb_build_object('id', aw.id, 'code', aw.code, 'name', aw.name)
          ORDER BY aw.name, aw.id
        )
        FROM allowed_warehouses aw
      ),
      '[]'::jsonb
    ),
    'collection', public.orca_operations_collection_status(),
    'focusedItem', (
      SELECT ip.payload
      FROM focused_raw fr
      JOIN item_payloads ip ON ip.id = fr.id
      LIMIT 1
    )
  ) INTO result_json;

  RETURN result_json;
END $$;

REVOKE ALL ON FUNCTION public.orca_exception_worklist(
  text, text, uuid, text, text, text, uuid, integer,
  text, integer, timestamptz, timestamptz, timestamptz, uuid
) FROM PUBLIC;

DO $$ DECLARE principal text; BEGIN
  FOREACH principal IN ARRAY ARRAY['app_user', 'orca_app'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = principal) THEN
      EXECUTE format(
        'GRANT EXECUTE ON FUNCTION public.orca_exception_worklist(text, text, uuid, text, text, text, uuid, integer, text, integer, timestamptz, timestamptz, timestamptz, uuid) TO %I',
        principal
      );
    END IF;
  END LOOP;
END $$;

COMMIT;

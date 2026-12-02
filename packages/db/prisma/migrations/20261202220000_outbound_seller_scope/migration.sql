BEGIN;

ALTER TABLE public.pick_wave_requests
  ADD COLUMN seller_id uuid REFERENCES public.tenants(id);

CREATE FUNCTION public.orca_outbound_sellers(p_warehouse_id uuid)
RETURNS TABLE(id uuid, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT t.id, t.name
  FROM public.tenants AS t
  WHERE session_user IN ('app_user', 'orca_app')
    AND current_setting('app.actor_scope', true) = 'PLATFORM'
    AND current_setting('app.orca_action', true) = 'execution.read'
    AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF'])
    AND p_warehouse_id = nullif(current_setting('app.warehouse', true), '')::uuid
    AND public.orca_warehouse_allowed(p_warehouse_id)
    AND (
      EXISTS (
        SELECT 1 FROM public.fulfillment_orders AS f
        WHERE f.tenant_id = t.id AND f.warehouse_id = p_warehouse_id
      )
      OR EXISTS (
        SELECT 1 FROM public.putaway_tasks AS pt
        WHERE pt.tenant_id = t.id
          AND pt.warehouse_id = p_warehouse_id
          AND pt.task_kind = 'PUTBACK'
          AND pt.status IN ('OPEN', 'ASSIGNED')
      )
      OR EXISTS (
        SELECT 1 FROM public.inventory_stocks AS s
        WHERE s.tenant_id = t.id
          AND s.warehouse_id = p_warehouse_id
          AND s.position_kind = 'LOT_BIN'
      )
    )
  ORDER BY t.name, t.id
  LIMIT 500
$$;

REVOKE ALL ON FUNCTION public.orca_outbound_sellers(uuid) FROM PUBLIC;
DO $$ DECLARE principal text; BEGIN
  FOREACH principal IN ARRAY ARRAY['app_user', 'orca_app'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = principal) THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_outbound_sellers(uuid) TO %I', principal);
    END IF;
  END LOOP;
END $$;

CREATE FUNCTION public.orca_pick_wave_request_create(
  request_id uuid,
  warehouse uuid,
  actor uuid,
  assignee uuid,
  cutoff timestamptz,
  hash text,
  seller uuid
)
RETURNS TABLE("requestId" uuid, status text, "waveId" uuid, "errorCode" text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE previous public.pick_wave_requests;
BEGIN
  IF NOT public.orca_pick_actor(warehouse)
    OR current_setting('app.orca_action', true) <> 'execution.create'
    OR NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER'])
    OR actor::text <> current_setting('app.platform_user', true)
    OR NOT public.orca_putaway_staff(assignee, warehouse)
  THEN
    RAISE EXCEPTION 'Live Manager and Staff assignment required' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('pick-wave-request:' || request_id::text, 0));
  SELECT * INTO previous FROM public.pick_wave_requests r WHERE r.id = request_id;
  IF previous.id IS NOT NULL
    AND (previous.warehouse_id, previous.actor_id, previous.request_hash, previous.seller_id)
      IS DISTINCT FROM (warehouse, actor, hash, seller)
  THEN
    RAISE EXCEPTION 'Wave request content conflict' USING ERRCODE = '23505';
  END IF;
  IF previous.id IS NULL THEN
    IF cutoff > clock_timestamp()
      OR cutoff < clock_timestamp() - interval '7 days'
      OR hash !~ '^[a-f0-9]{64}$'
    THEN
      RAISE EXCEPTION 'Invalid wave cut-off' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.pick_wave_requests(
      id, warehouse_id, actor_id, assignee_id, cutoff_at, request_hash, seller_id
    )
    VALUES (request_id, warehouse, actor, assignee, cutoff, hash, seller);
  END IF;
  RETURN QUERY
    SELECT r.id, CASE r.status WHEN 'PENDING' THEN 'PROCESSING' ELSE r.status END, r.wave_id, r.error_code
    FROM public.pick_wave_requests r
    WHERE r.id = request_id;
END $$;

REVOKE ALL ON FUNCTION public.orca_pick_wave_request_create(uuid, uuid, uuid, uuid, timestamptz, text, uuid) FROM PUBLIC;
DO $$ DECLARE principal text; BEGIN
  FOREACH principal IN ARRAY ARRAY['app_user', 'orca_app'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = principal) THEN
      EXECUTE format(
        'GRANT EXECUTE ON FUNCTION public.orca_pick_wave_request_create(uuid, uuid, uuid, uuid, timestamptz, text, uuid) TO %I',
        principal
      );
    END IF;
  END LOOP;
END $$;

DROP FUNCTION public.orca_pick_wave_job(uuid);
CREATE FUNCTION public.orca_pick_wave_job(request_id uuid)
RETURNS TABLE(id uuid, "warehouseId" uuid, "actorId" uuid, "assigneeId" uuid, "cutoffAt" timestamptz, "sellerId" uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE r public.pick_wave_requests;
BEGIN
  IF session_user <> 'orca_worker_app'
    OR current_setting('app.actor_scope', true) IS DISTINCT FROM 'SYSTEM'
    OR current_setting('app.system_job', true) IS DISTINCT FROM 'pick_wave'
    OR request_id::text IS DISTINCT FROM current_setting('app.job_id', true)
  THEN
    RAISE EXCEPTION 'Invalid wave job' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO r FROM public.pick_wave_requests x WHERE x.id = request_id FOR UPDATE;
  IF r.id IS NULL OR r.status <> 'PENDING' THEN RETURN; END IF;
  IF NOT public.orca_pick_wave_worker_scope(r.warehouse_id) THEN
    UPDATE public.pick_wave_requests x
    SET status = 'FAILED', error_code = 'PICK.ASSIGNMENT_REVOKED'
    WHERE x.id = r.id;
    RETURN;
  END IF;
  RETURN QUERY SELECT r.id, r.warehouse_id, r.actor_id, r.assignee_id, r.cutoff_at, r.seller_id;
END $$;

REVOKE ALL ON FUNCTION public.orca_pick_wave_job(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.orca_pick_wave_job(uuid) TO orca_worker_app;

-- P2-2: Seller-scoped fulfillment SLA risk read and SLA exceptions.
CREATE OR REPLACE FUNCTION public.orca_sla_risk_read_latest(
  p_warehouse_id uuid,
  p_limit integer,
  p_ttl_seconds integer,
  p_mode text,
  p_approved_releases jsonb,
  p_seller_id uuid
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now timestamptz := now();
  v_tz text;
  v_current_cal text;
  v_complete_run public.fulfillment_sla_risk_runs%ROWTYPE;
  v_latest_run public.fulfillment_sla_risk_runs%ROWTYPE;
  v_valid_until timestamptz;
  v_valid_total integer := 0;
  v_scored_total integer := 0;
  v_invalidated integer := 0;
  v_expected_count integer := 0;
  v_scored_count integer := 0;
  v_missing_cal integer := 0;
  v_unsupported integer := 0;
  v_blocked integer := 0;
  v_insufficient integer := 0;
  v_summary jsonb;
  v_risks jsonb := '[]'::jsonb;
  v_coverage jsonb;
BEGIN
  IF current_setting('app.actor_scope', true) IS DISTINCT FROM 'PLATFORM'
    OR current_setting('app.orca_action', true) IS DISTINCT FROM 'execution.read'
    OR nullif(current_setting('app.seller_user', true), '') IS NOT NULL
    OR nullif(current_setting('app.current_tenant', true), '') IS NOT NULL
    OR nullif(current_setting('app.system_job', true), '') IS NOT NULL
    OR p_warehouse_id IS NULL
    OR p_warehouse_id IS DISTINCT FROM nullif(current_setting('app.warehouse', true), '')::uuid
    OR NOT public.orca_manager_assignment(p_warehouse_id) THEN
    RAISE EXCEPTION 'Assigned Warehouse Manager authority is required' USING ERRCODE = '42501';
  END IF;

  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 50
    OR p_ttl_seconds IS NULL OR p_ttl_seconds < 60 OR p_ttl_seconds > 86400
    OR p_mode NOT IN ('off', 'shadow', 'serve')
    OR p_approved_releases IS NULL
    OR jsonb_typeof(p_approved_releases) <> 'array' THEN
    RAISE EXCEPTION 'Invalid fulfillment SLA risk query' USING ERRCODE = '23514';
  END IF;

  SELECT w.time_zone INTO v_tz
  FROM public.warehouses w
  WHERE w.id = p_warehouse_id AND w.status = 'ACTIVE';
  IF v_tz IS NULL THEN
    RAISE EXCEPTION 'Warehouse unavailable' USING ERRCODE = '42501';
  END IF;

  IF p_mode <> 'serve' THEN
    RETURN jsonb_build_object(
      'state', 'DISABLED',
      'warehouseId', p_warehouse_id,
      'warehouseTimeZone', v_tz,
      'asOf', NULL,
      'validUntil', NULL,
      'source', NULL,
      'modelVersion', NULL,
      'coverage', NULL,
      'summary', NULL,
      'hasMore', false,
      'risks', '[]'::jsonb
    );
  END IF;

  IF jsonb_array_length(p_approved_releases) = 0 THEN
    RETURN jsonb_build_object(
      'state', 'MODEL_UNAVAILABLE',
      'warehouseId', p_warehouse_id,
      'warehouseTimeZone', v_tz,
      'asOf', NULL,
      'validUntil', NULL,
      'source', NULL,
      'modelVersion', NULL,
      'coverage', NULL,
      'summary', NULL,
      'hasMore', false,
      'risks', '[]'::jsonb
    );
  END IF;

  v_current_cal := public.orca_sla_risk_calendar_fingerprint(p_warehouse_id, v_now);

  SELECT * INTO v_complete_run
  FROM public.fulfillment_sla_risk_runs r
  WHERE r.warehouse_id = p_warehouse_id
    AND r.state = 'COMPLETE'
    AND r.approved_for_serve = true
    AND r.release_decision_digest IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM jsonb_array_elements(p_approved_releases) elem
      WHERE jsonb_typeof(elem) = 'object'
        AND elem->>'source' = r.source
        AND lower(elem->>'artifactDigest') = lower(r.artifact_digest)
        AND lower(elem->>'releaseDecisionDigest') = lower(r.release_decision_digest)
    )
  ORDER BY r.as_of DESC, r.bucket_utc DESC, r.created_at DESC
  LIMIT 1;

  SELECT * INTO v_latest_run
  FROM public.fulfillment_sla_risk_runs r
  WHERE r.warehouse_id = p_warehouse_id
    AND (
      r.state = 'FAILED'
      OR (
        r.state = 'COMPLETE'
        AND r.approved_for_serve = true
        AND r.release_decision_digest IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM jsonb_array_elements(p_approved_releases) elem
          WHERE jsonb_typeof(elem) = 'object'
            AND elem->>'source' = r.source
            AND lower(elem->>'artifactDigest') = lower(r.artifact_digest)
            AND lower(elem->>'releaseDecisionDigest') = lower(r.release_decision_digest)
        )
      )
    )
  ORDER BY r.as_of DESC, r.bucket_utc DESC, r.created_at DESC
  LIMIT 1;

  IF v_latest_run.id IS NOT NULL AND v_latest_run.state = 'FAILED' THEN
    IF v_complete_run.id IS NULL OR v_latest_run.as_of >= v_complete_run.as_of THEN
      RETURN jsonb_build_object(
        'state', 'MODEL_UNAVAILABLE',
        'warehouseId', p_warehouse_id,
        'warehouseTimeZone', v_tz,
        'asOf', to_char(v_latest_run.as_of AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'validUntil', NULL,
        'source', NULL,
        'modelVersion', NULL,
        'coverage', NULL,
        'summary', NULL,
        'hasMore', false,
        'risks', '[]'::jsonb
      );
    END IF;
  END IF;

  IF v_complete_run.id IS NULL THEN
    RETURN jsonb_build_object(
      'state', 'WARMING_UP',
      'warehouseId', p_warehouse_id,
      'warehouseTimeZone', v_tz,
      'asOf', NULL,
      'validUntil', NULL,
      'source', NULL,
      'modelVersion', NULL,
      'coverage', NULL,
      'summary', NULL,
      'hasMore', false,
      'risks', '[]'::jsonb
    );
  END IF;

  v_valid_until := v_complete_run.as_of + make_interval(secs => p_ttl_seconds);

  IF p_seller_id IS NULL THEN
    v_expected_count := v_complete_run.expected_count;
    v_scored_count := v_complete_run.scored_count;
    v_missing_cal := v_complete_run.skipped_missing_calendar_count;
    v_unsupported := v_complete_run.skipped_unsupported_count;
    v_blocked := v_complete_run.skipped_blocked_count;
    v_insufficient := v_complete_run.skipped_insufficient_data_count;
  ELSE
    SELECT
      coalesce(count(*) FILTER (WHERE obs.exclusion_code IS NULL OR obs.exclusion_code IN ('INSUFFICIENT_DATA', 'OUT_OF_SCOPE')), 0)::integer,
      coalesce(count(*) FILTER (WHERE obs.exclusion_code IS NULL AND obs.tier IS NOT NULL), 0)::integer,
      coalesce(count(*) FILTER (WHERE obs.exclusion_code = 'MISSING_CALENDAR'), 0)::integer,
      coalesce(count(*) FILTER (WHERE obs.exclusion_code = 'UNSUPPORTED_STATUS'), 0)::integer,
      coalesce(count(*) FILTER (WHERE obs.exclusion_code = 'PARENT_BLOCKED'), 0)::integer,
      coalesce(count(*) FILTER (WHERE obs.exclusion_code IN ('INSUFFICIENT_DATA', 'OUT_OF_SCOPE')), 0)::integer
    INTO v_expected_count, v_scored_count, v_missing_cal, v_unsupported, v_blocked, v_insufficient
    FROM public.fulfillment_sla_risk_observations obs
    WHERE obs.run_id = v_complete_run.id
      AND obs.warehouse_id = p_warehouse_id
      AND obs.tenant_id = p_seller_id;
  END IF;

  v_coverage := jsonb_build_object(
    'eligible', v_expected_count,
    'scored', v_scored_count,
    'missingCalendar', v_missing_cal,
    'unsupported', v_unsupported,
    'blocked', v_blocked,
    'insufficientData', v_insufficient,
    'activeOver30Days', CASE WHEN p_seller_id IS NULL THEN v_complete_run.active_over_30d_count ELSE 0 END,
    'invalidatedSinceAsOf', 0
  );

  IF v_valid_until <= v_now THEN
    RETURN jsonb_build_object(
      'state', 'STALE',
      'warehouseId', p_warehouse_id,
      'warehouseTimeZone', v_tz,
      'asOf', to_char(v_complete_run.as_of AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'validUntil', to_char(v_valid_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'source', v_complete_run.source,
      'modelVersion', v_complete_run.model_version,
      'coverage', v_coverage,
      'summary', NULL,
      'hasMore', false,
      'risks', '[]'::jsonb
    );
  END IF;

  IF v_expected_count = 0 THEN
    RETURN jsonb_build_object(
      'state', 'READY',
      'warehouseId', p_warehouse_id,
      'warehouseTimeZone', v_tz,
      'asOf', to_char(v_complete_run.as_of AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'validUntil', to_char(v_valid_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'source', v_complete_run.source,
      'modelVersion', v_complete_run.model_version,
      'coverage', v_coverage,
      'summary', jsonb_build_object(
        'validTotal', 0,
        'highCount', 0,
        'mediumCount', 0,
        'lowCount', 0,
        'topHighStage', NULL,
        'topHighStageCount', 0
      ),
      'hasMore', false,
      'risks', '[]'::jsonb
    );
  END IF;

  IF v_scored_count = 0 AND v_insufficient > 0 THEN
    RETURN jsonb_build_object(
      'state', 'INSUFFICIENT_DATA',
      'warehouseId', p_warehouse_id,
      'warehouseTimeZone', v_tz,
      'asOf', to_char(v_complete_run.as_of AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'validUntil', to_char(v_valid_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'source', v_complete_run.source,
      'modelVersion', v_complete_run.model_version,
      'coverage', v_coverage,
      'summary', NULL,
      'hasMore', false,
      'risks', '[]'::jsonb
    );
  END IF;

  WITH valid_scored AS (
    SELECT
      obs.fulfillment_order_id,
      obs.tenant_id,
      obs.stage,
      obs.deadline_at,
      obs.tier,
      obs.rank_score,
      obs.probability,
      obs.reasons,
      obs.recommendation_code,
      obs.fulfillment_version
    FROM public.fulfillment_sla_risk_observations obs
    JOIN public.fulfillment_orders f
      ON f.id = obs.fulfillment_order_id
     AND f.tenant_id = obs.tenant_id
     AND f.warehouse_id = p_warehouse_id
    JOIN public.orders o
      ON o.tenant_id = f.tenant_id
     AND o.id = f.parent_order_id
    LEFT JOIN public.order_cancellations oc
      ON oc.tenant_id = o.tenant_id
     AND oc.order_id = o.id
    WHERE obs.run_id = v_complete_run.id
      AND obs.warehouse_id = p_warehouse_id
      AND (p_seller_id IS NULL OR obs.tenant_id = p_seller_id)
      AND obs.exclusion_code IS NULL
      AND obs.tier IS NOT NULL
      AND obs.deadline_at IS NOT NULL
      AND obs.deadline_at > v_now
      AND obs.calendar_fingerprint = v_current_cal
      AND f.handed_over_at IS NULL
      AND f.version = obs.fulfillment_version
      AND f.status::text = obs.fulfillment_status
      AND o.status::text IN ('ALLOCATED', 'DISPATCHED')
      AND o.hold_reason IS NULL
      AND oc.order_id IS NULL
  ),
  summary_agg AS (
    SELECT
      count(DISTINCT fulfillment_order_id)::integer AS valid_total,
      count(DISTINCT fulfillment_order_id) FILTER (WHERE tier = 'HIGH')::integer AS high_count,
      count(DISTINCT fulfillment_order_id) FILTER (WHERE tier = 'MEDIUM')::integer AS medium_count,
      count(DISTINCT fulfillment_order_id) FILTER (WHERE tier = 'LOW')::integer AS low_count
    FROM valid_scored
  ),
  top_high_stage AS (
    SELECT
      stage,
      count(DISTINCT fulfillment_order_id)::integer AS stage_count
    FROM valid_scored
    WHERE tier = 'HIGH'
    GROUP BY stage
    ORDER BY
      count(DISTINCT fulfillment_order_id) DESC,
      CASE stage
        WHEN 'WAITING_PICK' THEN 1
        WHEN 'PICKING' THEN 2
        WHEN 'WAITING_PACK' THEN 3
        WHEN 'WAITING_LABEL' THEN 4
        WHEN 'WAITING_HANDOVER' THEN 5
        ELSE 6
      END ASC
    LIMIT 1
  ),
  top_rows AS (
    SELECT
      top.fulfillment_order_id,
      top.tenant_id,
      o.external_order_code,
      f.sequence_no,
      top.stage,
      top.deadline_at,
      top.tier,
      top.rank_score,
      top.probability,
      top.reasons,
      top.recommendation_code,
      top.fulfillment_version
    FROM valid_scored top
    JOIN public.fulfillment_orders f
      ON f.id = top.fulfillment_order_id AND f.tenant_id = top.tenant_id AND f.warehouse_id = p_warehouse_id
    JOIN public.orders o
      ON o.id = f.parent_order_id AND o.tenant_id = f.tenant_id
    ORDER BY
      CASE top.tier WHEN 'HIGH' THEN 3 WHEN 'MEDIUM' THEN 2 WHEN 'LOW' THEN 1 ELSE 0 END DESC,
      top.rank_score DESC,
      top.deadline_at ASC,
      top.fulfillment_order_id ASC
    LIMIT p_limit
  ),
  top_rows_picking_live AS (
    SELECT
      r.*,
      pt.shortage_line,
      pt.progress_line,
      pt.active_wave,
      pt.live_total_remaining_qty,
      pt.target_state_token
    FROM top_rows r
    LEFT JOIN LATERAL (
      WITH pl AS (
        SELECT
          fil.id AS line_id,
          fil.pick_wave_id AS wave_id,
          pw.wave_code,
          pw.status::text AS wave_status,
          b.code AS bin_code,
          CASE
            WHEN EXISTS (
              SELECT 1 FROM public.inventory_reservations r_any
              WHERE r_any.fulfillment_item_lot_id = fil.id
                AND r_any.warehouse_id = p_warehouse_id
            ) THEN coalesce((
              SELECT sum(greatest(0, ir.qty - ir.consumed_qty))
              FROM public.inventory_reservations ir
              WHERE ir.fulfillment_item_lot_id = fil.id
                AND ir.warehouse_id = p_warehouse_id
                AND ir.status IN ('PICK_ASSIGNED', 'CONSUMED')
            ), 0)::integer
            ELSE greatest(0, fil.allocated_qty - fil.picked_qty)::integer
          END AS remaining_qty,
          (
            SELECT oe.id
            FROM public.operational_exceptions oe
            WHERE oe.warehouse_id = p_warehouse_id
              AND oe.aggregate_type = 'pick_line'
              AND oe.aggregate_id = fil.id
              AND oe.reason_code = 'PICK_SHORT'
              AND oe.status = 'OPEN'
            ORDER BY oe.created_at ASC, oe.id ASC
            LIMIT 1
          ) AS exception_id
        FROM public.fulfillment_order_items foi
        JOIN public.fulfillment_item_lots fil
          ON fil.tenant_id = foi.tenant_id
         AND fil.fulfillment_item_id = foi.id
         AND fil.warehouse_id = p_warehouse_id
         AND fil.product_id = foi.product_id
        JOIN public.pick_waves pw
          ON pw.id = fil.pick_wave_id
         AND pw.warehouse_id = p_warehouse_id
        JOIN public.bin_locations b
          ON b.id = fil.bin_id
         AND b.warehouse_id = p_warehouse_id
        WHERE r.stage = 'PICKING'
          AND foi.fulfillment_order_id = r.fulfillment_order_id
          AND foi.tenant_id = r.tenant_id
          AND NOT EXISTS (
            SELECT 1
            FROM public.inventory_reservations r_old
            JOIN public.inventory_reservations r_new
              ON r_new.warehouse_id = p_warehouse_id
             AND r_new.tenant_id = fil.tenant_id
             AND r_new.operation_key LIKE 'renew:' || r_old.id::text || ':%'
             AND r_new.fulfillment_item_lot_id IS DISTINCT FROM fil.id
            WHERE r_old.fulfillment_item_lot_id = fil.id
              AND r_old.warehouse_id = p_warehouse_id
              AND r_old.status = 'EXPIRED'
          )
          AND NOT (
            EXISTS (
              SELECT 1
              FROM public.inventory_reservations r_rel
              WHERE r_rel.fulfillment_item_lot_id = fil.id
                AND r_rel.warehouse_id = p_warehouse_id
                AND r_rel.status = 'RELEASED'
            )
            AND NOT EXISTS (
              SELECT 1
              FROM public.inventory_reservations r_act
              WHERE r_act.fulfillment_item_lot_id = fil.id
                AND r_act.warehouse_id = p_warehouse_id
                AND r_act.status IN ('ACTIVE', 'PICK_ASSIGNED')
            )
          )
      )
      SELECT
        (
          SELECT jsonb_build_object(
            'kind', 'picking_shortage_line',
            'waveId', pl.wave_id,
            'waveCode', pl.wave_code,
            'lineId', pl.line_id,
            'exceptionId', pl.exception_id
          )
          FROM pl
          WHERE pl.exception_id IS NOT NULL
          ORDER BY pl.bin_code ASC, pl.line_id ASC
          LIMIT 1
        ) AS shortage_line,
        (
          SELECT jsonb_build_object(
            'kind', 'picking_progress_line',
            'waveId', pl.wave_id,
            'waveCode', pl.wave_code,
            'lineId', pl.line_id
          )
          FROM pl
          WHERE pl.exception_id IS NULL
            AND pl.remaining_qty > 0
            AND pl.wave_status IN ('PLANNED', 'ASSIGNED', 'IN_PROGRESS', 'EXCEPTION')
          ORDER BY pl.bin_code ASC, pl.line_id ASC
          LIMIT 1
        ) AS progress_line,
        (
          SELECT jsonb_build_object(
            'kind', 'picking_wave',
            'waveId', pl.wave_id,
            'waveCode', pl.wave_code
          )
          FROM pl
          ORDER BY
            CASE WHEN pl.wave_status IN ('IN_PROGRESS', 'EXCEPTION', 'ASSIGNED', 'PLANNED') THEN 0 ELSE 1 END,
            pl.bin_code ASC,
            pl.line_id ASC
          LIMIT 1
        ) AS active_wave,
        coalesce((SELECT sum(pl.remaining_qty)::integer FROM pl), 0) AS live_total_remaining_qty,
        CASE
          WHEN r.stage = 'PICKING' THEN md5(coalesce((
            SELECT string_agg(
              concat_ws(':', pl.wave_id::text, pl.wave_status, pl.line_id::text, coalesce(pl.exception_id::text, ''), pl.remaining_qty::text),
              '|'
              ORDER BY pl.line_id ASC
            )
            FROM pl
          ), 'empty'))
          ELSE NULL
        END AS target_state_token
    ) pt ON true
  ),
  top_rows_synced AS (
    SELECT
      r.fulfillment_order_id,
      r.external_order_code,
      r.sequence_no,
      r.stage,
      r.deadline_at,
      r.tier,
      r.rank_score,
      r.probability,
      r.fulfillment_version,
      r.target_state_token,
      CASE
        WHEN r.stage = 'PICKING' AND r.shortage_line IS NOT NULL THEN
          CASE
            WHEN EXISTS (
              SELECT 1
              FROM jsonb_array_elements(coalesce(r.reasons, '[]'::jsonb)) elem
              WHERE elem->>'code' = 'OPEN_PICK_SHORTAGE'
            )
            THEN coalesce(r.reasons, '[]'::jsonb)
            ELSE (
              SELECT jsonb_agg(sub.elem ORDER BY sub.ord)
              FROM (
                SELECT 0 AS ord, jsonb_build_object(
                  'code', 'OPEN_PICK_SHORTAGE',
                  'evidence', jsonb_build_object('remainingPickQty', r.live_total_remaining_qty)
                ) AS elem
                UNION ALL
                SELECT t.ord::integer, t.elem
                FROM jsonb_array_elements(coalesce(r.reasons, '[]'::jsonb)) WITH ORDINALITY AS t(elem, ord)
                WHERE t.elem->>'code' <> 'OPEN_PICK_SHORTAGE'
                ORDER BY 1 ASC
                LIMIT 3
              ) sub
            )
          END
        WHEN r.stage = 'PICKING' AND r.shortage_line IS NULL THEN
          CASE
            WHEN jsonb_array_length(coalesce((
              SELECT jsonb_agg(elem)
              FROM jsonb_array_elements(coalesce(r.reasons, '[]'::jsonb)) elem
              WHERE elem->>'code' <> 'OPEN_PICK_SHORTAGE'
            ), '[]'::jsonb)) > 0
            THEN (
              SELECT jsonb_agg(elem)
              FROM jsonb_array_elements(coalesce(r.reasons, '[]'::jsonb)) elem
              WHERE elem->>'code' <> 'OPEN_PICK_SHORTAGE'
            )
            ELSE jsonb_build_array(
              jsonb_build_object(
                'code', 'SHORT_TIME_TO_CUTOFF',
                'evidence', jsonb_build_object(
                  'minutesRemaining',
                  greatest(0, floor(extract(epoch FROM (r.deadline_at - v_now)) / 60.0)::integer)
                )
              )
            )
          END
        ELSE coalesce(r.reasons, '[]'::jsonb)
      END AS effective_reasons,
      CASE
        WHEN r.stage = 'PICKING' AND r.shortage_line IS NOT NULL
          THEN 'CHECK_PICK_SHORTAGE'
        WHEN r.stage = 'PICKING' AND r.shortage_line IS NULL AND r.recommendation_code = 'CHECK_PICK_SHORTAGE'
          THEN 'REVIEW_PICK_BACKLOG'
        ELSE r.recommendation_code
      END AS effective_recommendation_code,
      CASE
        WHEN r.stage = 'PICKING' THEN
          CASE
            WHEN r.shortage_line IS NOT NULL THEN r.shortage_line
            WHEN r.progress_line IS NOT NULL THEN r.progress_line
            WHEN r.active_wave IS NOT NULL THEN r.active_wave
            ELSE jsonb_build_object('kind', 'picking_waves_list')
          END
        ELSE NULL
      END AS verified_target
    FROM top_rows_picking_live r
  )
  SELECT
    sa.valid_total,
    jsonb_build_object(
      'validTotal', sa.valid_total,
      'highCount', sa.high_count,
      'mediumCount', sa.medium_count,
      'lowCount', sa.low_count,
      'topHighStage', (SELECT stage FROM top_high_stage),
      'topHighStageCount', coalesce((SELECT stage_count FROM top_high_stage), 0)
    ),
    coalesce((
      SELECT jsonb_agg(
        jsonb_strip_nulls(
          jsonb_build_object(
            'fulfillmentOrderId', r.fulfillment_order_id,
            'orderCode', r.external_order_code,
            'parcelNo', r.sequence_no,
            'stage', r.stage,
            'deadlineAt', to_char(r.deadline_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'tier', r.tier,
            'reasons', r.effective_reasons,
            'recommendationCode', r.effective_recommendation_code,
            'target', r.verified_target,
            'targetStateToken', r.target_state_token,
            'fulfillmentVersion', r.fulfillment_version
          )
        ) || jsonb_build_object('probability', r.probability)
        ORDER BY
          CASE r.tier WHEN 'HIGH' THEN 3 WHEN 'MEDIUM' THEN 2 WHEN 'LOW' THEN 1 ELSE 0 END DESC,
          r.rank_score DESC,
          r.deadline_at ASC,
          r.fulfillment_order_id ASC
      )
      FROM top_rows_synced r
    ), '[]'::jsonb)
  INTO v_valid_total, v_summary, v_risks
  FROM summary_agg sa;

  SELECT count(*)::integer INTO v_scored_total
  FROM public.fulfillment_sla_risk_observations obs
  WHERE obs.run_id = v_complete_run.id
    AND obs.warehouse_id = p_warehouse_id
    AND (p_seller_id IS NULL OR obs.tenant_id = p_seller_id)
    AND obs.exclusion_code IS NULL
    AND obs.tier IS NOT NULL;

  v_invalidated := greatest(0, v_scored_total - v_valid_total);
  v_coverage := v_coverage || jsonb_build_object('invalidatedSinceAsOf', v_invalidated);

  IF v_scored_total > 0 AND v_valid_total = 0 THEN
    RETURN jsonb_build_object(
      'state', 'STALE',
      'warehouseId', p_warehouse_id,
      'warehouseTimeZone', v_tz,
      'asOf', to_char(v_complete_run.as_of AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'validUntil', to_char(v_valid_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'source', v_complete_run.source,
      'modelVersion', v_complete_run.model_version,
      'coverage', v_coverage,
      'summary', NULL,
      'hasMore', false,
      'risks', '[]'::jsonb
    );
  END IF;

  RETURN jsonb_build_object(
    'state', 'READY',
    'warehouseId', p_warehouse_id,
    'warehouseTimeZone', v_tz,
    'asOf', to_char(v_complete_run.as_of AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'validUntil', to_char(v_valid_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'source', v_complete_run.source,
    'modelVersion', v_complete_run.model_version,
    'coverage', v_coverage,
    'summary', v_summary,
    'hasMore', (v_valid_total > p_limit),
    'risks', v_risks
  );
END $$;

CREATE OR REPLACE FUNCTION public.orca_sla_risk_read_latest(
  p_warehouse_id uuid,
  p_limit integer DEFAULT 20,
  p_ttl_seconds integer DEFAULT 600,
  p_mode text DEFAULT 'serve',
  p_approved_releases jsonb DEFAULT '[]'::jsonb
) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, public AS $$
  SELECT public.orca_sla_risk_read_latest(p_warehouse_id, p_limit, p_ttl_seconds, p_mode, p_approved_releases, NULL::uuid);
$$;

REVOKE ALL ON FUNCTION
  public.orca_sla_risk_read_latest(uuid, integer, integer, text, jsonb),
  public.orca_sla_risk_read_latest(uuid, integer, integer, text, jsonb, uuid)
FROM PUBLIC;

DO $$ DECLARE principal text; BEGIN
  FOREACH principal IN ARRAY ARRAY['app_user', 'orca_app'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = principal) THEN
      EXECUTE format(
        'GRANT EXECUTE ON FUNCTION public.orca_sla_risk_read_latest(uuid, integer, integer, text, jsonb), public.orca_sla_risk_read_latest(uuid, integer, integer, text, jsonb, uuid) TO %I',
        principal
      );
    END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.orca_sla_exceptions(
  p_open_only boolean,
  p_limit integer,
  p_before timestamptz,
  p_warehouse_id uuid,
  p_reason_code text,
  p_before_id uuid,
  p_seller_id uuid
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
    AND (p_seller_id IS NULL OR e.tenant_id = p_seller_id)
  ORDER BY e.created_at DESC, e.id DESC
  LIMIT p_limit;
END $$;

CREATE OR REPLACE FUNCTION public.orca_sla_exceptions(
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
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, public AS $$
  SELECT * FROM public.orca_sla_exceptions(p_open_only, p_limit, p_before, p_warehouse_id, p_reason_code, p_before_id, NULL::uuid);
$$;

REVOKE ALL ON FUNCTION
  public.orca_sla_exceptions(boolean, integer, timestamptz, uuid, text, uuid),
  public.orca_sla_exceptions(boolean, integer, timestamptz, uuid, text, uuid, uuid)
FROM PUBLIC;

DO $$ DECLARE principal text; BEGIN
  FOREACH principal IN ARRAY ARRAY['app_user', 'orca_app'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = principal) THEN
      EXECUTE format(
        'GRANT EXECUTE ON FUNCTION public.orca_sla_exceptions(boolean, integer, timestamptz, uuid, text, uuid), public.orca_sla_exceptions(boolean, integer, timestamptz, uuid, text, uuid, uuid) TO %I',
        principal
      );
    END IF;
  END LOOP;
END $$;

COMMIT;

-- UC-166 Review Follow-Up (2026-11-23 Manager & Time Review):
-- - High #4: Synchronize live OPEN picking shortage state in BOTH directions in
--            orca_sla_risk_read_latest: when a new PICK_SHORT exception opens after
--            snapshot capture (even without fulfillment_orders.version changing),
--            promote OPEN_PICK_SHORTAGE into reasons (max 3), set recommendationCode
--            to CHECK_PICK_SHORTAGE, and prioritize picking_shortage_line as target.
-- - Medium #3: Emit targetStateToken (MD5 over all live picking lines including alternate
--            unblocked lines and remaining quantities) on PICKING items so FE cache
--            reconciliation detects alternate-target mutations even when default GET
--            target stays unchanged.

BEGIN;

CREATE OR REPLACE FUNCTION public.orca_sla_risk_read_latest(
  p_warehouse_id uuid,
  p_limit integer DEFAULT 20,
  p_ttl_seconds integer DEFAULT 600,
  p_mode text DEFAULT 'serve',
  p_approved_releases jsonb DEFAULT '[]'::jsonb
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
  v_coverage := jsonb_build_object(
    'eligible', v_complete_run.expected_count,
    'scored', v_complete_run.scored_count,
    'missingCalendar', v_complete_run.skipped_missing_calendar_count,
    'unsupported', v_complete_run.skipped_unsupported_count,
    'blocked', v_complete_run.skipped_blocked_count,
    'insufficientData', v_complete_run.skipped_insufficient_data_count,
    'activeOver30Days', v_complete_run.active_over_30d_count,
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

  IF v_complete_run.expected_count = 0 THEN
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

  IF v_complete_run.scored_count = 0 AND v_complete_run.skipped_insufficient_data_count > 0 THEN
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
      -- High #4: Synchronize live PICK_SHORT exceptions in BOTH directions:
      -- (1) Newly opened shortage after snapshot -> promote OPEN_PICK_SHORTAGE + CHECK_PICK_SHORTAGE + shortage_line target.
      -- (2) Closed shortage after snapshot -> strip stale OPEN_PICK_SHORTAGE + downgrade to REVIEW_PICK_BACKLOG.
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
    AND obs.exclusion_code IS NULL
    AND obs.tier IS NOT NULL;

  v_invalidated := greatest(0, v_scored_total - v_valid_total);
  v_coverage := v_coverage || jsonb_build_object('invalidatedSinceAsOf', v_invalidated);

  IF v_valid_total = 0 THEN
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

REVOKE ALL ON FUNCTION public.orca_sla_risk_read_latest(uuid, integer, integer, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.orca_sla_risk_read_latest(uuid, integer, integer, text, jsonb) TO app_user;

COMMIT;

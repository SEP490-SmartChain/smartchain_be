-- UC-166 Review-After-Fix (H1, H2, H4, M5):
-- 1. H4: Align capture_and_claim, read_latest, and read_picking_targets with PickingService's
--        active reservation remaining calculation so RELEASED original pick lines after shortage
--        replacement are never double-counted or targeted ahead of replacement lines.
-- 2. H1/H2: Extend orca_sla_risk_export with run_key, run_state, published_at, record_type
--           (preserving empty valid runs & FAILED runs in timeline) and add
--           orca_sla_risk_export_manifest binding warehouseId, warehouseKey, and warehouseTimeZone.
-- 3. M5: Add optional pre-LIMIT p_warehouse_id & p_reason_code filters to orca_sla_exceptions.

BEGIN;

-- 1. H4: Update capture_and_claim to align lot remaining & reservation checks with PickingService.
CREATE OR REPLACE FUNCTION public.orca_sla_risk_capture_and_claim(
  p_warehouse_id uuid,
  p_bucket_utc timestamptz,
  p_feature_version text,
  p_lease_seconds integer,
  p_max_active integer,
  p_source text,
  p_model_version text,
  p_artifact_digest text,
  p_approved_for_serve boolean DEFAULT false,
  p_release_decision_digest text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now timestamptz := transaction_timestamp();
  v_run public.fulfillment_sla_risk_runs%ROWTYPE;
  v_lease_token uuid := gen_random_uuid();
  v_run_id uuid;
  v_inserted boolean := false;
  v_over_30d integer := 0;
  v_pre_deadline_count integer := 0;
  v_expected_count integer := 0;
  v_missing_cal integer := 0;
  v_unsupported integer := 0;
  v_blocked integer := 0;
  v_approved boolean := coalesce(p_approved_for_serve, false);
  v_decision_digest text := nullif(lower(trim(coalesce(p_release_decision_digest, ''))), '');
BEGIN
  IF NOT public.orca_sla_risk_worker_context('sla-risk-capture', 'create') THEN
    RAISE EXCEPTION 'Invalid fulfillment SLA risk capture context' USING ERRCODE = '42501';
  END IF;
  IF p_warehouse_id IS NULL OR p_bucket_utc IS NULL OR p_feature_version IS DISTINCT FROM 'v1'
    OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 10 AND 900
    OR p_max_active IS NULL OR p_max_active NOT BETWEEN 1 AND 50000 THEN
    RAISE EXCEPTION 'Invalid capture parameters' USING ERRCODE = '23514';
  END IF;
  IF v_decision_digest IS NOT NULL AND v_decision_digest !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid release decision digest' USING ERRCODE = '23514';
  END IF;
  IF v_approved AND (
    p_source IS NULL
    OR p_source NOT IN ('EMPIRICAL_DURATION', 'CALIBRATED_LOGISTIC')
    OR p_artifact_digest IS NULL
    OR v_decision_digest IS NULL
  ) THEN
    RAISE EXCEPTION 'Serve-approved run requires verified source, artifact digest and release decision digest' USING ERRCODE = '23514';
  END IF;
  IF NOT v_approved THEN
    v_decision_digest := NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.warehouses w
    WHERE w.id = p_warehouse_id AND w.ownership_scope = 'PLATFORM' AND w.status = 'ACTIVE' AND w.deleted_at IS NULL
  ) THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'WAREHOUSE_NOT_ELIGIBLE');
  END IF;

  INSERT INTO public.fulfillment_sla_risk_runs (
    id, warehouse_id, bucket_utc, as_of, state, feature_version,
    model_version, source, artifact_digest, approved_for_serve, release_decision_digest,
    scoring_epoch, lease_until, lease_token, created_at, updated_at
  )
  VALUES (
    gen_random_uuid(), p_warehouse_id, p_bucket_utc, v_now, 'CAPTURED', p_feature_version,
    p_model_version, p_source, p_artifact_digest, v_approved, v_decision_digest,
    1, v_now + make_interval(secs => p_lease_seconds), v_lease_token, v_now, v_now
  )
  ON CONFLICT (warehouse_id, bucket_utc) DO NOTHING
  RETURNING id INTO v_run_id;

  v_inserted := v_run_id IS NOT NULL;

  SELECT * INTO v_run
  FROM public.fulfillment_sla_risk_runs r
  WHERE r.warehouse_id = p_warehouse_id AND r.bucket_utc = p_bucket_utc
  FOR UPDATE;

  IF NOT v_inserted THEN
    IF v_run.state IN ('COMPLETE', 'FAILED') THEN
      RETURN jsonb_build_object(
        'claimed', false,
        'reason', 'ALREADY_FINALIZED',
        'runId', v_run.id,
        'state', v_run.state
      );
    END IF;
    IF v_run.lease_until IS NOT NULL AND v_run.lease_until > v_now THEN
      RETURN jsonb_build_object(
        'claimed', false,
        'reason', 'LEASE_ACTIVE',
        'runId', v_run.id,
        'state', v_run.state
      );
    END IF;
    UPDATE public.fulfillment_sla_risk_runs
    SET lease_token = v_lease_token,
        lease_until = v_now + make_interval(secs => p_lease_seconds),
        updated_at = v_now
    WHERE id = v_run.id;

    RETURN jsonb_build_object(
      'claimed', true,
      'reusedSnapshot', true,
      'runId', v_run.id,
      'warehouseId', v_run.warehouse_id,
      'asOf', to_char(v_run.as_of AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'scoringEpoch', v_run.scoring_epoch,
      'source', v_run.source,
      'modelVersion', v_run.model_version,
      'artifactDigest', v_run.artifact_digest,
      'approvedForServe', v_run.approved_for_serve,
      'releaseDecisionDigest', v_run.release_decision_digest,
      'leaseToken', v_lease_token,
      'expectedCount', v_run.expected_count,
      'activeOver30dCount', v_run.active_over_30d_count
    );
  END IF;

  WITH cal_fp AS (
    SELECT public.orca_sla_risk_calendar_fingerprint(p_warehouse_id, v_now) AS fp
  ),
  active_snapshot AS (
    SELECT
      f.id,
      f.tenant_id,
      f.parent_order_id,
      f.warehouse_id,
      f.version AS fulfillment_version,
      f.status::text AS fulfillment_status,
      f.created_at,
      f.pick_assigned_at,
      f.picked_at,
      f.packed_at,
      o.kind::text AS order_kind,
      (o.status::text NOT IN ('ALLOCATED', 'DISPATCHED') OR o.hold_reason IS NOT NULL OR oc.order_id IS NOT NULL) AS is_parent_blocked,
      EXISTS (
        SELECT 1 FROM public.packing_records pr
        WHERE pr.fulfillment_order_id = f.id AND pr.tenant_id = f.tenant_id AND pr.warehouse_id = f.warehouse_id
      ) AS has_pack_record,
      EXISTS (
        SELECT 1
        FROM public.fulfillment_order_items foi
        JOIN public.fulfillment_item_lots fil
          ON fil.tenant_id = foi.tenant_id
         AND fil.fulfillment_item_id = foi.id
         AND fil.warehouse_id = f.warehouse_id
         AND fil.product_id = foi.product_id
        JOIN public.operational_exceptions oe
          ON oe.warehouse_id = f.warehouse_id
         AND oe.aggregate_type = 'pick_line'
         AND oe.aggregate_id = fil.id
         AND oe.reason_code = 'PICK_SHORT'
         AND oe.status = 'OPEN'
        WHERE foi.fulfillment_order_id = f.id AND foi.tenant_id = f.tenant_id
      ) AS has_open_pick_short,
      public.orca_sla_handover_deadline(f.warehouse_id, f.created_at) AS deadline_at
    FROM public.fulfillment_orders f
    JOIN public.orders o ON o.tenant_id = f.tenant_id AND o.id = f.parent_order_id
    LEFT JOIN public.order_cancellations oc ON oc.tenant_id = o.tenant_id AND oc.order_id = o.id
    WHERE f.warehouse_id = p_warehouse_id
      AND f.handed_over_at IS NULL
      AND f.created_at <= v_now
      AND f.status::text NOT IN ('CANCELLED', 'ALLOCATION_FAILED', 'RETURN_PENDING', 'HANDED_OVER')
  ),
  snapshot_counts AS (
    SELECT
      count(*) FILTER (WHERE created_at <= v_now - interval '30 days')::integer AS over_30d,
      count(*) FILTER (WHERE created_at > v_now - interval '30 days' AND (deadline_at IS NULL OR deadline_at > v_now))::integer AS pre_deadline_count
    FROM active_snapshot
  ),
  staged_active AS (
    SELECT
      s.id,
      s.tenant_id,
      s.parent_order_id,
      s.created_at,
      s.pick_assigned_at,
      s.picked_at,
      s.packed_at,
      s.fulfillment_version,
      s.fulfillment_status,
      s.order_kind,
      s.is_parent_blocked,
      s.has_open_pick_short,
      s.deadline_at,
      CASE
        WHEN s.fulfillment_status IN ('CREATED', 'STOCK_RESERVED') THEN 'WAITING_PICK'
        WHEN s.fulfillment_status IN ('PICK_ASSIGNED', 'PICKING') THEN 'PICKING'
        WHEN s.fulfillment_status = 'PICKED' THEN 'WAITING_PACK'
        WHEN s.fulfillment_status IN ('PACKED', 'PACKED_AWAITING_LABEL', 'LABEL_VERIFYING', 'DISPATCH_FAILED') THEN 'WAITING_LABEL'
        WHEN s.fulfillment_status = 'RATED' AND s.packed_at IS NOT NULL AND s.has_pack_record THEN 'WAITING_LABEL'
        WHEN s.fulfillment_status = 'LABEL_CREATED' THEN 'WAITING_HANDOVER'
        ELSE 'UNSUPPORTED_STATUS'
      END AS mapped_stage
    FROM active_snapshot s
  ),
  workload_agg AS (
    SELECT
      count(*) FILTER (WHERE mapped_stage = 'WAITING_PICK')::integer AS wh_waiting_pick,
      count(*) FILTER (WHERE mapped_stage = 'PICKING')::integer AS wh_picking,
      count(*) FILTER (WHERE mapped_stage = 'WAITING_PACK')::integer AS wh_waiting_pack,
      count(*) FILTER (WHERE mapped_stage = 'WAITING_LABEL')::integer AS wh_waiting_label,
      count(*) FILTER (WHERE mapped_stage = 'WAITING_HANDOVER')::integer AS wh_waiting_handover,
      count(*)::integer AS wh_total_active,
      count(*) FILTER (WHERE is_parent_blocked OR fulfillment_status = 'DISPATCH_FAILED' OR has_open_pick_short)::integer AS wh_blocked
    FROM staged_active
  ),
  throughput_agg AS (
    SELECT
      count(DISTINCT f.id)::integer AS handovers_60m,
      (w.created_at > v_now - interval '60 minutes') AS window_incomplete
    FROM public.warehouses w
    LEFT JOIN public.fulfillment_orders f
      ON f.warehouse_id = w.id
     AND f.handed_over_at IS NOT NULL
     AND f.handed_over_at > v_now - interval '60 minutes'
     AND f.handed_over_at <= v_now
    WHERE w.id = p_warehouse_id
    GROUP BY w.created_at
  ),
  pre_deadline AS (
    SELECT *
    FROM staged_active
    WHERE created_at > v_now - interval '30 days'
      AND (deadline_at IS NULL OR deadline_at > v_now)
  ),
  item_agg AS (
    SELECT
      foi.fulfillment_order_id,
      count(DISTINCT foi.product_id)::integer AS distinct_sku_count,
      coalesce(sum(foi.qty), 0)::integer AS total_item_qty,
      count(*)::integer AS item_row_count
    FROM public.fulfillment_order_items foi
    JOIN pre_deadline p ON p.id = foi.fulfillment_order_id AND p.tenant_id = foi.tenant_id
    GROUP BY foi.fulfillment_order_id
  ),
  lot_rows_base AS (
    SELECT
      p.id AS fulfillment_order_id,
      p.mapped_stage,
      foi.id AS item_id,
      fil.id AS lot_row_id,
      fil.allocated_qty,
      fil.picked_qty,
      EXISTS (
        SELECT 1
        FROM public.inventory_reservations r_any
        WHERE r_any.fulfillment_item_lot_id = fil.id
          AND r_any.warehouse_id = p_warehouse_id
      ) AS has_any_reservation,
      coalesce((
        SELECT sum(greatest(0, r.qty - r.consumed_qty))
        FROM public.inventory_reservations r
        WHERE r.fulfillment_item_lot_id = fil.id
          AND r.warehouse_id = p_warehouse_id
          AND r.status IN ('PICK_ASSIGNED', 'CONSUMED')
      ), 0)::integer AS pick_assigned_remaining_qty,
      coalesce((
        SELECT sum(r.qty - r.consumed_qty)
        FROM public.inventory_reservations r
        WHERE r.fulfillment_item_lot_id = fil.id
          AND r.warehouse_id = p_warehouse_id
          AND (
            (r.status = 'ACTIVE' AND r.assigned_at IS NULL AND r.expires_at IS NOT NULL AND r.expires_at > v_now)
            OR (r.status = 'PICK_ASSIGNED' AND (r.expires_at IS NULL OR r.expires_at > v_now))
          )
      ), 0)::integer AS usable_reserved_qty,
      EXISTS (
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
      ) AS is_renewal_superseded,
      (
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
      ) AS is_released_only
    FROM pre_deadline p
    JOIN public.fulfillment_order_items foi
      ON foi.fulfillment_order_id = p.id AND foi.tenant_id = p.tenant_id
    LEFT JOIN public.fulfillment_item_lots fil
      ON fil.tenant_id = foi.tenant_id
     AND fil.fulfillment_item_id = foi.id
     AND fil.warehouse_id = p_warehouse_id
     AND fil.product_id = foi.product_id
  ),
  lot_rows AS (
    SELECT
      lr.*,
      (lr.is_renewal_superseded OR lr.is_released_only) AS is_superseded,
      CASE
        WHEN lr.lot_row_id IS NULL OR lr.is_renewal_superseded OR lr.is_released_only THEN 0
        WHEN lr.mapped_stage = 'PICKING' AND lr.has_any_reservation THEN lr.pick_assigned_remaining_qty
        ELSE greatest(0, lr.allocated_qty - lr.picked_qty)
      END AS effective_remaining_qty,
      CASE
        WHEN lr.lot_row_id IS NULL OR lr.is_renewal_superseded THEN 0
        WHEN lr.is_released_only THEN greatest(0, lr.picked_qty)
        ELSE lr.allocated_qty
      END AS effective_allocated_qty,
      CASE
        WHEN lr.lot_row_id IS NULL OR lr.is_renewal_superseded THEN 0
        ELSE greatest(0, lr.picked_qty)
      END AS effective_picked_qty
    FROM lot_rows_base lr
  ),
  lot_agg AS (
    SELECT
      lr.fulfillment_order_id,
      bool_or(
        lr.lot_row_id IS NULL
        OR (NOT lr.is_superseded AND (lr.allocated_qty <= 0 OR lr.picked_qty < 0 OR lr.picked_qty > lr.allocated_qty))
      ) AS lot_invalid,
      sum(lr.effective_allocated_qty)::integer AS total_allocated_qty,
      sum(lr.effective_picked_qty)::integer AS total_picked_qty,
      sum(lr.effective_remaining_qty)::integer AS remaining_pick_qty,
      bool_or(
        NOT lr.is_superseded
        AND lr.effective_remaining_qty > 0
        AND lr.usable_reserved_qty < lr.effective_remaining_qty
      ) AS has_reservation_issue
    FROM lot_rows lr
    GROUP BY lr.fulfillment_order_id
  ),
  shipment_agg AS (
    SELECT
      s.fulfillment_order_id,
      min(s.created_at) FILTER (WHERE s.created_at <= v_now) AS label_created_at
    FROM public.shipments s
    JOIN pre_deadline p ON p.id = s.fulfillment_order_id AND p.tenant_id = s.tenant_id
    WHERE s.warehouse_id = p_warehouse_id
      AND s.active
      AND s.direction::text = 'OUTBOUND'
      AND s.booking_state::text = 'CONFIRMED'
    GROUP BY s.fulfillment_order_id
  ),
  split_agg AS (
    SELECT
      f.tenant_id,
      f.parent_order_id,
      (count(*) > 1) AS is_split_parcel
    FROM public.fulfillment_orders f
    JOIN (SELECT DISTINCT tenant_id, parent_order_id FROM pre_deadline) parents
      ON parents.tenant_id = f.tenant_id AND parents.parent_order_id = f.parent_order_id
    WHERE f.status::text NOT IN ('CANCELLED', 'ALLOCATION_FAILED')
    GROUP BY f.tenant_id, f.parent_order_id
  ),
  prepared AS (
    SELECT
      p.*,
      ia.distinct_sku_count,
      ia.total_item_qty,
      la.lot_invalid,
      la.total_allocated_qty,
      la.total_picked_qty,
      la.remaining_pick_qty,
      coalesce(la.has_reservation_issue, false) AND p.mapped_stage IN ('WAITING_PICK', 'PICKING') AS has_reservation_issue,
      sa.label_created_at,
      coalesce(sp.is_split_parcel, false) AS is_split_parcel,
      wa.wh_waiting_pick,
      wa.wh_picking,
      wa.wh_waiting_pack,
      wa.wh_waiting_label,
      wa.wh_waiting_handover,
      wa.wh_total_active,
      wa.wh_blocked,
      ta.handovers_60m,
      ta.window_incomplete,
      CASE
        WHEN p.deadline_at IS NULL THEN 'MISSING_CALENDAR'
        WHEN p.mapped_stage = 'UNSUPPORTED_STATUS' THEN 'UNSUPPORTED_STATUS'
        WHEN p.is_parent_blocked THEN 'PARENT_BLOCKED'
        ELSE NULL
      END AS computed_exclusion_code,
      CASE
        WHEN p.mapped_stage = 'WAITING_PICK' THEN extract(epoch FROM (v_now - p.created_at)) / 60.0
        WHEN p.mapped_stage = 'PICKING' AND p.pick_assigned_at IS NOT NULL AND p.pick_assigned_at <= v_now THEN extract(epoch FROM (v_now - p.pick_assigned_at)) / 60.0
        WHEN p.mapped_stage = 'WAITING_PACK' AND p.picked_at IS NOT NULL AND p.picked_at <= v_now THEN extract(epoch FROM (v_now - p.picked_at)) / 60.0
        WHEN p.mapped_stage = 'WAITING_LABEL' AND p.packed_at IS NOT NULL AND p.packed_at <= v_now THEN extract(epoch FROM (v_now - p.packed_at)) / 60.0
        WHEN p.mapped_stage = 'WAITING_HANDOVER' AND coalesce(sa.label_created_at, p.packed_at) IS NOT NULL AND coalesce(sa.label_created_at, p.packed_at) <= v_now THEN extract(epoch FROM (v_now - coalesce(sa.label_created_at, p.packed_at))) / 60.0
        ELSE NULL
      END AS stage_age_minutes,
      CASE
        WHEN p.mapped_stage = 'WAITING_PICK' THEN greatest(0, wa.wh_waiting_pick - 1)
        WHEN p.mapped_stage = 'PICKING' THEN greatest(0, wa.wh_picking - 1)
        WHEN p.mapped_stage = 'WAITING_PACK' THEN greatest(0, wa.wh_waiting_pack - 1)
        WHEN p.mapped_stage = 'WAITING_LABEL' THEN greatest(0, wa.wh_waiting_label - 1)
        WHEN p.mapped_stage = 'WAITING_HANDOVER' THEN greatest(0, wa.wh_waiting_handover - 1)
        ELSE 0
      END AS stage_other_parcels
    FROM pre_deadline p
    CROSS JOIN workload_agg wa
    CROSS JOIN throughput_agg ta
    LEFT JOIN item_agg ia ON ia.fulfillment_order_id = p.id
    LEFT JOIN lot_agg la ON la.fulfillment_order_id = p.id
    LEFT JOIN shipment_agg sa ON sa.fulfillment_order_id = p.id
    LEFT JOIN split_agg sp ON sp.tenant_id = p.tenant_id AND sp.parent_order_id = p.parent_order_id
  ),
  inserted AS (
    INSERT INTO public.fulfillment_sla_risk_observations (
      run_id, fulfillment_order_id, warehouse_id, tenant_id,
      fulfillment_version, fulfillment_status, stage, order_kind,
      deadline_at, calendar_fingerprint, feature_version,
      features, missing_mask, exclusion_code, created_at, updated_at
    )
    SELECT
      v_run.id,
      pr.id,
      p_warehouse_id,
      pr.tenant_id,
      pr.fulfillment_version,
      pr.fulfillment_status,
      pr.mapped_stage,
      pr.order_kind,
      pr.deadline_at,
      cf.fp,
      p_feature_version,
      jsonb_build_object(
        'stage', pr.mapped_stage,
        'orderKind', pr.order_kind,
        'timeRemainingMinutes', CASE WHEN pr.deadline_at IS NULL THEN NULL ELSE extract(epoch FROM (pr.deadline_at - v_now)) / 60.0 END,
        'parcelAgeMinutes', greatest(0.0, extract(epoch FROM (v_now - pr.created_at)) / 60.0),
        'stageAgeMinutes', CASE WHEN pr.stage_age_minutes IS NULL THEN NULL ELSE greatest(0.0, pr.stage_age_minutes) END,
        'distinctSkuCount', coalesce(pr.distinct_sku_count, 0),
        'totalItemQty', coalesce(pr.total_item_qty, 0),
        'totalAllocatedQty', CASE WHEN coalesce(pr.lot_invalid, true) THEN NULL ELSE pr.total_allocated_qty END,
        'totalPickedQty', CASE WHEN coalesce(pr.lot_invalid, true) THEN NULL ELSE pr.total_picked_qty END,
        'remainingPickQty', CASE WHEN coalesce(pr.lot_invalid, true) THEN NULL ELSE pr.remaining_pick_qty END,
        'stageOtherParcelsCount', pr.stage_other_parcels,
        'warehouseTotalActiveCount', greatest(0, pr.wh_total_active - 1),
        'warehouseBlockedCount', pr.wh_blocked,
        'handoversLast60mCount', pr.handovers_60m,
        'hasOpenPickShort', pr.has_open_pick_short,
        'hasReservationIssue', pr.has_reservation_issue,
        'isLabelVerifying', (pr.fulfillment_status = 'LABEL_VERIFYING'),
        'isDispatchFailed', (pr.fulfillment_status = 'DISPATCH_FAILED'),
        'isSplitParcel', pr.is_split_parcel
      ),
      jsonb_build_object(
        'deadlineAt', (pr.deadline_at IS NULL),
        'stageAgeMinutes', (pr.stage_age_minutes IS NULL),
        'labelMilestoneExact', (
          (pr.mapped_stage = 'WAITING_LABEL' AND pr.fulfillment_status IN ('PACKED_AWAITING_LABEL', 'LABEL_VERIFYING', 'DISPATCH_FAILED'))
          OR (pr.mapped_stage = 'WAITING_HANDOVER' AND pr.label_created_at IS NULL)
        ),
        'lotProgress', coalesce(pr.lot_invalid, true),
        'handoverThroughputWindow', pr.window_incomplete
      ),
      pr.computed_exclusion_code,
      v_now,
      v_now
    FROM prepared pr
    CROSS JOIN cal_fp cf
    CROSS JOIN snapshot_counts sc
    WHERE sc.pre_deadline_count <= p_max_active
    RETURNING exclusion_code
  )
  SELECT
    sc.over_30d,
    sc.pre_deadline_count,
    coalesce((SELECT count(*) FILTER (WHERE exclusion_code IS NULL)::integer FROM inserted), 0),
    coalesce((SELECT count(*) FILTER (WHERE exclusion_code = 'MISSING_CALENDAR')::integer FROM inserted), 0),
    coalesce((SELECT count(*) FILTER (WHERE exclusion_code = 'UNSUPPORTED_STATUS')::integer FROM inserted), 0),
    coalesce((SELECT count(*) FILTER (WHERE exclusion_code = 'PARENT_BLOCKED')::integer FROM inserted), 0)
  INTO v_over_30d, v_pre_deadline_count, v_expected_count, v_missing_cal, v_unsupported, v_blocked
  FROM snapshot_counts sc;

  IF v_pre_deadline_count > p_max_active THEN
    UPDATE public.fulfillment_sla_risk_runs
    SET state = 'FAILED',
        approved_for_serve = false,
        release_decision_digest = NULL,
        error_code = 'COVERAGE_CAP_EXCEEDED',
        expected_count = v_pre_deadline_count,
        active_over_30d_count = v_over_30d,
        completed_at = v_now,
        lease_token = NULL,
        lease_until = NULL,
        updated_at = v_now
    WHERE id = v_run.id;

    RETURN jsonb_build_object(
      'claimed', false,
      'reason', 'COVERAGE_CAP_EXCEEDED',
      'runId', v_run.id,
      'state', 'FAILED',
      'expectedCount', v_pre_deadline_count
    );
  END IF;

  UPDATE public.fulfillment_sla_risk_runs
  SET expected_count = v_expected_count,
      skipped_missing_calendar_count = v_missing_cal,
      skipped_unsupported_count = v_unsupported,
      skipped_blocked_count = v_blocked,
      active_over_30d_count = v_over_30d,
      updated_at = v_now
  WHERE id = v_run.id;

  RETURN jsonb_build_object(
    'claimed', true,
    'reusedSnapshot', false,
    'runId', v_run.id,
    'warehouseId', v_run.warehouse_id,
    'asOf', to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'scoringEpoch', v_run.scoring_epoch,
    'source', v_run.source,
    'modelVersion', v_run.model_version,
    'artifactDigest', v_run.artifact_digest,
    'approvedForServe', v_run.approved_for_serve,
    'releaseDecisionDigest', v_run.release_decision_digest,
    'leaseToken', v_lease_token,
    'expectedCount', v_expected_count,
    'activeOver30dCount', v_over_30d
  );
END $$;

-- 2. H4: Update read_latest to exclude RELEASED-only lots & compute remaining_qty matching PickingService.
CREATE OR REPLACE FUNCTION public.orca_sla_risk_read_latest(
  p_warehouse_id uuid,
  p_limit integer,
  p_ttl_seconds integer,
  p_mode text,
  p_approved_releases jsonb DEFAULT '[]'::jsonb
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now timestamptz := transaction_timestamp();
  v_tz text;
  v_approved_count integer := 0;
  v_latest_run public.fulfillment_sla_risk_runs%ROWTYPE;
  v_complete_run public.fulfillment_sla_risk_runs%ROWTYPE;
  v_valid_until timestamptz;
  v_current_cal text;
  v_scored_total integer := 0;
  v_valid_total integer := 0;
  v_invalidated integer := 0;
  v_summary jsonb := NULL;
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

  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50
    OR p_ttl_seconds IS NULL OR p_ttl_seconds NOT BETWEEN 60 AND 86400
    OR p_mode NOT IN ('off', 'shadow', 'serve')
    OR p_approved_releases IS NULL
    OR jsonb_typeof(p_approved_releases) <> 'array' THEN
    RAISE EXCEPTION 'Invalid fulfillment SLA risk query parameters' USING ERRCODE = '23514';
  END IF;

  SELECT w.time_zone INTO v_tz
  FROM public.warehouses w
  WHERE w.id = p_warehouse_id AND w.ownership_scope = 'PLATFORM' AND w.deleted_at IS NULL;

  IF v_tz IS NULL THEN
    RAISE EXCEPTION 'Warehouse unavailable' USING ERRCODE = '42501';
  END IF;

  IF p_mode IN ('off', 'shadow') THEN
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

  SELECT count(*)::integer INTO v_approved_count
  FROM jsonb_array_elements(p_approved_releases) elem
  WHERE jsonb_typeof(elem) = 'object'
    AND elem->>'source' IN ('EMPIRICAL_DURATION', 'CALIBRATED_LOGISTIC')
    AND lower(coalesce(elem->>'artifactDigest', '')) ~ '^[a-f0-9]{64}$'
    AND lower(coalesce(elem->>'releaseDecisionDigest', '')) ~ '^[a-f0-9]{64}$';

  IF v_approved_count = 0 THEN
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

  SELECT * INTO v_complete_run
  FROM public.fulfillment_sla_risk_runs r
  WHERE r.warehouse_id = p_warehouse_id
    AND r.state = 'COMPLETE'
    AND r.approved_for_serve = true
    AND r.release_decision_digest IS NOT NULL
    AND r.source IN ('EMPIRICAL_DURATION', 'CALIBRATED_LOGISTIC')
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

  IF v_complete_run.scored_count = 0 THEN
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

  v_current_cal := public.orca_sla_risk_calendar_fingerprint(p_warehouse_id, v_now);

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
      obs.recommendation_code
    FROM public.fulfillment_sla_risk_observations obs
    JOIN public.fulfillment_orders f
      ON f.id = obs.fulfillment_order_id
     AND f.tenant_id = obs.tenant_id
     AND f.warehouse_id = obs.warehouse_id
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
      top.recommendation_code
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
  top_rows_with_target AS (
    SELECT
      r.*,
      CASE
        WHEN r.stage = 'PICKING' THEN (
          SELECT
            CASE
              WHEN r.recommendation_code = 'CHECK_PICK_SHORTAGE' AND pt.shortage_line IS NOT NULL THEN pt.shortage_line
              WHEN pt.progress_line IS NOT NULL THEN pt.progress_line
              WHEN pt.shortage_line IS NOT NULL THEN pt.shortage_line
              WHEN pt.active_wave IS NOT NULL THEN pt.active_wave
              ELSE jsonb_build_object('kind', 'picking_waves_list')
            END
          FROM (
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
              WHERE foi.fulfillment_order_id = r.fulfillment_order_id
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
              ) AS active_wave
          ) pt
        )
        ELSE NULL
      END AS verified_target
    FROM top_rows r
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
            'reasons', coalesce(r.reasons, '[]'::jsonb),
            'recommendationCode', r.recommendation_code,
            'target', r.verified_target
          )
        ) || jsonb_build_object('probability', r.probability)
        ORDER BY
          CASE r.tier WHEN 'HIGH' THEN 3 WHEN 'MEDIUM' THEN 2 WHEN 'LOW' THEN 1 ELSE 0 END DESC,
          r.rank_score DESC,
          r.deadline_at ASC,
          r.fulfillment_order_id ASC
      )
      FROM top_rows_with_target r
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

-- 3. H4: Update read_picking_targets with exact PickingService active-line definition.
CREATE OR REPLACE FUNCTION public.orca_sla_risk_read_picking_targets(
  p_warehouse_id uuid,
  p_fulfillment_order_id uuid
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_status text;
  v_version integer;
  v_tenant_id uuid;
  v_active_wave_id uuid;
  v_active_wave_code text;
  v_active_wave_status text;
  v_shortage_lines jsonb := '[]'::jsonb;
  v_unblocked_lines jsonb := '[]'::jsonb;
BEGIN
  IF current_setting('app.actor_scope', true) IS DISTINCT FROM 'PLATFORM'
    OR current_setting('app.orca_action', true) IS DISTINCT FROM 'execution.read'
    OR nullif(current_setting('app.seller_user', true), '') IS NOT NULL
    OR nullif(current_setting('app.current_tenant', true), '') IS NOT NULL
    OR nullif(current_setting('app.system_job', true), '') IS NOT NULL
    OR p_warehouse_id IS NULL
    OR p_fulfillment_order_id IS NULL
    OR p_warehouse_id IS DISTINCT FROM nullif(current_setting('app.warehouse', true), '')::uuid
    OR NOT public.orca_manager_assignment(p_warehouse_id) THEN
    RAISE EXCEPTION 'Assigned Warehouse Manager authority is required' USING ERRCODE = '42501';
  END IF;

  SELECT f.status::text, f.version, f.tenant_id
  INTO v_status, v_version, v_tenant_id
  FROM public.fulfillment_orders f
  JOIN public.orders o ON o.tenant_id = f.tenant_id AND o.id = f.parent_order_id
  LEFT JOIN public.order_cancellations oc ON oc.tenant_id = o.tenant_id AND oc.order_id = o.id
  WHERE f.id = p_fulfillment_order_id
    AND f.warehouse_id = p_warehouse_id
    AND f.handed_over_at IS NULL
    AND f.status::text IN ('PICK_ASSIGNED', 'PICKING')
    AND o.status::text IN ('ALLOCATED', 'DISPATCHED')
    AND o.hold_reason IS NULL
    AND oc.order_id IS NULL;

  IF v_status IS NULL THEN
    RETURN jsonb_build_object(
      'eligible', false,
      'fulfillmentStatus', NULL,
      'fulfillmentVersion', NULL,
      'activeWaveId', NULL,
      'activeWaveCode', NULL,
      'activeWaveStatus', NULL,
      'shortageLines', '[]'::jsonb,
      'unblockedPickLines', '[]'::jsonb,
      'allRemainingBlockedByShortage', false
    );
  END IF;

  WITH parcel_lines AS (
    SELECT
      fil.id AS line_id,
      fil.pick_wave_id AS wave_id,
      pw.wave_code,
      pw.status::text AS wave_status,
      b.code AS bin_code,
      prod.sku AS sku,
      fil.allocated_qty,
      fil.picked_qty,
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
    JOIN public.products prod
      ON prod.id = fil.product_id
     AND prod.tenant_id = fil.tenant_id
    WHERE foi.fulfillment_order_id = p_fulfillment_order_id
      AND foi.tenant_id = v_tenant_id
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
      SELECT pl.wave_id
      FROM parcel_lines pl
      ORDER BY
        CASE WHEN pl.wave_status IN ('IN_PROGRESS', 'EXCEPTION', 'ASSIGNED', 'PLANNED') THEN 0 ELSE 1 END,
        pl.bin_code ASC,
        pl.line_id ASC
      LIMIT 1
    ),
    (
      SELECT pl.wave_code
      FROM parcel_lines pl
      ORDER BY
        CASE WHEN pl.wave_status IN ('IN_PROGRESS', 'EXCEPTION', 'ASSIGNED', 'PLANNED') THEN 0 ELSE 1 END,
        pl.bin_code ASC,
        pl.line_id ASC
      LIMIT 1
    ),
    (
      SELECT pl.wave_status
      FROM parcel_lines pl
      ORDER BY
        CASE WHEN pl.wave_status IN ('IN_PROGRESS', 'EXCEPTION', 'ASSIGNED', 'PLANNED') THEN 0 ELSE 1 END,
        pl.bin_code ASC,
        pl.line_id ASC
      LIMIT 1
    ),
    coalesce((
      SELECT jsonb_agg(
        jsonb_build_object(
          'lineId', pl.line_id,
          'waveId', pl.wave_id,
          'waveCode', pl.wave_code,
          'waveStatus', pl.wave_status,
          'exceptionId', pl.exception_id,
          'binCode', pl.bin_code,
          'sku', pl.sku,
          'allocatedQty', pl.allocated_qty,
          'pickedQty', pl.picked_qty,
          'remainingQty', pl.remaining_qty
        )
        ORDER BY pl.bin_code ASC, pl.line_id ASC
      )
      FROM parcel_lines pl
      WHERE pl.exception_id IS NOT NULL
    ), '[]'::jsonb),
    coalesce((
      SELECT jsonb_agg(
        jsonb_build_object(
          'lineId', pl.line_id,
          'waveId', pl.wave_id,
          'waveCode', pl.wave_code,
          'waveStatus', pl.wave_status,
          'binCode', pl.bin_code,
          'sku', pl.sku,
          'allocatedQty', pl.allocated_qty,
          'pickedQty', pl.picked_qty,
          'remainingQty', pl.remaining_qty
        )
        ORDER BY pl.bin_code ASC, pl.line_id ASC
      )
      FROM parcel_lines pl
      WHERE pl.exception_id IS NULL
        AND pl.remaining_qty > 0
        AND pl.wave_status IN ('PLANNED', 'ASSIGNED', 'IN_PROGRESS', 'EXCEPTION')
    ), '[]'::jsonb)
  INTO
    v_active_wave_id,
    v_active_wave_code,
    v_active_wave_status,
    v_shortage_lines,
    v_unblocked_lines;

  RETURN jsonb_build_object(
    'eligible', true,
    'fulfillmentStatus', v_status,
    'fulfillmentVersion', v_version,
    'activeWaveId', v_active_wave_id,
    'activeWaveCode', v_active_wave_code,
    'activeWaveStatus', v_active_wave_status,
    'shortageLines', v_shortage_lines,
    'unblockedPickLines', v_unblocked_lines,
    'allRemainingBlockedByShortage', (jsonb_array_length(v_shortage_lines) > 0 AND jsonb_array_length(v_unblocked_lines) = 0)
  );
END $$;

-- 4. H1: Recreate orca_sla_risk_export with run timeline fields (run_key, run_state, published_at, record_type)
--        preserving empty valid runs and FAILED runs so offline replay matches GET visibility exactly.
DROP FUNCTION IF EXISTS public.orca_sla_risk_export(uuid, timestamptz, timestamptz, timestamptz, integer, text);

CREATE FUNCTION public.orca_sla_risk_export(
  p_warehouse_id uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_watermark timestamptz,
  p_lag_hours integer,
  p_hmac_key text
) RETURNS TABLE (
  warehouse_key text,
  warehouse_time_zone text,
  run_key text,
  run_state text,
  published_at timestamptz,
  record_type text,
  parent_group_key text,
  parcel_key text,
  as_of timestamptz,
  deadline_at timestamptz,
  stage text,
  order_kind text,
  feature_version text,
  features jsonb,
  missing_mask jsonb,
  exclusion_code text,
  label_status text,
  label smallint,
  label_reason text,
  outcome_available_at timestamptz,
  handed_over_at timestamptz,
  cancelled_at timestamptz
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT pg_has_role(session_user, 'orca_sla_risk_exporter', 'MEMBER')
    OR session_user IN ('app_user', 'orca_app', 'orca_worker_app')
    OR EXISTS (
      SELECT 1 FROM pg_roles r
      WHERE r.rolname = session_user AND (r.rolsuper OR r.rolbypassrls)
    ) THEN
    RAISE EXCEPTION 'Dedicated non-privileged orca_sla_risk_exporter membership is required' USING ERRCODE = '42501';
  END IF;
  IF p_warehouse_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.fulfillment_sla_risk_export_warehouses ew WHERE ew.warehouse_id = p_warehouse_id
  ) THEN
    RAISE EXCEPTION 'Warehouse is not on the approved offline export allowlist' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_watermark IS NULL OR p_to <= p_from OR (p_to - p_from) > interval '90 days' THEN
    RAISE EXCEPTION 'Export window must be positive and at most 90 days' USING ERRCODE = '23514';
  END IF;
  IF p_lag_hours IS NULL OR p_lag_hours NOT BETWEEN 24 AND 168 OR length(coalesce(p_hmac_key, '')) < 16 THEN
    RAISE EXCEPTION 'Export requires lag >= 24h and HMAC secret >= 16 chars' USING ERRCODE = '23514';
  END IF;

  RETURN QUERY
  WITH cancel_events AS (
    SELECT
      osh.tenant_id,
      osh.order_id,
      min(osh.changed_at) FILTER (WHERE osh.to_status = 'CANCELLED' AND osh.changed_at <= p_watermark) AS effective_cancelled_at
    FROM public.order_status_history osh
    GROUP BY osh.tenant_id, osh.order_id
  ),
  runs_in_window AS (
    SELECT
      r.id AS run_id,
      r.warehouse_id,
      w.time_zone AS warehouse_time_zone,
      r.state::text AS run_state,
      r.as_of,
      coalesce(r.completed_at, r.updated_at, r.as_of) AS run_published_at,
      r.feature_version AS run_feature_version,
      r.error_code AS run_error_code
    FROM public.fulfillment_sla_risk_runs r
    JOIN public.warehouses w ON w.id = r.warehouse_id
    WHERE r.warehouse_id = p_warehouse_id
      AND r.state IN ('COMPLETE', 'FAILED')
      AND r.as_of >= p_from
      AND r.as_of < p_to
      AND coalesce(r.completed_at, r.updated_at, r.as_of) <= p_watermark
  ),
  evidence AS (
    SELECT
      rw.run_id,
      rw.warehouse_id,
      rw.warehouse_time_zone,
      rw.run_state,
      rw.as_of,
      rw.run_published_at,
      rw.run_feature_version,
      rw.run_error_code,
      obs.fulfillment_order_id,
      f.tenant_id,
      f.parent_order_id,
      obs.deadline_at,
      obs.stage,
      obs.order_kind,
      coalesce(obs.feature_version, rw.run_feature_version) AS eff_feature_version,
      obs.features,
      obs.missing_mask,
      obs.exclusion_code,
      f.created_at AS parcel_created_at,
      CASE WHEN f.handed_over_at IS NOT NULL AND f.handed_over_at <= p_watermark THEN f.handed_over_at ELSE NULL END AS obs_handed_over_at,
      ce.effective_cancelled_at AS obs_cancelled_at,
      CASE WHEN obs.deadline_at IS NOT NULL THEN obs.deadline_at + make_interval(hours => p_lag_hours) ELSE NULL END AS maturity_at
    FROM runs_in_window rw
    LEFT JOIN public.fulfillment_sla_risk_observations obs
      ON obs.run_id = rw.run_id
     AND obs.warehouse_id = rw.warehouse_id
     AND rw.run_state = 'COMPLETE'
    LEFT JOIN public.fulfillment_orders f
      ON f.id = obs.fulfillment_order_id
     AND f.tenant_id = obs.tenant_id
     AND f.warehouse_id = obs.warehouse_id
    LEFT JOIN cancel_events ce
      ON ce.tenant_id = f.tenant_id
     AND ce.order_id = f.parent_order_id
  ),
  labeled AS (
    SELECT
      e.*,
      CASE
        WHEN e.fulfillment_order_id IS NULL THEN 'RUN_MARKER'
        ELSE 'OBSERVATION'
      END AS computed_record_type,
      CASE
        WHEN e.fulfillment_order_id IS NULL THEN 'RUN_MARKER'
        WHEN e.deadline_at IS NULL THEN 'INVALID'
        WHEN e.maturity_at > p_watermark THEN 'CENSORED'
        WHEN e.obs_handed_over_at IS NOT NULL AND (e.obs_handed_over_at < e.parcel_created_at OR e.obs_handed_over_at < e.as_of) THEN 'INVALID'
        WHEN e.obs_handed_over_at IS NOT NULL AND e.obs_cancelled_at IS NOT NULL AND e.obs_cancelled_at <= e.obs_handed_over_at THEN 'INVALID'
        WHEN e.obs_handed_over_at IS NOT NULL THEN 'FINALIZED'
        WHEN e.obs_cancelled_at IS NOT NULL AND e.obs_cancelled_at <= e.deadline_at THEN 'COMPETING_OUTCOME'
        ELSE 'FINALIZED'
      END AS computed_status,
      CASE
        WHEN e.fulfillment_order_id IS NULL THEN NULL::smallint
        WHEN e.deadline_at IS NULL OR e.maturity_at > p_watermark THEN NULL::smallint
        WHEN e.obs_handed_over_at IS NOT NULL AND (e.obs_handed_over_at < e.parcel_created_at OR e.obs_handed_over_at < e.as_of OR (e.obs_cancelled_at IS NOT NULL AND e.obs_cancelled_at <= e.obs_handed_over_at)) THEN NULL::smallint
        WHEN e.obs_handed_over_at IS NOT NULL AND e.obs_handed_over_at <= e.deadline_at THEN 0::smallint
        WHEN e.obs_handed_over_at IS NOT NULL AND e.obs_handed_over_at > e.deadline_at THEN 1::smallint
        WHEN e.obs_cancelled_at IS NOT NULL AND e.obs_cancelled_at <= e.deadline_at THEN NULL::smallint
        ELSE 1::smallint
      END AS computed_label,
      CASE
        WHEN e.fulfillment_order_id IS NULL THEN
          CASE WHEN e.run_state = 'FAILED' THEN coalesce(e.run_error_code, 'RUN_FAILED') ELSE 'EMPTY_RUN' END
        WHEN e.deadline_at IS NULL THEN 'MISSING_DEADLINE'
        WHEN e.maturity_at > p_watermark THEN 'WATERMARK_NOT_REACHED'
        WHEN e.obs_handed_over_at IS NOT NULL AND (e.obs_handed_over_at < e.parcel_created_at OR e.obs_handed_over_at < e.as_of) THEN 'INVALID_TIMESTAMP_ORDER'
        WHEN e.obs_handed_over_at IS NOT NULL AND e.obs_cancelled_at IS NOT NULL AND e.obs_cancelled_at <= e.obs_handed_over_at THEN 'CONFLICTING_HANDOVER_AND_CANCEL'
        WHEN e.obs_handed_over_at IS NOT NULL AND e.obs_handed_over_at <= e.deadline_at THEN 'ON_TIME_HANDOVER'
        WHEN e.obs_handed_over_at IS NOT NULL AND e.obs_handed_over_at > e.deadline_at THEN 'LATE_HANDOVER'
        WHEN e.obs_cancelled_at IS NOT NULL AND e.obs_cancelled_at <= e.deadline_at THEN 'CANCELLED_BEFORE_DEADLINE'
        ELSE 'MISSED_RECORDED_HANDOVER_BY_DEADLINE'
      END AS computed_reason
    FROM evidence e
  )
  SELECT
    public.orca_sla_risk_hmac_sha256(p_hmac_key, 'wh:' || l.warehouse_id::text) AS warehouse_key,
    l.warehouse_time_zone,
    public.orca_sla_risk_hmac_sha256(p_hmac_key, 'run:' || l.run_id::text) AS run_key,
    l.run_state,
    l.run_published_at AS published_at,
    l.computed_record_type AS record_type,
    CASE
      WHEN l.fulfillment_order_id IS NULL THEN ''
      ELSE public.orca_sla_risk_hmac_sha256(p_hmac_key, 'parent:' || l.tenant_id::text || ':' || l.parent_order_id::text)
    END AS parent_group_key,
    CASE
      WHEN l.fulfillment_order_id IS NULL THEN ''
      ELSE public.orca_sla_risk_hmac_sha256(p_hmac_key, 'parcel:' || l.fulfillment_order_id::text)
    END AS parcel_key,
    l.as_of,
    l.deadline_at,
    coalesce(l.stage, '') AS stage,
    coalesce(l.order_kind, '') AS order_kind,
    l.eff_feature_version AS feature_version,
    coalesce(l.features, '{}'::jsonb) AS features,
    coalesce(l.missing_mask, '{}'::jsonb) AS missing_mask,
    l.exclusion_code,
    l.computed_status AS label_status,
    l.computed_label AS label,
    l.computed_reason AS label_reason,
    CASE
      WHEN l.computed_status = 'FINALIZED' THEN greatest(l.maturity_at, coalesce(l.obs_handed_over_at, l.maturity_at))
      WHEN l.computed_status = 'COMPETING_OUTCOME' THEN l.maturity_at
      ELSE NULL
    END AS outcome_available_at,
    CASE
      WHEN l.computed_status IN ('FINALIZED', 'COMPETING_OUTCOME') THEN l.obs_handed_over_at
      ELSE NULL
    END AS handed_over_at,
    CASE
      WHEN l.computed_status IN ('FINALIZED', 'COMPETING_OUTCOME') THEN l.obs_cancelled_at
      ELSE NULL
    END AS cancelled_at
  FROM labeled l
  ORDER BY l.as_of ASC, l.run_id ASC, l.fulfillment_order_id ASC NULLS FIRST;
END $$;

-- 5. H2: Export lineage manifest function binding warehouseId, warehouseKey, and warehouseTimeZone.
CREATE OR REPLACE FUNCTION public.orca_sla_risk_export_manifest(
  p_warehouse_id uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_watermark timestamptz,
  p_lag_hours integer,
  p_hmac_key text
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_tz text;
BEGIN
  IF NOT pg_has_role(session_user, 'orca_sla_risk_exporter', 'MEMBER')
    OR session_user IN ('app_user', 'orca_app', 'orca_worker_app')
    OR EXISTS (
      SELECT 1 FROM pg_roles r
      WHERE r.rolname = session_user AND (r.rolsuper OR r.rolbypassrls)
    ) THEN
    RAISE EXCEPTION 'Dedicated non-privileged orca_sla_risk_exporter membership is required' USING ERRCODE = '42501';
  END IF;
  IF p_warehouse_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.fulfillment_sla_risk_export_warehouses ew WHERE ew.warehouse_id = p_warehouse_id
  ) THEN
    RAISE EXCEPTION 'Warehouse is not on the approved offline export allowlist' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_watermark IS NULL OR p_to <= p_from OR (p_to - p_from) > interval '90 days' THEN
    RAISE EXCEPTION 'Export window must be positive and at most 90 days' USING ERRCODE = '23514';
  END IF;
  IF p_lag_hours IS NULL OR p_lag_hours NOT BETWEEN 24 AND 168 OR length(coalesce(p_hmac_key, '')) < 16 THEN
    RAISE EXCEPTION 'Export requires lag >= 24h and HMAC secret >= 16 chars' USING ERRCODE = '23514';
  END IF;

  SELECT w.time_zone INTO v_tz
  FROM public.warehouses w
  WHERE w.id = p_warehouse_id AND w.deleted_at IS NULL;

  IF v_tz IS NULL THEN
    RAISE EXCEPTION 'Warehouse unavailable' USING ERRCODE = '42501';
  END IF;

  RETURN jsonb_build_object(
    'schemaVersion', '1.0',
    'warehouseId', p_warehouse_id,
    'warehouseKey', public.orca_sla_risk_hmac_sha256(p_hmac_key, 'wh:' || p_warehouse_id::text),
    'warehouseTimeZone', v_tz,
    'fromTs', to_char(p_from AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'toTs', to_char(p_to AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'watermarkTs', to_char(p_watermark AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'lagHours', p_lag_hours
  );
END $$;

-- 6. M5: Filter UC-104 SLA exceptions by warehouse and reason BEFORE LIMIT / cursor pagination,
-- while preserving the 3-argument signature for backward compatibility and existing tests.
CREATE OR REPLACE FUNCTION public.orca_sla_exceptions(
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
  can_retry_label boolean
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
    (SELECT s.tracking_number FROM public.shipments s WHERE e.aggregate_type = 'shipment' AND s.id = e.aggregate_id),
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
        SELECT 1 FROM public.shipments s
        WHERE s.id = e.aggregate_id
          AND s.tenant_id = e.tenant_id
          AND s.warehouse_id = e.warehouse_id
          AND s.active
          AND s.booking_state = 'CONFIRMED'
          AND s.label_url IS NULL
          AND s.label_retry_count >= 5
      )
      ELSE false
    END
  FROM public.operational_exceptions e
  JOIN public.warehouses w ON w.id = e.warehouse_id
  WHERE e.reason_code IN ('SLA.HANDOVER_OVERDUE', 'SLA.TRACKING_STALLED', 'DISPATCH.LABEL_RETRIES_EXHAUSTED')
    AND public.orca_warehouse_allowed(e.warehouse_id)
    AND (NOT p_open_only OR e.status IN ('OPEN', 'ASSIGNED'))
    AND (p_before IS NULL OR e.created_at < p_before)
    AND (p_warehouse_id IS NULL OR e.warehouse_id = p_warehouse_id)
    AND (p_reason_code IS NULL OR e.reason_code = p_reason_code)
  ORDER BY e.created_at DESC, e.id DESC
  LIMIT p_limit;
END $$;

CREATE OR REPLACE FUNCTION public.orca_sla_exceptions(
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
  can_retry_label boolean
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, public AS $$
  SELECT * FROM public.orca_sla_exceptions(p_open_only, p_limit, p_before, NULL::uuid, NULL::text);
$$;

-- 7. Narrow role-specific function grants.
REVOKE ALL ON FUNCTION
  public.orca_sla_risk_capture_and_claim(uuid, timestamptz, text, integer, integer, text, text, text, boolean, text),
  public.orca_sla_risk_read_latest(uuid, integer, integer, text, jsonb),
  public.orca_sla_risk_read_picking_targets(uuid, uuid),
  public.orca_sla_risk_export(uuid, timestamptz, timestamptz, timestamptz, integer, text),
  public.orca_sla_risk_export_manifest(uuid, timestamptz, timestamptz, timestamptz, integer, text),
  public.orca_sla_exceptions(boolean, integer, timestamptz),
  public.orca_sla_exceptions(boolean, integer, timestamptz, uuid, text)
FROM PUBLIC;

DO $$ DECLARE p text; BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'orca_worker_app') THEN
    GRANT EXECUTE ON FUNCTION
      public.orca_sla_risk_capture_and_claim(uuid, timestamptz, text, integer, integer, text, text, text, boolean, text)
    TO orca_worker_app;
  END IF;

  FOREACH p IN ARRAY ARRAY['app_user', 'orca_app'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = p) THEN
      EXECUTE format(
        'GRANT EXECUTE ON FUNCTION public.orca_sla_risk_read_latest(uuid, integer, integer, text, jsonb), public.orca_sla_risk_read_picking_targets(uuid, uuid), public.orca_sla_exceptions(boolean, integer, timestamptz), public.orca_sla_exceptions(boolean, integer, timestamptz, uuid, text) TO %I',
        p
      );
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'orca_sla_risk_exporter') THEN
    GRANT EXECUTE ON FUNCTION
      public.orca_sla_risk_export(uuid, timestamptz, timestamptz, timestamptz, integer, text),
      public.orca_sla_risk_export_manifest(uuid, timestamptz, timestamptz, timestamptz, integer, text)
    TO orca_sla_risk_exporter;
  END IF;
END $$;

COMMIT;

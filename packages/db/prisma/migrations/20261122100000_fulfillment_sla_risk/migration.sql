-- UC-166 (Report 3 UC-156): Fulfillment SLA Breach Risk projection, worker claim/epoch/finalize
-- protocol, manager read model (BR-21 calendar + live invalidation) and pseudonymized exporter.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 1. Tables (additive, isolated from transactional order/manifest tables)
CREATE TABLE public.fulfillment_sla_risk_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  warehouse_id uuid NOT NULL REFERENCES public.warehouses(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  bucket_utc timestamptz NOT NULL,
  as_of timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'CAPTURED' CHECK (state IN ('CAPTURED', 'COMPLETE', 'FAILED')),
  feature_version text NOT NULL CHECK (feature_version = 'v1'),
  model_version text,
  source text CHECK (source IS NULL OR source IN ('EMPIRICAL_DURATION', 'CALIBRATED_LOGISTIC', 'SHADOW_CAPTURE')),
  artifact_digest text CHECK (artifact_digest IS NULL OR artifact_digest ~ '^[a-f0-9]{64}$'),
  scoring_epoch integer NOT NULL DEFAULT 1 CHECK (scoring_epoch >= 1),
  expected_count integer NOT NULL DEFAULT 0 CHECK (expected_count >= 0),
  scored_count integer NOT NULL DEFAULT 0 CHECK (scored_count >= 0),
  skipped_missing_calendar_count integer NOT NULL DEFAULT 0 CHECK (skipped_missing_calendar_count >= 0),
  skipped_unsupported_count integer NOT NULL DEFAULT 0 CHECK (skipped_unsupported_count >= 0),
  skipped_blocked_count integer NOT NULL DEFAULT 0 CHECK (skipped_blocked_count >= 0),
  skipped_insufficient_data_count integer NOT NULL DEFAULT 0 CHECK (skipped_insufficient_data_count >= 0),
  active_over_30d_count integer NOT NULL DEFAULT 0 CHECK (active_over_30d_count >= 0),
  completed_at timestamptz,
  lease_until timestamptz,
  lease_token uuid,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fulfillment_sla_risk_runs_warehouse_bucket_key UNIQUE (warehouse_id, bucket_utc),
  CONSTRAINT fulfillment_sla_risk_runs_id_warehouse_key UNIQUE (id, warehouse_id)
);

CREATE INDEX fulfillment_sla_risk_runs_warehouse_state_as_of_idx
  ON public.fulfillment_sla_risk_runs (warehouse_id, state, as_of DESC);

CREATE TABLE public.fulfillment_sla_risk_observations (
  run_id uuid NOT NULL,
  fulfillment_order_id uuid NOT NULL,
  warehouse_id uuid NOT NULL REFERENCES public.warehouses(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  fulfillment_version integer NOT NULL CHECK (fulfillment_version >= 1),
  fulfillment_status text NOT NULL,
  stage text NOT NULL CHECK (stage IN ('WAITING_PICK', 'PICKING', 'WAITING_PACK', 'WAITING_LABEL', 'WAITING_HANDOVER', 'UNSUPPORTED_STATUS')),
  order_kind text NOT NULL CHECK (order_kind IN ('SALES', 'WITHDRAWAL')),
  deadline_at timestamptz,
  calendar_fingerprint text NOT NULL CHECK (calendar_fingerprint ~ '^[a-f0-9]{64}$'),
  feature_version text NOT NULL CHECK (feature_version = 'v1'),
  features jsonb NOT NULL,
  missing_mask jsonb NOT NULL,
  exclusion_code text CHECK (exclusion_code IS NULL OR exclusion_code IN ('MISSING_CALENDAR', 'UNSUPPORTED_STATUS', 'PARENT_BLOCKED', 'INSUFFICIENT_DATA', 'OUT_OF_SCOPE')),
  scoring_epoch integer CHECK (scoring_epoch IS NULL OR scoring_epoch >= 1),
  source text CHECK (source IS NULL OR source IN ('EMPIRICAL_DURATION', 'CALIBRATED_LOGISTIC')),
  tier text CHECK (tier IS NULL OR tier IN ('HIGH', 'MEDIUM', 'LOW')),
  rank_score double precision CHECK (rank_score IS NULL OR (rank_score = rank_score AND rank_score > '-Infinity'::double precision AND rank_score < 'Infinity'::double precision)),
  probability double precision CHECK (probability IS NULL OR (probability = probability AND probability >= 0.0 AND probability <= 1.0)),
  reasons jsonb,
  recommendation_code text CHECK (recommendation_code IS NULL OR recommendation_code IN ('CHECK_PICK_SHORTAGE', 'CHECK_RESERVATION', 'CHECK_LABEL_VERIFICATION', 'CHECK_DISPATCH_FAILURE', 'REVIEW_PICK_BACKLOG', 'REVIEW_PACK_QUEUE', 'REVIEW_HANDOVER_QUEUE')),
  policy_version text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, fulfillment_order_id),
  FOREIGN KEY (run_id, warehouse_id) REFERENCES public.fulfillment_sla_risk_runs(id, warehouse_id) ON DELETE CASCADE ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id, fulfillment_order_id, warehouse_id) REFERENCES public.fulfillment_orders(tenant_id, id, warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX fulfillment_sla_risk_obs_rank_idx
  ON public.fulfillment_sla_risk_observations (run_id, tier, rank_score, deadline_at, fulfillment_order_id);

CREATE INDEX fulfillment_sla_risk_observations_warehouse_created_idx
  ON public.fulfillment_sla_risk_observations (warehouse_id, created_at);

CREATE INDEX fulfillment_sla_risk_observations_parcel_idx
  ON public.fulfillment_sla_risk_observations (fulfillment_order_id);

-- Admin-configured warehouse allowlist for offline exporter on replica/analytical DB.
CREATE TABLE public.fulfillment_sla_risk_export_warehouses (
  warehouse_id uuid PRIMARY KEY REFERENCES public.warehouses(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  enabled_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Immutability guards (enforce even against table owners)
CREATE FUNCTION public.orca_sla_risk_run_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.sla_risk_purge', true) = 'true' THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Direct deletion of SLA risk runs is prohibited' USING ERRCODE = '42501';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.warehouse_id IS DISTINCT FROM OLD.warehouse_id
    OR NEW.bucket_utc IS DISTINCT FROM OLD.bucket_utc
    OR NEW.as_of IS DISTINCT FROM OLD.as_of
    OR NEW.feature_version IS DISTINCT FROM OLD.feature_version
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'SLA risk run identity and snapshot timestamp are immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.state IN ('COMPLETE', 'FAILED') THEN
    RAISE EXCEPTION 'Finalized SLA risk run is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER fulfillment_sla_risk_runs_guard
  BEFORE UPDATE OR DELETE ON public.fulfillment_sla_risk_runs
  FOR EACH ROW EXECUTE FUNCTION public.orca_sla_risk_run_guard();

CREATE FUNCTION public.orca_sla_risk_observation_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE v_state text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.sla_risk_purge', true) = 'true' THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Direct deletion of SLA risk observations is prohibited' USING ERRCODE = '42501';
  END IF;

  SELECT r.state INTO v_state
  FROM public.fulfillment_sla_risk_runs r
  WHERE r.id = CASE WHEN TG_OP = 'INSERT' THEN NEW.run_id ELSE OLD.run_id END;

  IF v_state IN ('COMPLETE', 'FAILED') THEN
    RAISE EXCEPTION 'Observations of a finalized SLA risk run are immutable' USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.run_id IS DISTINCT FROM OLD.run_id
      OR NEW.fulfillment_order_id IS DISTINCT FROM OLD.fulfillment_order_id
      OR NEW.warehouse_id IS DISTINCT FROM OLD.warehouse_id
      OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
      OR NEW.fulfillment_version IS DISTINCT FROM OLD.fulfillment_version
      OR NEW.fulfillment_status IS DISTINCT FROM OLD.fulfillment_status
      OR NEW.stage IS DISTINCT FROM OLD.stage
      OR NEW.order_kind IS DISTINCT FROM OLD.order_kind
      OR NEW.deadline_at IS DISTINCT FROM OLD.deadline_at
      OR NEW.calendar_fingerprint IS DISTINCT FROM OLD.calendar_fingerprint
      OR NEW.feature_version IS DISTINCT FROM OLD.feature_version
      OR NEW.features IS DISTINCT FROM OLD.features
      OR NEW.missing_mask IS DISTINCT FROM OLD.missing_mask
      OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'Captured SLA risk observation snapshot fields are immutable' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER fulfillment_sla_risk_observations_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.fulfillment_sla_risk_observations
  FOR EACH ROW EXECUTE FUNCTION public.orca_sla_risk_observation_guard();

-- 3. RLS + Explicit privilege revocations
ALTER TABLE public.fulfillment_sla_risk_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fulfillment_sla_risk_runs FORCE ROW LEVEL SECURITY;
ALTER TABLE public.fulfillment_sla_risk_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fulfillment_sla_risk_observations FORCE ROW LEVEL SECURITY;
ALTER TABLE public.fulfillment_sla_risk_export_warehouses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fulfillment_sla_risk_export_warehouses FORCE ROW LEVEL SECURITY;

-- Restrictive deny-all guards: all access goes through vetted SECURITY DEFINER functions.
CREATE POLICY orca_read_guard ON public.fulfillment_sla_risk_runs AS RESTRICTIVE FOR ALL USING (false) WITH CHECK (false);
CREATE POLICY orca_read_guard ON public.fulfillment_sla_risk_observations AS RESTRICTIVE FOR ALL USING (false) WITH CHECK (false);
CREATE POLICY orca_read_guard ON public.fulfillment_sla_risk_export_warehouses AS RESTRICTIVE FOR ALL USING (false) WITH CHECK (false);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'orca_sla_risk_exporter') THEN
    CREATE ROLE orca_sla_risk_exporter NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
END $$;

REVOKE ALL ON public.fulfillment_sla_risk_runs, public.fulfillment_sla_risk_observations, public.fulfillment_sla_risk_export_warehouses FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['app_user', 'orca_app', 'orca_worker_app', 'orca_sla_risk_exporter'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON public.fulfillment_sla_risk_runs, public.fulfillment_sla_risk_observations, public.fulfillment_sla_risk_export_warehouses FROM %I', r);
    END IF;
  END LOOP;
END $$;

-- 4. System job allowlist extension
DO $$ DECLARE definition text; BEGIN
  IF to_regprocedure('public.orca_system_job_allowed_before_uc166(text,text,text)') IS NULL THEN
    definition := pg_get_functiondef('public.orca_system_job_allowed(text,text,text)'::regprocedure);
    definition := replace(definition, 'CREATE OR REPLACE FUNCTION public.orca_system_job_allowed(', 'CREATE FUNCTION public.orca_system_job_allowed_before_uc166(');
    definition := replace(definition, 'CREATE FUNCTION public.orca_system_job_allowed(', 'CREATE FUNCTION public.orca_system_job_allowed_before_uc166(');
    EXECUTE definition;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.orca_system_job_allowed(job text, resource text, operation text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT (job = 'fulfillment_sla_risk' AND resource = 'fulfillment_sla_risk' AND operation IN ('read', 'create', 'update'))
    OR public.orca_system_job_allowed_before_uc166(job, resource, operation);
$$;

-- 5. Pure helpers: calendar fingerprint, RFC 2104 HMAC-SHA256, worker context guard
CREATE FUNCTION public.orca_sla_risk_calendar_fingerprint(p_warehouse_id uuid, p_as_of timestamptz)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT encode(
    sha256(
      convert_to(
        jsonb_build_object(
          'timeZone', w.time_zone,
          'cutoffMinute', w.cutoff_minute,
          'workingDays', w.working_days,
          'closedDates', w.closed_dates,
          'blackouts', coalesce((
            SELECT jsonb_agg(
              jsonb_build_object(
                'startAt', to_char(b.start_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
                'endAt', to_char(b.end_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
              )
              ORDER BY b.start_at, b.end_at, b.id
            )
            FROM public.warehouse_blackouts b
            WHERE b.warehouse_id = w.id
              AND b.end_at >= p_as_of - interval '35 days'
          ), '[]'::jsonb)
        )::text,
        'UTF8'
      )
    ),
    'hex'
  )
  FROM public.warehouses w
  WHERE w.id = p_warehouse_id;
$$;

CREATE FUNCTION public.orca_sla_risk_hmac_sha256(p_key text, p_value text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public AS $$
DECLARE
  v_key bytea;
  v_ipad bytea := decode(repeat('36', 64), 'hex');
  v_opad bytea := decode(repeat('5c', 64), 'hex');
  v_i integer;
  v_kb integer;
BEGIN
  IF p_key IS NULL OR p_value IS NULL THEN
    RETURN NULL;
  END IF;
  v_key := convert_to(p_key, 'UTF8');
  IF octet_length(v_key) > 64 THEN
    v_key := sha256(v_key);
  END IF;
  WHILE octet_length(v_key) < 64 LOOP
    v_key := v_key || decode('00', 'hex');
  END LOOP;
  FOR v_i IN 0..63 LOOP
    v_kb := get_byte(v_key, v_i);
    v_ipad := set_byte(v_ipad, v_i, v_kb # 54);
    v_opad := set_byte(v_opad, v_i, v_kb # 92);
  END LOOP;
  RETURN encode(sha256(v_opad || sha256(v_ipad || convert_to(p_value, 'UTF8'))), 'hex');
END $$;

CREATE FUNCTION public.orca_sla_risk_worker_context(p_expected_job_id text, p_expected_operation text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT session_user = 'orca_worker_app'
    AND current_setting('app.actor_scope', true) = 'SYSTEM'
    AND current_setting('app.system_job', true) = 'fulfillment_sla_risk'
    AND current_setting('app.orca_action', true) = 'fulfillment_sla_risk.' || p_expected_operation
    AND public.orca_system_job_allowed('fulfillment_sla_risk', 'fulfillment_sla_risk', p_expected_operation)
    AND nullif(current_setting('app.seller_user', true), '') IS NULL
    AND nullif(current_setting('app.platform_user', true), '') IS NULL
    AND nullif(current_setting('app.current_tenant', true), '') IS NULL
    AND nullif(current_setting('app.warehouse', true), '') IS NULL
    AND nullif(current_setting('app.job_id', true), '') IS NOT NULL
    AND (p_expected_job_id IS NULL OR current_setting('app.job_id', true) = p_expected_job_id);
$$;

-- 6. Worker discovery (keyset pagination across active platform warehouses; fail-closed when pilot list is empty)
CREATE FUNCTION public.orca_sla_risk_discover_warehouses(
  p_after_id uuid,
  p_limit integer,
  p_pilot_warehouses uuid[],
  p_allow_all boolean DEFAULT false
) RETURNS TABLE (id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT public.orca_sla_risk_worker_context('sla-risk-discovery', 'read') THEN
    RAISE EXCEPTION 'Invalid fulfillment SLA risk discovery context' USING ERRCODE = '42501';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Invalid warehouse discovery limit' USING ERRCODE = '23514';
  END IF;
  RETURN QUERY
  SELECT w.id
  FROM public.warehouses w
  WHERE w.ownership_scope = 'PLATFORM'
    AND w.status = 'ACTIVE'
    AND w.deleted_at IS NULL
    AND (
      (coalesce(p_allow_all, false) AND (p_pilot_warehouses IS NULL OR cardinality(p_pilot_warehouses) = 0))
      OR (p_pilot_warehouses IS NOT NULL AND cardinality(p_pilot_warehouses) > 0 AND w.id = ANY(p_pilot_warehouses))
    )
    AND (p_after_id IS NULL OR w.id > p_after_id)
  ORDER BY w.id ASC
  LIMIT p_limit;
END $$;

-- 6b. Worker cross-bucket reclaim of lease-expired CAPTURED runs (preserves asOf/epoch/digest or retires overly-old runs)
CREATE FUNCTION public.orca_sla_risk_reclaim_expired_run(
  p_warehouse_id uuid,
  p_lease_seconds integer,
  p_max_serve_age_seconds integer
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now timestamptz := transaction_timestamp();
  v_run public.fulfillment_sla_risk_runs%ROWTYPE;
  v_lease_token uuid := gen_random_uuid();
  v_insufficient integer := 0;
BEGIN
  IF NOT public.orca_sla_risk_worker_context('sla-risk-reclaim', 'update') THEN
    RAISE EXCEPTION 'Invalid fulfillment SLA risk reclaim context' USING ERRCODE = '42501';
  END IF;
  IF p_warehouse_id IS NULL
    OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 10 AND 900
    OR p_max_serve_age_seconds IS NULL OR p_max_serve_age_seconds NOT BETWEEN 60 AND 86400 THEN
    RAISE EXCEPTION 'Invalid reclaim parameters' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_run
  FROM public.fulfillment_sla_risk_runs r
  WHERE r.warehouse_id = p_warehouse_id
    AND r.state = 'CAPTURED'
    AND (r.lease_until IS NULL OR r.lease_until <= v_now)
  ORDER BY r.as_of ASC, r.created_at ASC
  LIMIT 1
  FOR UPDATE SKIP LOCKED;

  IF v_run.id IS NULL THEN
    RETURN jsonb_build_object('claimed', false, 'retired', false, 'reason', 'NONE_EXPIRED');
  END IF;

  IF v_now - v_run.as_of > make_interval(secs => p_max_serve_age_seconds) THEN
    IF v_run.source IS NULL OR v_run.source = 'SHADOW_CAPTURE' THEN
      SELECT count(*) FILTER (WHERE exclusion_code IS NULL)::integer
      INTO v_insufficient
      FROM public.fulfillment_sla_risk_observations
      WHERE run_id = v_run.id AND warehouse_id = p_warehouse_id;

      UPDATE public.fulfillment_sla_risk_runs
      SET state = 'COMPLETE',
          scored_count = 0,
          skipped_insufficient_data_count = v_insufficient,
          completed_at = v_now,
          lease_token = NULL,
          lease_until = NULL,
          updated_at = v_now
      WHERE id = v_run.id;

      RETURN jsonb_build_object(
        'claimed', false,
        'retired', true,
        'reason', 'SHADOW_FINALIZED_ON_RECLAIM',
        'runId', v_run.id,
        'state', 'COMPLETE'
      );
    END IF;

    UPDATE public.fulfillment_sla_risk_runs
    SET state = 'FAILED',
        error_code = 'RUN_EXPIRED_BEFORE_COMPLETION',
        completed_at = v_now,
        lease_token = NULL,
        lease_until = NULL,
        updated_at = v_now
    WHERE id = v_run.id;

    RETURN jsonb_build_object(
      'claimed', false,
      'retired', true,
      'reason', 'EXPIRED_ABANDONED_RUN',
      'runId', v_run.id,
      'state', 'FAILED'
    );
  END IF;

  UPDATE public.fulfillment_sla_risk_runs
  SET lease_token = v_lease_token,
      lease_until = v_now + make_interval(secs => p_lease_seconds),
      updated_at = v_now
  WHERE id = v_run.id;

  RETURN jsonb_build_object(
    'claimed', true,
    'retired', false,
    'reusedSnapshot', true,
    'runId', v_run.id,
    'warehouseId', v_run.warehouse_id,
    'bucketUtc', to_char(v_run.bucket_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'asOf', to_char(v_run.as_of AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'scoringEpoch', v_run.scoring_epoch,
    'source', v_run.source,
    'modelVersion', v_run.model_version,
    'artifactDigest', v_run.artifact_digest,
    'leaseToken', v_lease_token,
    'expectedCount', v_run.expected_count,
    'activeOver30dCount', v_run.active_over_30d_count
  );
END $$;

-- 7. Worker atomic single-statement MVCC snapshot capture + lease claim
CREATE FUNCTION public.orca_sla_risk_capture_and_claim(
  p_warehouse_id uuid,
  p_bucket_utc timestamptz,
  p_feature_version text,
  p_lease_seconds integer,
  p_max_active integer,
  p_source text,
  p_model_version text,
  p_artifact_digest text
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
BEGIN
  IF NOT public.orca_sla_risk_worker_context('sla-risk-capture', 'create') THEN
    RAISE EXCEPTION 'Invalid fulfillment SLA risk capture context' USING ERRCODE = '42501';
  END IF;
  IF p_warehouse_id IS NULL OR p_bucket_utc IS NULL OR p_feature_version IS DISTINCT FROM 'v1'
    OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 10 AND 900
    OR p_max_active IS NULL OR p_max_active NOT BETWEEN 1 AND 50000 THEN
    RAISE EXCEPTION 'Invalid capture parameters' USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.warehouses w
    WHERE w.id = p_warehouse_id AND w.ownership_scope = 'PLATFORM' AND w.status = 'ACTIVE' AND w.deleted_at IS NULL
  ) THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'WAREHOUSE_NOT_ELIGIBLE');
  END IF;

  INSERT INTO public.fulfillment_sla_risk_runs (
    id, warehouse_id, bucket_utc, as_of, state, feature_version,
    model_version, source, artifact_digest, scoring_epoch,
    lease_until, lease_token, created_at, updated_at
  )
  VALUES (
    gen_random_uuid(), p_warehouse_id, p_bucket_utc, v_now, 'CAPTURED', p_feature_version,
    p_model_version, p_source, p_artifact_digest, 1,
    v_now + make_interval(secs => p_lease_seconds), v_lease_token, v_now, v_now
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
    -- Reclaim expired CAPTURED run without re-snapshotting live tables.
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
      'leaseToken', v_lease_token,
      'expectedCount', v_run.expected_count,
      'activeOver30dCount', v_run.active_over_30d_count
    );
  END IF;

  -- Single SQL statement captures calendar, parcel status, items, lots, reservations, exceptions and shipments
  -- against one consistent MVCC snapshot even under READ COMMITTED (and worker also uses REPEATABLE READ).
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
         AND oe.status IN ('OPEN', 'ASSIGNED')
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
  lot_rows AS (
    SELECT
      p.id AS fulfillment_order_id,
      foi.id AS item_id,
      fil.id AS lot_row_id,
      fil.allocated_qty,
      fil.picked_qty,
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
      ) AS is_superseded
    FROM pre_deadline p
    JOIN public.fulfillment_order_items foi
      ON foi.fulfillment_order_id = p.id AND foi.tenant_id = p.tenant_id
    LEFT JOIN public.fulfillment_item_lots fil
      ON fil.tenant_id = foi.tenant_id
     AND fil.fulfillment_item_id = foi.id
     AND fil.warehouse_id = p_warehouse_id
     AND fil.product_id = foi.product_id
  ),
  lot_agg AS (
    SELECT
      lr.fulfillment_order_id,
      bool_or(
        lr.lot_row_id IS NULL
        OR (NOT lr.is_superseded AND (lr.allocated_qty <= 0 OR lr.picked_qty < 0 OR lr.picked_qty > lr.allocated_qty))
      ) AS lot_invalid,
      sum(CASE WHEN NOT lr.is_superseded THEN lr.allocated_qty ELSE 0 END)::integer AS total_allocated_qty,
      sum(CASE WHEN NOT lr.is_superseded THEN lr.picked_qty ELSE 0 END)::integer AS total_picked_qty,
      sum(CASE WHEN NOT lr.is_superseded THEN greatest(0, lr.allocated_qty - lr.picked_qty) ELSE 0 END)::integer AS remaining_pick_qty,
      bool_or(
        NOT lr.is_superseded
        AND (lr.allocated_qty - lr.picked_qty) > 0
        AND lr.usable_reserved_qty < (lr.allocated_qty - lr.picked_qty)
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
    'leaseToken', v_lease_token,
    'expectedCount', v_expected_count,
    'activeOver30dCount', v_over_30d
  );
END $$;

-- 8. Worker read unscored batch (max 200 rows)
CREATE FUNCTION public.orca_sla_risk_read_unscored_batch(
  p_run_id uuid,
  p_warehouse_id uuid,
  p_lease_token uuid,
  p_scoring_epoch integer,
  p_limit integer
) RETURNS TABLE (
  fulfillment_order_id uuid,
  stage text,
  order_kind text,
  features jsonb,
  missing_mask jsonb
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now timestamptz := transaction_timestamp();
BEGIN
  IF p_run_id IS NULL OR NOT public.orca_sla_risk_worker_context(p_run_id::text, 'read') THEN
    RAISE EXCEPTION 'Invalid fulfillment SLA risk batch read context' USING ERRCODE = '42501';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Invalid scoring batch limit' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.fulfillment_sla_risk_runs r
    WHERE r.id = p_run_id
      AND r.warehouse_id = p_warehouse_id
      AND r.state = 'CAPTURED'
      AND r.lease_token = p_lease_token
      AND r.scoring_epoch = p_scoring_epoch
      AND r.lease_until > v_now
  ) THEN
    RAISE EXCEPTION 'SLA_RISK_LEASE_LOST' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT o.fulfillment_order_id, o.stage, o.order_kind, o.features, o.missing_mask
  FROM public.fulfillment_sla_risk_observations o
  WHERE o.run_id = p_run_id
    AND o.warehouse_id = p_warehouse_id
    AND o.exclusion_code IS NULL
    AND (o.scoring_epoch IS DISTINCT FROM p_scoring_epoch OR o.tier IS NULL)
  ORDER BY o.fulfillment_order_id ASC
  LIMIT p_limit;
END $$;

-- 9. Worker write scores for active lease + epoch
CREATE FUNCTION public.orca_sla_risk_write_scores(
  p_run_id uuid,
  p_warehouse_id uuid,
  p_lease_token uuid,
  p_scoring_epoch integer,
  p_items jsonb
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now timestamptz := transaction_timestamp();
  v_run public.fulfillment_sla_risk_runs%ROWTYPE;
  v_updated integer := 0;
BEGIN
  IF p_run_id IS NULL OR NOT public.orca_sla_risk_worker_context(p_run_id::text, 'update') THEN
    RAISE EXCEPTION 'Invalid fulfillment SLA risk write context' USING ERRCODE = '42501';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) > 200 THEN
    RAISE EXCEPTION 'Invalid scoring items payload' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_run
  FROM public.fulfillment_sla_risk_runs r
  WHERE r.id = p_run_id
  FOR UPDATE;

  IF v_run.id IS NULL OR v_run.warehouse_id IS DISTINCT FROM p_warehouse_id
    OR v_run.state <> 'CAPTURED'
    OR v_run.lease_token IS DISTINCT FROM p_lease_token
    OR v_run.scoring_epoch IS DISTINCT FROM p_scoring_epoch
    OR v_run.lease_until IS NULL OR v_run.lease_until <= v_now THEN
    RAISE EXCEPTION 'SLA_RISK_LEASE_LOST' USING ERRCODE = '42501';
  END IF;

  WITH batch AS (
    SELECT
      (elem->>'fulfillmentOrderId')::uuid AS fulfillment_order_id,
      elem->>'outcome' AS outcome,
      elem->>'exclusionCode' AS exclusion_code,
      elem->>'source' AS source,
      elem->>'tier' AS tier,
      (elem->>'rankScore')::double precision AS rank_score,
      CASE WHEN elem ? 'probability' AND elem->'probability' <> 'null'::jsonb THEN (elem->>'probability')::double precision ELSE NULL END AS probability,
      elem->'reasons' AS reasons,
      elem->>'recommendationCode' AS recommendation_code,
      elem->>'policyVersion' AS policy_version
    FROM jsonb_array_elements(p_items) elem
  )
  UPDATE public.fulfillment_sla_risk_observations obs
  SET
    scoring_epoch = p_scoring_epoch,
    exclusion_code = CASE WHEN b.outcome = 'EXCLUDED' THEN b.exclusion_code ELSE NULL END,
    source = CASE WHEN b.outcome = 'SCORED' THEN b.source ELSE NULL END,
    tier = CASE WHEN b.outcome = 'SCORED' THEN b.tier ELSE NULL END,
    rank_score = CASE WHEN b.outcome = 'SCORED' THEN b.rank_score ELSE NULL END,
    probability = CASE WHEN b.outcome = 'SCORED' THEN b.probability ELSE NULL END,
    reasons = CASE WHEN b.outcome = 'SCORED' THEN b.reasons ELSE NULL END,
    recommendation_code = CASE WHEN b.outcome = 'SCORED' THEN b.recommendation_code ELSE NULL END,
    policy_version = CASE WHEN b.outcome = 'SCORED' THEN b.policy_version ELSE NULL END,
    updated_at = v_now
  FROM batch b
  WHERE obs.run_id = p_run_id
    AND obs.warehouse_id = p_warehouse_id
    AND obs.fulfillment_order_id = b.fulfillment_order_id
    AND obs.exclusion_code IS NULL;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated;
END $$;

-- 10. Worker atomic epoch reset (model fallback without mixing sources/epochs)
CREATE FUNCTION public.orca_sla_risk_reset_epoch(
  p_run_id uuid,
  p_warehouse_id uuid,
  p_lease_token uuid,
  p_new_source text,
  p_new_model_version text,
  p_new_artifact_digest text,
  p_lease_seconds integer
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now timestamptz := transaction_timestamp();
  v_run public.fulfillment_sla_risk_runs%ROWTYPE;
  v_new_token uuid := gen_random_uuid();
  v_new_epoch integer;
BEGIN
  IF p_run_id IS NULL OR NOT public.orca_sla_risk_worker_context(p_run_id::text, 'update') THEN
    RAISE EXCEPTION 'Invalid fulfillment SLA risk epoch reset context' USING ERRCODE = '42501';
  END IF;
  IF p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 10 AND 900 THEN
    RAISE EXCEPTION 'Invalid lease seconds' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_run
  FROM public.fulfillment_sla_risk_runs r
  WHERE r.id = p_run_id
  FOR UPDATE;

  IF v_run.id IS NULL OR v_run.warehouse_id IS DISTINCT FROM p_warehouse_id
    OR v_run.state <> 'CAPTURED'
    OR v_run.lease_token IS DISTINCT FROM p_lease_token
    OR v_run.lease_until IS NULL OR v_run.lease_until <= v_now THEN
    RAISE EXCEPTION 'SLA_RISK_LEASE_LOST' USING ERRCODE = '42501';
  END IF;

  v_new_epoch := v_run.scoring_epoch + 1;

  UPDATE public.fulfillment_sla_risk_observations
  SET exclusion_code = NULL,
      scoring_epoch = NULL,
      source = NULL,
      tier = NULL,
      rank_score = NULL,
      probability = NULL,
      reasons = NULL,
      recommendation_code = NULL,
      policy_version = NULL,
      updated_at = v_now
  WHERE run_id = p_run_id
    AND warehouse_id = p_warehouse_id
    AND (exclusion_code IS NULL OR exclusion_code IN ('INSUFFICIENT_DATA', 'OUT_OF_SCOPE'));

  UPDATE public.fulfillment_sla_risk_runs
  SET scoring_epoch = v_new_epoch,
      lease_token = v_new_token,
      lease_until = v_now + make_interval(secs => p_lease_seconds),
      source = p_new_source,
      model_version = p_new_model_version,
      artifact_digest = p_new_artifact_digest,
      scored_count = 0,
      skipped_insufficient_data_count = 0,
      updated_at = v_now
  WHERE id = p_run_id;

  RETURN jsonb_build_object(
    'scoringEpoch', v_new_epoch,
    'leaseToken', v_new_token
  );
END $$;

-- 11. Worker finalize run (verify 100% coverage at active epoch or mark FAILED)
CREATE FUNCTION public.orca_sla_risk_finalize_run(
  p_run_id uuid,
  p_warehouse_id uuid,
  p_lease_token uuid,
  p_scoring_epoch integer,
  p_fail_error_code text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now timestamptz := transaction_timestamp();
  v_run public.fulfillment_sla_risk_runs%ROWTYPE;
  v_scored integer := 0;
  v_insufficient integer := 0;
  v_incomplete integer := 0;
BEGIN
  IF p_run_id IS NULL OR NOT public.orca_sla_risk_worker_context(p_run_id::text, 'update') THEN
    RAISE EXCEPTION 'Invalid fulfillment SLA risk finalize context' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_run
  FROM public.fulfillment_sla_risk_runs r
  WHERE r.id = p_run_id
  FOR UPDATE;

  IF v_run.id IS NULL OR v_run.warehouse_id IS DISTINCT FROM p_warehouse_id
    OR v_run.state <> 'CAPTURED'
    OR v_run.lease_token IS DISTINCT FROM p_lease_token
    OR v_run.scoring_epoch IS DISTINCT FROM p_scoring_epoch
    OR v_run.lease_until IS NULL OR v_run.lease_until <= v_now THEN
    RAISE EXCEPTION 'SLA_RISK_LEASE_LOST' USING ERRCODE = '42501';
  END IF;

  IF p_fail_error_code IS NOT NULL THEN
    UPDATE public.fulfillment_sla_risk_runs
    SET state = 'FAILED',
        error_code = p_fail_error_code,
        completed_at = v_now,
        lease_token = NULL,
        lease_until = NULL,
        updated_at = v_now
    WHERE id = p_run_id;

    RETURN jsonb_build_object('runId', p_run_id, 'state', 'FAILED', 'errorCode', p_fail_error_code);
  END IF;

  -- Shadow capture-only runs without a scoring source stay complete with zero scored rows.
  IF v_run.source IS NULL OR v_run.source = 'SHADOW_CAPTURE' THEN
    SELECT count(*) FILTER (WHERE exclusion_code IS NULL)::integer
    INTO v_insufficient
    FROM public.fulfillment_sla_risk_observations
    WHERE run_id = p_run_id AND warehouse_id = p_warehouse_id;

    UPDATE public.fulfillment_sla_risk_runs
    SET state = 'COMPLETE',
        scored_count = 0,
        skipped_insufficient_data_count = v_insufficient,
        completed_at = v_now,
        lease_token = NULL,
        lease_until = NULL,
        updated_at = v_now
    WHERE id = p_run_id;

    RETURN jsonb_build_object('runId', p_run_id, 'state', 'COMPLETE', 'scoredCount', 0, 'skippedInsufficientDataCount', v_insufficient);
  END IF;

  SELECT
    count(*) FILTER (WHERE exclusion_code IS NULL AND scoring_epoch = p_scoring_epoch AND tier IS NOT NULL AND rank_score IS NOT NULL AND source = v_run.source)::integer,
    count(*) FILTER (WHERE exclusion_code IN ('INSUFFICIENT_DATA', 'OUT_OF_SCOPE') AND scoring_epoch = p_scoring_epoch)::integer,
    count(*) FILTER (WHERE exclusion_code IS NULL AND (scoring_epoch IS DISTINCT FROM p_scoring_epoch OR tier IS NULL OR rank_score IS NULL OR source IS DISTINCT FROM v_run.source OR recommendation_code IS NULL))::integer
  INTO v_scored, v_insufficient, v_incomplete
  FROM public.fulfillment_sla_risk_observations
  WHERE run_id = p_run_id AND warehouse_id = p_warehouse_id;

  IF v_incomplete > 0 THEN
    RAISE EXCEPTION 'SLA_RISK_INCOMPLETE_SCORING' USING ERRCODE = '23514';
  END IF;

  UPDATE public.fulfillment_sla_risk_runs
  SET state = 'COMPLETE',
      scored_count = v_scored,
      skipped_insufficient_data_count = v_insufficient,
      completed_at = v_now,
      lease_token = NULL,
      lease_until = NULL,
      updated_at = v_now
  WHERE id = p_run_id;

  RETURN jsonb_build_object(
    'runId', p_run_id,
    'state', 'COMPLETE',
    'scoredCount', v_scored,
    'skippedInsufficientDataCount', v_insufficient
  );
END $$;

-- 12. Worker batch retention purge (deletes old runs + cascaded observations)
CREATE FUNCTION public.orca_sla_risk_purge_expired(
  p_retention_days integer,
  p_batch_limit integer
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now timestamptz := transaction_timestamp();
  v_deleted integer := 0;
BEGIN
  IF NOT public.orca_sla_risk_worker_context('sla-risk-retention', 'update') THEN
    RAISE EXCEPTION 'Invalid fulfillment SLA risk retention context' USING ERRCODE = '42501';
  END IF;
  IF p_retention_days IS NULL OR p_retention_days NOT BETWEEN 1 AND 3650
    OR p_batch_limit IS NULL OR p_batch_limit NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'Invalid retention purge arguments' USING ERRCODE = '23514';
  END IF;

  PERFORM set_config('app.sla_risk_purge', 'true', true);
  WITH doomed AS (
    SELECT r.id
    FROM public.fulfillment_sla_risk_runs r
    WHERE r.as_of < v_now - make_interval(days => p_retention_days)
      AND (r.state IN ('COMPLETE', 'FAILED') OR r.lease_until IS NULL OR r.lease_until < v_now - interval '1 hour')
    ORDER BY r.as_of ASC
    LIMIT p_batch_limit
  )
  DELETE FROM public.fulfillment_sla_risk_runs r
  USING doomed d
  WHERE r.id = d.id;

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END $$;

-- 13. API Manager read projection (checks live Manager assignment FIRST, rejoins live parcel/parent/calendar)
CREATE FUNCTION public.orca_sla_risk_read_latest(
  p_warehouse_id uuid,
  p_limit integer,
  p_ttl_seconds integer,
  p_mode text
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now timestamptz := transaction_timestamp();
  v_tz text;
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
  -- Always verify live Manager assignment + transaction context BEFORE mode/empty checks.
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
    OR p_mode NOT IN ('off', 'shadow', 'serve') THEN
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

  SELECT * INTO v_latest_run
  FROM public.fulfillment_sla_risk_runs r
  WHERE r.warehouse_id = p_warehouse_id
    AND r.state IN ('COMPLETE', 'FAILED')
  ORDER BY r.as_of DESC, r.created_at DESC
  LIMIT 1;

  SELECT * INTO v_complete_run
  FROM public.fulfillment_sla_risk_runs r
  WHERE r.warehouse_id = p_warehouse_id
    AND r.state = 'COMPLETE'
    AND r.source IN ('EMPIRICAL_DURATION', 'CALIBRATED_LOGISTIC')
  ORDER BY r.as_of DESC, r.created_at DESC
  LIMIT 1;

  IF v_complete_run.id IS NULL THEN
    IF v_latest_run.id IS NOT NULL AND v_latest_run.state = 'FAILED' THEN
      RETURN jsonb_build_object(
        'state', 'MODEL_UNAVAILABLE',
        'warehouseId', p_warehouse_id,
        'warehouseTimeZone', v_tz,
        'asOf', to_char(v_latest_run.as_of AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'validUntil', NULL,
        'source', v_latest_run.source,
        'modelVersion', v_latest_run.model_version,
        'coverage', NULL,
        'summary', NULL,
        'hasMore', false,
        'risks', '[]'::jsonb
      );
    END IF;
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

  IF v_now > v_valid_until THEN
    IF v_latest_run.id IS NOT NULL AND v_latest_run.state = 'FAILED' AND v_latest_run.as_of > v_complete_run.as_of THEN
      RETURN jsonb_build_object(
        'state', 'MODEL_UNAVAILABLE',
        'warehouseId', p_warehouse_id,
        'warehouseTimeZone', v_tz,
        'asOf', to_char(v_latest_run.as_of AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'validUntil', NULL,
        'source', v_latest_run.source,
        'modelVersion', v_latest_run.model_version,
        'coverage', v_coverage,
        'summary', NULL,
        'hasMore', false,
        'risks', '[]'::jsonb
      );
    END IF;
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
        jsonb_build_object(
          'fulfillmentOrderId', r.fulfillment_order_id,
          'orderCode', r.external_order_code,
          'parcelNo', r.sequence_no,
          'stage', r.stage,
          'deadlineAt', to_char(r.deadline_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          'tier', r.tier,
          'probability', r.probability,
          'reasons', coalesce(r.reasons, '[]'::jsonb),
          'recommendationCode', r.recommendation_code
        )
        ORDER BY
          CASE r.tier WHEN 'HIGH' THEN 3 WHEN 'MEDIUM' THEN 2 WHEN 'LOW' THEN 1 ELSE 0 END DESC,
          r.rank_score DESC,
          r.deadline_at ASC,
          r.fulfillment_order_id ASC
      )
      FROM top_rows r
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

-- 14. Offline exporter (strict allowlist + max 90 days + HMAC group pseudonymization + watermark-bounded evidence)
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
  evidence AS (
    SELECT
      obs.warehouse_id,
      w.time_zone AS warehouse_time_zone,
      f.tenant_id,
      f.parent_order_id,
      obs.fulfillment_order_id,
      r.as_of,
      obs.deadline_at,
      obs.stage,
      obs.order_kind,
      obs.feature_version,
      obs.features,
      obs.missing_mask,
      obs.exclusion_code,
      f.created_at AS parcel_created_at,
      CASE WHEN f.handed_over_at IS NOT NULL AND f.handed_over_at <= p_watermark THEN f.handed_over_at ELSE NULL END AS obs_handed_over_at,
      ce.effective_cancelled_at AS obs_cancelled_at,
      CASE WHEN obs.deadline_at IS NOT NULL THEN obs.deadline_at + make_interval(hours => p_lag_hours) ELSE NULL END AS maturity_at
    FROM public.fulfillment_sla_risk_runs r
    JOIN public.warehouses w ON w.id = r.warehouse_id
    JOIN public.fulfillment_sla_risk_observations obs ON obs.run_id = r.id AND obs.warehouse_id = r.warehouse_id
    JOIN public.fulfillment_orders f ON f.id = obs.fulfillment_order_id AND f.tenant_id = obs.tenant_id AND f.warehouse_id = obs.warehouse_id
    LEFT JOIN cancel_events ce ON ce.tenant_id = f.tenant_id AND ce.order_id = f.parent_order_id
    WHERE r.warehouse_id = p_warehouse_id
      AND r.state = 'COMPLETE'
      AND r.as_of >= p_from
      AND r.as_of < p_to
  ),
  labeled AS (
    SELECT
      e.*,
      CASE
        WHEN e.deadline_at IS NULL THEN 'INVALID'
        WHEN e.maturity_at > p_watermark THEN 'CENSORED'
        WHEN e.obs_handed_over_at IS NOT NULL AND (e.obs_handed_over_at < e.parcel_created_at OR e.obs_handed_over_at < e.as_of) THEN 'INVALID'
        WHEN e.obs_handed_over_at IS NOT NULL AND e.obs_cancelled_at IS NOT NULL AND e.obs_cancelled_at <= e.obs_handed_over_at THEN 'INVALID'
        WHEN e.obs_handed_over_at IS NOT NULL THEN 'FINALIZED'
        WHEN e.obs_cancelled_at IS NOT NULL AND e.obs_cancelled_at <= e.deadline_at THEN 'COMPETING_OUTCOME'
        ELSE 'FINALIZED'
      END AS computed_status,
      CASE
        WHEN e.deadline_at IS NULL OR e.maturity_at > p_watermark THEN NULL::smallint
        WHEN e.obs_handed_over_at IS NOT NULL AND (e.obs_handed_over_at < e.parcel_created_at OR e.obs_handed_over_at < e.as_of OR (e.obs_cancelled_at IS NOT NULL AND e.obs_cancelled_at <= e.obs_handed_over_at)) THEN NULL::smallint
        WHEN e.obs_handed_over_at IS NOT NULL AND e.obs_handed_over_at <= e.deadline_at THEN 0::smallint
        WHEN e.obs_handed_over_at IS NOT NULL AND e.obs_handed_over_at > e.deadline_at THEN 1::smallint
        WHEN e.obs_cancelled_at IS NOT NULL AND e.obs_cancelled_at <= e.deadline_at THEN NULL::smallint
        ELSE 1::smallint
      END AS computed_label,
      CASE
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
    public.orca_sla_risk_hmac_sha256(p_hmac_key, 'parent:' || l.tenant_id::text || ':' || l.parent_order_id::text) AS parent_group_key,
    public.orca_sla_risk_hmac_sha256(p_hmac_key, 'parcel:' || l.fulfillment_order_id::text) AS parcel_key,
    l.as_of,
    l.deadline_at,
    l.stage,
    l.order_kind,
    l.feature_version,
    l.features,
    l.missing_mask,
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
  ORDER BY l.as_of ASC, l.fulfillment_order_id ASC;
END $$;

-- 15. Function privileges (revoke PUBLIC, grant narrow role-specific EXECUTE)
REVOKE ALL ON FUNCTION
  public.orca_sla_risk_run_guard(),
  public.orca_sla_risk_observation_guard(),
  public.orca_sla_risk_calendar_fingerprint(uuid, timestamptz),
  public.orca_sla_risk_hmac_sha256(text, text),
  public.orca_sla_risk_worker_context(text, text),
  public.orca_sla_risk_discover_warehouses(uuid, integer, uuid[], boolean),
  public.orca_sla_risk_reclaim_expired_run(uuid, integer, integer),
  public.orca_sla_risk_capture_and_claim(uuid, timestamptz, text, integer, integer, text, text, text),
  public.orca_sla_risk_read_unscored_batch(uuid, uuid, uuid, integer, integer),
  public.orca_sla_risk_write_scores(uuid, uuid, uuid, integer, jsonb),
  public.orca_sla_risk_reset_epoch(uuid, uuid, uuid, text, text, text, integer),
  public.orca_sla_risk_finalize_run(uuid, uuid, uuid, integer, text),
  public.orca_sla_risk_purge_expired(integer, integer),
  public.orca_sla_risk_read_latest(uuid, integer, integer, text),
  public.orca_sla_risk_export(uuid, timestamptz, timestamptz, timestamptz, integer, text)
FROM PUBLIC;

DO $$ DECLARE p text; BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'orca_worker_app') THEN
    GRANT EXECUTE ON FUNCTION
      public.orca_sla_risk_discover_warehouses(uuid, integer, uuid[], boolean),
      public.orca_sla_risk_reclaim_expired_run(uuid, integer, integer),
      public.orca_sla_risk_capture_and_claim(uuid, timestamptz, text, integer, integer, text, text, text),
      public.orca_sla_risk_read_unscored_batch(uuid, uuid, uuid, integer, integer),
      public.orca_sla_risk_write_scores(uuid, uuid, uuid, integer, jsonb),
      public.orca_sla_risk_reset_epoch(uuid, uuid, uuid, text, text, text, integer),
      public.orca_sla_risk_finalize_run(uuid, uuid, uuid, integer, text),
      public.orca_sla_risk_purge_expired(integer, integer)
    TO orca_worker_app;
  END IF;

  FOREACH p IN ARRAY ARRAY['app_user', 'orca_app'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = p) THEN
      EXECUTE format(
        'GRANT EXECUTE ON FUNCTION public.orca_sla_risk_read_latest(uuid, integer, integer, text) TO %I',
        p
      );
    END IF;
  END LOOP;

  GRANT EXECUTE ON FUNCTION public.orca_sla_risk_export(uuid, timestamptz, timestamptz, timestamptz, integer, text)
    TO orca_sla_risk_exporter;
END $$;

COMMIT;

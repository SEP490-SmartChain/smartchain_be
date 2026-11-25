-- Synthetic fixtures only; UC-166 (Report 3 UC-156) fulfillment SLA breach risk projection & RLS tests.
BEGIN;

-- 1. Direct table access must stay revoked for PUBLIC, app_user, orca_app, orca_worker_app and exporter.
SELECT orca_test_assert(
  NOT has_table_privilege('app_user', 'public.fulfillment_sla_risk_runs', 'SELECT')
  AND NOT has_table_privilege('orca_app', 'public.fulfillment_sla_risk_runs', 'SELECT')
  AND NOT has_table_privilege('orca_worker_app', 'public.fulfillment_sla_risk_runs', 'SELECT')
  AND NOT has_table_privilege('app_user', 'public.fulfillment_sla_risk_observations', 'SELECT')
  AND NOT has_table_privilege('orca_app', 'public.fulfillment_sla_risk_observations', 'SELECT')
  AND NOT has_table_privilege('orca_worker_app', 'public.fulfillment_sla_risk_observations', 'SELECT')
  AND NOT has_table_privilege('orca_sla_risk_exporter', 'public.fulfillment_sla_risk_runs', 'SELECT')
  AND NOT has_table_privilege('orca_sla_risk_exporter', 'public.orders', 'SELECT'),
  'UC-166 direct table SELECT remains revoked across all application/worker/exporter roles'
);

SELECT orca_test_assert(
  has_function_privilege('app_user', 'public.orca_sla_risk_read_latest(uuid,integer,integer,text,jsonb)', 'EXECUTE')
  AND has_function_privilege('orca_app', 'public.orca_sla_risk_read_latest(uuid,integer,integer,text,jsonb)', 'EXECUTE')
  AND has_function_privilege('app_user', 'public.orca_sla_risk_read_picking_targets(uuid,uuid)', 'EXECUTE')
  AND has_function_privilege('orca_app', 'public.orca_sla_risk_read_picking_targets(uuid,uuid)', 'EXECUTE')
  AND NOT has_function_privilege('orca_worker_app', 'public.orca_sla_risk_read_picking_targets(uuid,uuid)', 'EXECUTE')
  AND NOT has_function_privilege('app_user', 'public.orca_sla_risk_capture_and_claim(uuid,timestamptz,text,integer,integer,text,text,text,boolean,text)', 'EXECUTE')
  AND NOT has_function_privilege('orca_app', 'public.orca_sla_risk_capture_and_claim(uuid,timestamptz,text,integer,integer,text,text,text,boolean,text)', 'EXECUTE')
  AND has_function_privilege('orca_worker_app', 'public.orca_sla_risk_discover_warehouses(uuid,integer,uuid[],boolean)', 'EXECUTE')
  AND has_function_privilege('orca_worker_app', 'public.orca_sla_risk_reclaim_expired_run(uuid,integer,integer)', 'EXECUTE')
  AND has_function_privilege('orca_worker_app', 'public.orca_sla_risk_capture_and_claim(uuid,timestamptz,text,integer,integer,text,text,text,boolean,text)', 'EXECUTE')
  AND has_function_privilege('orca_sla_risk_exporter', 'public.orca_sla_risk_export(uuid,timestamptz,timestamptz,timestamptz,integer,text)', 'EXECUTE')
  AND has_function_privilege('orca_sla_risk_exporter', 'public.orca_sla_risk_export_manifest(uuid,timestamptz,timestamptz,timestamptz,integer,text)', 'EXECUTE'),
  'UC-166 function EXECUTE grants separate API, worker and offline exporter principals'
);

-- 2. Prepare synthetic fixtures across two warehouses and two sellers with identical external_order_code,
-- split parent, missing calendar, blackout, weekend, DST, and cutoff boundaries.
-- Explicitly verify BR-21 calendar edge cases with fixed timestamps.
UPDATE warehouses
SET time_zone = 'America/New_York', cutoff_minute = 840, working_days = ARRAY[1,2,3,4,5], closed_dates = ARRAY[]::text[]
WHERE id = '00000400-0000-0000-0000-000000000002';

-- 2026-11-01 is US Fall-Back DST day (Sunday -> Monday 2026-11-02 is EST -05:00).
SELECT orca_test_assert(
  orca_sla_handover_deadline('00000400-0000-0000-0000-000000000002', '2026-10-30 15:00-04'::timestamptz) = '2026-11-02 14:00-05'::timestamptz,
  'UC-166 BR-21 deadline handles weekend plus DST offset transition'
);

-- Keep both warehouses open during initial synthetic order/parcel inserts so orca_allocation_warehouse_guard accepts them.
UPDATE warehouses
SET time_zone = 'Asia/Ho_Chi_Minh',
    cutoff_minute = 840,
    working_days = ARRAY[1,2,3,4,5,6,7],
    closed_dates = ARRAY[]::text[],
    operating_start_minute = 0,
    operating_end_minute = 1440
WHERE id IN ('00000400-0000-0000-0000-000000000001', '00000400-0000-0000-0000-000000000002');

-- Two sellers with identical external_order_code 'SAME-CODE-001'.
INSERT INTO orders (
  id, tenant_id, external_order_code, source_channel,
  recipient_name, recipient_phone, recipient_address, to_province_code, to_ward_code,
  declared_value, cod_amount, total_amount, shipping_fee_payer, customer_shipping_fee,
  status, kind, requested_warehouse_id, created_at, updated_at
) VALUES
  ('00006700-0000-4000-8000-000000000001', '00000100-0000-0000-0000-000000000001', 'SAME-CODE-001', 'MANUAL',
   'Synthetic Recipient 1', '0900000001', '123 Synthetic St', '79', '26734',
   100000, 0, 100000, 'SENDER', 0, 'ALLOCATED', 'SALES', NULL, now() - interval '2 hours', now()),
  ('00006700-0000-4000-8000-000000000002', '00000100-0000-0000-0000-000000000002', 'SAME-CODE-001', 'MANUAL',
   'Synthetic Recipient 2', '0900000002', '456 Synthetic St', '79', '26734',
   100000, 0, 100000, 'SENDER', 0, 'ALLOCATED', 'WITHDRAWAL', '00000400-0000-0000-0000-000000000001', now() - interval '2 hours', now()),
  ('00006700-0000-4000-8000-000000000003', '00000100-0000-0000-0000-000000000001', 'HELD-ORDER-003', 'MANUAL',
   'Synthetic Recipient 3', '0900000003', '789 Synthetic St', '79', '26734',
   100000, 0, 100000, 'SENDER', 0, 'ON_HOLD', 'SALES', NULL, now() - interval '2 hours', now())
ON CONFLICT (id) DO NOTHING;

-- Child parcels: parcel 1 (WH1 Seller A), parcel 2 (WH1 Seller B split parent part 1), parcel 3 (WH2 Seller B part 2 -> MISSING_CALENDAR),
-- parcel 4 (WH1 held parent -> PARENT_BLOCKED).
INSERT INTO fulfillment_orders (
  id, tenant_id, parent_order_id, warehouse_id, sequence_no,
  cod_amount, chargeable_weight_g, status, created_at, updated_at, version
) VALUES
  ('00006710-0000-4000-8000-000000000001', '00000100-0000-0000-0000-000000000001', '00006700-0000-4000-8000-000000000001',
   '00000400-0000-0000-0000-000000000001', 1, 0, 500, 'PICKING', now() - interval '2 hours', now(), 1),
  ('00006710-0000-4000-8000-000000000002', '00000100-0000-0000-0000-000000000002', '00006700-0000-4000-8000-000000000002',
   '00000400-0000-0000-0000-000000000001', 1, 0, 500, 'STOCK_RESERVED', now() - interval '2 hours', now(), 1),
  ('00006710-0000-4000-8000-000000000003', '00000100-0000-0000-0000-000000000002', '00006700-0000-4000-8000-000000000002',
   '00000400-0000-0000-0000-000000000002', 2, 0, 500, 'STOCK_RESERVED', now() - interval '2 hours', now(), 1),
  ('00006710-0000-4000-8000-000000000004', '00000100-0000-0000-0000-000000000001', '00006700-0000-4000-8000-000000000003',
   '00000400-0000-0000-0000-000000000001', 1, 0, 500, 'CREATED', now() - interval '2 hours', now(), 1)
ON CONFLICT (id) DO NOTHING;

-- Now configure post-insert calendars:
-- Keep WH1 non-overdue regardless of wall-clock time by marking today closed (so deadline is tomorrow 14:00+07).
UPDATE warehouses
SET closed_dates = ARRAY[to_char((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 'YYYY-MM-DD')]
WHERE id = '00000400-0000-0000-0000-000000000001';

-- Warehouse 2 keeps valid working_days but marks next 70 days closed -> BR-21 returns NULL deadline.
UPDATE warehouses
SET working_days = ARRAY[7],
    closed_dates = (
      SELECT array_agg(to_char((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date + d, 'YYYY-MM-DD'))
      FROM generate_series(0, 70) d
    )
WHERE id = '00000400-0000-0000-0000-000000000002';

SELECT orca_test_assert(
  orca_sla_handover_deadline('00000400-0000-0000-0000-000000000002', now()) IS NULL,
  'UC-166 BR-21 returns NULL when no working day exists within 60 days'
);

INSERT INTO fulfillment_order_items (id, tenant_id, fulfillment_order_id, product_id, qty, warehouse_id, updated_at)
VALUES
  ('00006720-0000-4000-8000-000000000001', '00000100-0000-0000-0000-000000000001', '00006710-0000-4000-8000-000000000001', '00000500-0000-0000-0000-000000000001', 2, '00000400-0000-0000-0000-000000000001', now()),
  ('00006720-0000-4000-8000-000000000002', '00000100-0000-0000-0000-000000000002', '00006710-0000-4000-8000-000000000002', '00000500-0000-0000-0000-000000000002', 3, '00000400-0000-0000-0000-000000000001', now())
ON CONFLICT (id) DO NOTHING;

-- Record outbox count before capture/publish so we verify zero business/outbox mutation.
CREATE TEMP TABLE _uc166_counts (outbox_before bigint, claim_json jsonb) ON COMMIT DROP;
GRANT SELECT, INSERT, UPDATE ON _uc166_counts TO orca_worker_app;
INSERT INTO _uc166_counts(outbox_before) VALUES ((SELECT count(*) FROM outbox_events));

-- 3. Wrong system job ('sla_monitor') cannot claim or discover SLA risk.
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope', 'SYSTEM', true),
       set_config('app.system_job', 'sla_monitor', true),
       set_config('app.job_id', 'sla-risk-discovery', true),
       set_config('app.orca_action', 'fulfillment_sla_risk.read', true),
       set_config('app.seller_user', '', true),
       set_config('app.platform_user', '', true),
       set_config('app.current_tenant', '', true),
       set_config('app.warehouse', '', true);
SELECT orca_test_error($q$SELECT * FROM orca_sla_risk_discover_warehouses(NULL, 10, NULL, false)$q$, '42501', 'UC-166 sla_monitor job cannot call SLA risk discovery');

-- 4. Correct worker job discovers warehouses (fail-closed when pilot list is empty) and captures WH1 & WH2.
SELECT set_config('app.system_job', 'fulfillment_sla_risk', true);
SELECT orca_test_assert((SELECT count(*) = 0 FROM orca_sla_risk_discover_warehouses(NULL, 10, NULL, false)), 'UC-166 empty pilot list returns zero warehouses unless p_allow_all is explicitly true');
SELECT orca_test_assert((SELECT count(*) = 0 FROM orca_sla_risk_discover_warehouses(NULL, 10, ARRAY[]::uuid[], false)), 'UC-166 empty pilot array returns zero warehouses');
SELECT orca_test_assert((SELECT count(*) >= 2 FROM orca_sla_risk_discover_warehouses(NULL, 10, NULL, true)), 'UC-166 explicit allow_all discovers all active platform warehouses');
SELECT orca_test_assert((SELECT count(*) = 1 FROM orca_sla_risk_discover_warehouses(NULL, 10, ARRAY['00000400-0000-0000-0000-000000000001'::uuid], false)), 'UC-166 worker discovers pilot warehouse');

SELECT set_config('app.job_id', 'sla-risk-capture', true),
       set_config('app.orca_action', 'fulfillment_sla_risk.create', true);

UPDATE _uc166_counts SET claim_json = orca_sla_risk_capture_and_claim(
  '00000400-0000-0000-0000-000000000001',
  date_trunc('minute', now()),
  'v1',
  120,
  5000,
  'EMPIRICAL_DURATION',
  'baseline-v1',
  repeat('a', 64),
  true,
  repeat('d', 64)
);

SELECT orca_test_assert((SELECT (claim_json->>'claimed')::boolean FROM _uc166_counts), 'UC-166 worker claims WH1 snapshot');
SELECT orca_test_assert((SELECT (claim_json->>'expectedCount')::integer >= 2 FROM _uc166_counts), 'UC-166 snapshot captures eligible pre-deadline parcels across both sellers');

-- Duplicate claim by competing replica while lease is active returns LEASE_ACTIVE.
SELECT orca_test_assert(
  (orca_sla_risk_capture_and_claim(
    '00000400-0000-0000-0000-000000000001',
    date_trunc('minute', now()),
    'v1', 120, 5000, 'EMPIRICAL_DURATION', 'baseline-v1', repeat('a', 64), true, repeat('d', 64)
  )->>'reason') = 'LEASE_ACTIVE',
  'UC-166 competing replica skips active lease for same bucket'
);

-- Read batch with wrong job_id is rejected; with run_id succeeds.
SELECT set_config('app.orca_action', 'fulfillment_sla_risk.read', true);
SELECT orca_test_error(
  format($q$SELECT * FROM orca_sla_risk_read_unscored_batch(%L::uuid, '00000400-0000-0000-0000-000000000001'::uuid, %L::uuid, 1, 200)$q$,
    (SELECT claim_json->>'runId' FROM _uc166_counts),
    (SELECT claim_json->>'leaseToken' FROM _uc166_counts)),
  '42501',
  'UC-166 batch read requires app.job_id = runId'
);

SELECT set_config('app.job_id', (SELECT claim_json->>'runId' FROM _uc166_counts), true);
SELECT orca_test_assert(
  (SELECT count(*) >= 2 FROM orca_sla_risk_read_unscored_batch(
    (SELECT (claim_json->>'runId')::uuid FROM _uc166_counts),
    '00000400-0000-0000-0000-000000000001'::uuid,
    (SELECT (claim_json->>'leaseToken')::uuid FROM _uc166_counts),
    1, 200
  )),
  'UC-166 worker reads unscored batch with matching run jobId and lease'
);

-- Epoch reset issues new lease token + epoch 2 and invalidates stale lease token.
SELECT set_config('app.orca_action', 'fulfillment_sla_risk.update', true);
DO $$
DECLARE
  v_run uuid := (SELECT (claim_json->>'runId')::uuid FROM _uc166_counts);
  v_old_tok uuid := (SELECT (claim_json->>'leaseToken')::uuid FROM _uc166_counts);
  v_reset jsonb;
  v_new_tok uuid;
  v_items jsonb;
BEGIN
  v_reset := public.orca_sla_risk_reset_epoch(v_run, '00000400-0000-0000-0000-000000000001', v_old_tok, 'EMPIRICAL_DURATION', 'baseline-v1', repeat('b', 64), 120, true, repeat('e', 64));
  v_new_tok := (v_reset->>'leaseToken')::uuid;
  PERFORM public.orca_test_assert((v_reset->>'scoringEpoch')::integer = 2, 'UC-166 epoch reset increments scoring_epoch to 2');

  BEGIN
    PERFORM public.orca_sla_risk_write_scores(v_run, '00000400-0000-0000-0000-000000000001', v_old_tok, 1, '[]'::jsonb);
    RAISE EXCEPTION 'FAIL: stale token should fail';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    RAISE NOTICE 'PASS: UC-166 stale lease token and epoch rejected after fallback reset';
  END;

  PERFORM set_config('app.orca_action', 'fulfillment_sla_risk.read', true);
  SELECT jsonb_agg(jsonb_build_object(
    'fulfillmentOrderId', b.fulfillment_order_id,
    'outcome', 'SCORED',
    'source', 'EMPIRICAL_DURATION',
    'tier', CASE WHEN b.fulfillment_order_id = '00006710-0000-4000-8000-000000000001'::uuid THEN 'HIGH' ELSE 'MEDIUM' END,
    'rankScore', CASE WHEN b.fulfillment_order_id = '00006710-0000-4000-8000-000000000001'::uuid THEN 120.5 ELSE 30.0 END,
    'probability', NULL,
    'reasons', jsonb_build_array(jsonb_build_object('code', 'SHORT_TIME_TO_CUTOFF', 'evidence', jsonb_build_object('minutesRemaining', 45, 'p50Minutes', 90, 'p80Minutes', 165))),
    'recommendationCode', CASE WHEN b.stage = 'PICKING' THEN 'REVIEW_PICK_BACKLOG' ELSE 'REVIEW_PICK_BACKLOG' END,
    'policyVersion', 'v1'
  )) INTO v_items
  FROM public.orca_sla_risk_read_unscored_batch(v_run, '00000400-0000-0000-0000-000000000001', v_new_tok, 2, 200) b;

  PERFORM set_config('app.orca_action', 'fulfillment_sla_risk.update', true);
  PERFORM public.orca_sla_risk_write_scores(v_run, '00000400-0000-0000-0000-000000000001', v_new_tok, 2, v_items);
  PERFORM public.orca_sla_risk_finalize_run(v_run, '00000400-0000-0000-0000-000000000001', v_new_tok, 2, NULL);
END $$;

-- Capture WH2 (has missing calendar parcel) to verify MISSING_CALENDAR exclusion + cross-bucket reclaim & retirement.
SELECT set_config('app.job_id', 'sla-risk-capture', true),
       set_config('app.orca_action', 'fulfillment_sla_risk.create', true);
SELECT orca_test_assert(
  (orca_sla_risk_capture_and_claim(
    '00000400-0000-0000-0000-000000000002',
    date_trunc('minute', now()) - interval '10 minutes',
    'v1', 120, 5000, 'EMPIRICAL_DURATION', 'baseline-v1', repeat('a', 64), false, NULL
  )->>'expectedCount')::integer = 0,
  'UC-166 parcel with NULL BR-21 deadline is excluded as MISSING_CALENDAR rather than LOW'
);
RESET SESSION AUTHORIZATION;

-- Simulate expired lease on WH2 run across bucket boundary: first reclaimable within max_serve_age, then retired when past max_serve_age.
UPDATE fulfillment_sla_risk_runs
SET lease_until = now() - interval '30 seconds'
WHERE warehouse_id = '00000400-0000-0000-0000-000000000002' AND state = 'CAPTURED';

SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope', 'SYSTEM', true),
       set_config('app.system_job', 'fulfillment_sla_risk', true),
       set_config('app.job_id', 'sla-risk-reclaim', true),
       set_config('app.orca_action', 'fulfillment_sla_risk.update', true),
       set_config('app.seller_user', '', true),
       set_config('app.platform_user', '', true),
       set_config('app.current_tenant', '', true),
       set_config('app.warehouse', '', true);
SELECT orca_test_assert(
  (orca_sla_risk_reclaim_expired_run('00000400-0000-0000-0000-000000000002', 120, 3600)->>'claimed')::boolean = true
  AND (orca_sla_risk_reclaim_expired_run('00000400-0000-0000-0000-000000000002', 120, 3600)->>'reason') = 'NONE_EXPIRED',
  'UC-166 cross-bucket reclaim claims expired CAPTURED run once while active lease blocks competing reclaim'
);
RESET SESSION AUTHORIZATION;

UPDATE fulfillment_sla_risk_runs
SET lease_until = now() - interval '30 seconds'
WHERE warehouse_id = '00000400-0000-0000-0000-000000000002' AND state = 'CAPTURED';
-- Simulate an overly-old abandoned run (> 60s max age via direct trigger-safe state check by inserting a backdated captured run).
INSERT INTO fulfillment_sla_risk_runs (
  id, warehouse_id, bucket_utc, as_of, state, feature_version, model_version, source, artifact_digest,
  scoring_epoch, lease_until, lease_token, created_at, updated_at
) VALUES (
  '00006799-0000-4000-8000-000000000009',
  '00000400-0000-0000-0000-000000000002',
  date_trunc('minute', now()) - interval '3 hours',
  now() - interval '3 hours',
  'CAPTURED', 'v1', 'baseline-v1', 'EMPIRICAL_DURATION', repeat('a', 64),
  1, now() - interval '2 hours', gen_random_uuid(), now() - interval '3 hours', now() - interval '3 hours'
);
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope', 'SYSTEM', true),
       set_config('app.system_job', 'fulfillment_sla_risk', true),
       set_config('app.job_id', 'sla-risk-reclaim', true),
       set_config('app.orca_action', 'fulfillment_sla_risk.update', true),
       set_config('app.seller_user', '', true),
       set_config('app.platform_user', '', true),
       set_config('app.current_tenant', '', true),
       set_config('app.warehouse', '', true);
SELECT orca_test_assert(
  (orca_sla_risk_reclaim_expired_run('00000400-0000-0000-0000-000000000002', 120, 3600)->>'reason') = 'EXPIRED_ABANDONED_RUN',
  'UC-166 overly-old abandoned CAPTURED run is retired as FAILED instead of staying stuck'
);
RESET SESSION AUTHORIZATION;

-- Verify business outbox unchanged and finalized run is immutable.
SELECT orca_test_assert((SELECT count(*) = (SELECT outbox_before FROM _uc166_counts) FROM outbox_events), 'UC-166 capture and publish produce zero outbox_events side effects');
SELECT orca_test_error(
  format($q$UPDATE fulfillment_sla_risk_runs SET state = 'CAPTURED' WHERE id = %L::uuid$q$, (SELECT claim_json->>'runId' FROM _uc166_counts)),
  '23514',
  'UC-166 finalized run is immutable even for owner'
);

-- 5. API role authorization matrix on orca_sla_risk_read_latest:
-- Ensure Warehouse Manager 0003 has active assignment (revoked in orca-invariants.sql fixture), then verify roles.
UPDATE platform_user_warehouses
SET revoked_at = NULL
WHERE platform_user_id = '00000300-0000-0000-0000-000000000003'
  AND warehouse_id = '00000400-0000-0000-0000-000000000001';

-- Assigned WAREHOUSE_MANAGER succeeds across both sellers; Staff/Admin/Ops/Accountant/Seller/unassigned Manager fail (42501).
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope', 'PLATFORM', true),
       set_config('app.platform_user', '00000300-0000-0000-0000-000000000003', true),
       set_config('app.seller_user', '', true),
       set_config('app.current_tenant', '', true),
       set_config('app.system_job', '', true),
       set_config('app.warehouse', '00000400-0000-0000-0000-000000000001', true),
       set_config('app.orca_action', 'execution.read', true);

-- H1: Serve read MUST reject empty approved releases, mismatched release digest, and unapproved shadow runs;
-- only matching (source, artifactDigest, releaseDecisionDigest) with approved_for_serve=true returns READY.
SELECT orca_test_assert(
  (orca_sla_risk_read_latest('00000400-0000-0000-0000-000000000001', 20, 600, 'serve', '[]'::jsonb)->>'state') = 'MODEL_UNAVAILABLE'
  AND (orca_sla_risk_read_latest(
        '00000400-0000-0000-0000-000000000001', 20, 600, 'serve',
        jsonb_build_array(jsonb_build_object('source', 'EMPIRICAL_DURATION', 'artifactDigest', repeat('b', 64), 'releaseDecisionDigest', repeat('f', 64)))
      )->>'state') = 'WARMING_UP',
  'UC-166 H1 blocks serve when approval list is empty or release decision digest does not match persisted provenance'
);

SELECT orca_test_assert(
  (orca_sla_risk_read_latest(
    '00000400-0000-0000-0000-000000000001', 1, 600, 'serve',
    jsonb_build_array(jsonb_build_object('source', 'EMPIRICAL_DURATION', 'artifactDigest', repeat('b', 64), 'releaseDecisionDigest', repeat('e', 64)))
  )->>'state') = 'READY'
  AND jsonb_array_length(orca_sla_risk_read_latest(
    '00000400-0000-0000-0000-000000000001', 1, 600, 'serve',
    jsonb_build_array(jsonb_build_object('source', 'EMPIRICAL_DURATION', 'artifactDigest', repeat('b', 64), 'releaseDecisionDigest', repeat('e', 64)))
  )->'risks') = 1
  AND (orca_sla_risk_read_latest(
    '00000400-0000-0000-0000-000000000001', 1, 600, 'serve',
    jsonb_build_array(jsonb_build_object('source', 'EMPIRICAL_DURATION', 'artifactDigest', repeat('b', 64), 'releaseDecisionDigest', repeat('e', 64)))
  )->'summary'->>'validTotal')::integer = 2
  AND (orca_sla_risk_read_latest(
    '00000400-0000-0000-0000-000000000001', 1, 600, 'serve',
    jsonb_build_array(jsonb_build_object('source', 'EMPIRICAL_DURATION', 'artifactDigest', repeat('b', 64), 'releaseDecisionDigest', repeat('e', 64)))
  )->'summary'->>'highCount')::integer = 1
  AND (orca_sla_risk_read_latest(
    '00000400-0000-0000-0000-000000000001', 1, 600, 'serve',
    jsonb_build_array(jsonb_build_object('source', 'EMPIRICAL_DURATION', 'artifactDigest', repeat('b', 64), 'releaseDecisionDigest', repeat('e', 64)))
  )->'summary'->>'topHighStage') = 'PICKING'
  AND (orca_sla_risk_read_latest(
    '00000400-0000-0000-0000-000000000001', 20, 600, 'serve',
    jsonb_build_array(jsonb_build_object('source', 'EMPIRICAL_DURATION', 'artifactDigest', repeat('b', 64), 'releaseDecisionDigest', repeat('e', 64)))
  )->>'state') = 'READY'
  AND jsonb_array_length(orca_sla_risk_read_latest(
    '00000400-0000-0000-0000-000000000001', 20, 600, 'serve',
    jsonb_build_array(jsonb_build_object('source', 'EMPIRICAL_DURATION', 'artifactDigest', repeat('b', 64), 'releaseDecisionDigest', repeat('e', 64)))
  )->'risks') = 2,
  'UC-166 assigned Warehouse Manager sees both sellers and accurate pre-LIMIT summary counts'
);

SELECT orca_test_assert(
  (orca_sla_risk_read_picking_targets('00000400-0000-0000-0000-000000000001', '00006710-0000-4000-8000-000000000001')->>'eligible')::boolean = true,
  'UC-166 assigned Warehouse Manager can read picking targets for active PICKING parcel'
);

-- Unassigned WH2 denied (42501) even when AI mode is off!
SELECT set_config('app.warehouse', '00000400-0000-0000-0000-000000000002', true);
SELECT orca_test_error(
  $q$SELECT orca_sla_risk_read_latest('00000400-0000-0000-0000-000000000002', 20, 600, 'off', '[]'::jsonb)$q$,
  '42501',
  'UC-166 unassigned warehouse returns 42501 even when mode is off'
);
SELECT orca_test_error(
  $q$SELECT orca_sla_risk_read_picking_targets('00000400-0000-0000-0000-000000000002', '00006710-0000-4000-8000-000000000001')$q$,
  '42501',
  'UC-166 picking targets denies unassigned warehouse'
);

-- Reset to WH1 and test Admin, Ops, Staff, Accountant -> all denied!
SELECT set_config('app.warehouse', '00000400-0000-0000-0000-000000000001', true);
SELECT set_config('app.platform_user', '00000300-0000-0000-0000-000000000001', true); -- ORCA_ADMIN
SELECT orca_test_error($q$SELECT orca_sla_risk_read_latest('00000400-0000-0000-0000-000000000001', 20, 600, 'serve', '[]'::jsonb)$q$, '42501', 'UC-166 ORCA_ADMIN denied');
SELECT set_config('app.platform_user', '00000300-0000-0000-0000-000000000002', true); -- OPS_DISPATCHER
SELECT orca_test_error($q$SELECT orca_sla_risk_read_latest('00000400-0000-0000-0000-000000000001', 20, 600, 'serve', '[]'::jsonb)$q$, '42501', 'UC-166 OPS_DISPATCHER denied');
SELECT set_config('app.platform_user', '00000300-0000-0000-0000-000000000004', true); -- WAREHOUSE_STAFF
SELECT orca_test_error($q$SELECT orca_sla_risk_read_latest('00000400-0000-0000-0000-000000000001', 20, 600, 'serve', '[]'::jsonb)$q$, '42501', 'UC-166 WAREHOUSE_STAFF denied');
SELECT orca_test_error($q$SELECT orca_sla_risk_read_picking_targets('00000400-0000-0000-0000-000000000001', '00006710-0000-4000-8000-000000000001')$q$, '42501', 'UC-166 WAREHOUSE_STAFF denied picking targets');
SELECT set_config('app.platform_user', '00000300-0000-0000-0000-000000000005', true); -- ORCA_ACCOUNTANT
SELECT orca_test_error($q$SELECT orca_sla_risk_read_latest('00000400-0000-0000-0000-000000000001', 20, 600, 'serve', '[]'::jsonb)$q$, '42501', 'UC-166 ORCA_ACCOUNTANT denied');
RESET SESSION AUTHORIZATION;

-- 6. Manager+Admin mixed-role union must NOT widen access to unassigned warehouse; inactive Manager denied; revoked assignment denied.
INSERT INTO platform_user_roles(id, platform_user_id, role_id, created_at, updated_at)
SELECT gen_random_uuid(), '00000300-0000-0000-0000-000000000003', id, now(), now() FROM roles WHERE code = 'ORCA_ADMIN'
ON CONFLICT DO NOTHING;

SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope', 'PLATFORM', true),
       set_config('app.platform_user', '00000300-0000-0000-0000-000000000003', true),
       set_config('app.seller_user', '', true),
       set_config('app.current_tenant', '', true),
       set_config('app.system_job', '', true),
       set_config('app.warehouse', '00000400-0000-0000-0000-000000000002', true),
       set_config('app.orca_action', 'execution.read', true);
SELECT orca_test_error($q$SELECT orca_sla_risk_read_latest('00000400-0000-0000-0000-000000000002', 20, 600, 'serve', '[]'::jsonb)$q$, '42501', 'UC-166 Manager+Admin does not widen scope to unassigned warehouse');
RESET SESSION AUTHORIZATION;

-- Locked/inactive Manager denied.
UPDATE platform_users SET status = 'LOCKED' WHERE id = '00000300-0000-0000-0000-000000000003';
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope', 'PLATFORM', true),
       set_config('app.platform_user', '00000300-0000-0000-0000-000000000003', true),
       set_config('app.seller_user', '', true),
       set_config('app.current_tenant', '', true),
       set_config('app.system_job', '', true),
       set_config('app.warehouse', '00000400-0000-0000-0000-000000000001', true),
       set_config('app.orca_action', 'execution.read', true);
SELECT orca_test_error($q$SELECT orca_sla_risk_read_latest('00000400-0000-0000-0000-000000000001', 20, 600, 'serve', '[]'::jsonb)$q$, '42501', 'UC-166 inactive Warehouse Manager denied');
RESET SESSION AUTHORIZATION;
UPDATE platform_users SET status = 'ACTIVE' WHERE id = '00000300-0000-0000-0000-000000000003';

-- 7. Live parcel change invalidates row immediately at GET.
UPDATE fulfillment_orders SET handed_over_at = now(), status = 'HANDED_OVER' WHERE id = '00006710-0000-4000-8000-000000000001';
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope', 'PLATFORM', true),
       set_config('app.platform_user', '00000300-0000-0000-0000-000000000003', true),
       set_config('app.seller_user', '', true),
       set_config('app.current_tenant', '', true),
       set_config('app.system_job', '', true),
       set_config('app.warehouse', '00000400-0000-0000-0000-000000000001', true),
       set_config('app.orca_action', 'execution.read', true);
SELECT orca_test_assert(
  (orca_sla_risk_read_latest(
    '00000400-0000-0000-0000-000000000001', 20, 600, 'serve',
    jsonb_build_array(jsonb_build_object('source', 'EMPIRICAL_DURATION', 'artifactDigest', repeat('b', 64), 'releaseDecisionDigest', repeat('e', 64)))
  )->'coverage'->>'invalidatedSinceAsOf')::integer = 1
  AND jsonb_array_length(orca_sla_risk_read_latest(
    '00000400-0000-0000-0000-000000000001', 20, 600, 'serve',
    jsonb_build_array(jsonb_build_object('source', 'EMPIRICAL_DURATION', 'artifactDigest', repeat('b', 64), 'releaseDecisionDigest', repeat('e', 64)))
  )->'risks') = 1,
  'UC-166 handed-over parcel is excluded before LIMIT and counted in invalidatedSinceAsOf'
);
RESET SESSION AUTHORIZATION;

SAVEPOINT sp_before_7b;

-- 7b. H1: Newer FAILED run blocks older approved run even inside TTL; newer unapproved shadow COMPLETE run is ignored.
INSERT INTO fulfillment_sla_risk_runs (
  id, warehouse_id, bucket_utc, as_of, state, feature_version,
  model_version, source, artifact_digest, approved_for_serve, release_decision_digest,
  scoring_epoch, expected_count, scored_count, completed_at, created_at, updated_at
) VALUES (
  '00006799-0000-4000-8000-000000000010',
  '00000400-0000-0000-0000-000000000001',
  date_trunc('minute', now()) + interval '1 minute',
  now() + interval '10 seconds',
  'COMPLETE', 'v1', 'shadow-v1', 'EMPIRICAL_DURATION', repeat('b', 64), false, NULL,
  1, 1, 1, now() + interval '10 seconds', now(), now()
);

SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope', 'PLATFORM', true),
       set_config('app.platform_user', '00000300-0000-0000-0000-000000000003', true),
       set_config('app.seller_user', '', true),
       set_config('app.current_tenant', '', true),
       set_config('app.system_job', '', true),
       set_config('app.warehouse', '00000400-0000-0000-0000-000000000001', true),
       set_config('app.orca_action', 'execution.read', true);
SELECT orca_test_assert(
  (orca_sla_risk_read_latest(
    '00000400-0000-0000-0000-000000000001', 20, 600, 'serve',
    jsonb_build_array(jsonb_build_object('source', 'EMPIRICAL_DURATION', 'artifactDigest', repeat('b', 64), 'releaseDecisionDigest', repeat('e', 64)))
  )->>'modelVersion') = 'baseline-v1',
  'UC-166 H1 never selects an unapproved shadow run over an approved serve run'
);
RESET SESSION AUTHORIZATION;

INSERT INTO fulfillment_sla_risk_runs (
  id, warehouse_id, bucket_utc, as_of, state, feature_version,
  model_version, source, artifact_digest, approved_for_serve, release_decision_digest,
  scoring_epoch, error_code, completed_at, created_at, updated_at
) VALUES (
  '00006799-0000-4000-8000-000000000011',
  '00000400-0000-0000-0000-000000000001',
  date_trunc('minute', now()) + interval '2 minutes',
  now() + interval '20 seconds',
  'FAILED', 'v1', NULL, NULL, NULL, false, NULL,
  1, 'MODEL_SCORING_FAILED', now() + interval '20 seconds', now(), now()
);

SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope', 'PLATFORM', true),
       set_config('app.platform_user', '00000300-0000-0000-0000-000000000003', true),
       set_config('app.seller_user', '', true),
       set_config('app.current_tenant', '', true),
       set_config('app.system_job', '', true),
       set_config('app.warehouse', '00000400-0000-0000-0000-000000000001', true),
       set_config('app.orca_action', 'execution.read', true);
SELECT orca_test_assert(
  (orca_sla_risk_read_latest(
    '00000400-0000-0000-0000-000000000001', 20, 600, 'serve',
    jsonb_build_array(jsonb_build_object('source', 'EMPIRICAL_DURATION', 'artifactDigest', repeat('b', 64), 'releaseDecisionDigest', repeat('e', 64)))
  )->>'state') = 'MODEL_UNAVAILABLE',
  'UC-166 H1 newer FAILED run returns MODEL_UNAVAILABLE even while an older approved run is within TTL'
);
RESET SESSION AUTHORIZATION;

-- 8. Offline exporter allowlist, 90-day range guard, non-privileged membership and watermark-bounded outcome evidence.
-- Superuser/owner and application/worker roles must be rejected even if granted EXECUTE.
SELECT orca_test_error(
  $q$SELECT * FROM orca_sla_risk_export('00000400-0000-0000-0000-000000000001', now() - interval '1 day', now(), now(), 24, 'synthetic-hmac-secret-key')$q$,
  '42501',
  'UC-166 superuser cannot bypass exporter membership guard'
);

SET SESSION AUTHORIZATION orca_sla_risk_exporter;
SELECT orca_test_error(
  $q$SELECT * FROM orca_sla_risk_export('00000400-0000-0000-0000-000000000001', now() - interval '1 day', now(), now(), 24, 'synthetic-hmac-secret-key')$q$,
  '42501',
  'UC-166 exporter cannot export non-allowlisted warehouse'
);
RESET SESSION AUTHORIZATION;

INSERT INTO fulfillment_sla_risk_export_warehouses(warehouse_id) VALUES ('00000400-0000-0000-0000-000000000001') ON CONFLICT DO NOTHING;
SET SESSION AUTHORIZATION orca_sla_risk_exporter;
SELECT orca_test_error(
  $q$SELECT * FROM orca_sla_risk_export('00000400-0000-0000-0000-000000000001', now() - interval '91 days', now(), now(), 24, 'synthetic-hmac-secret-key')$q$,
  '23514',
  'UC-166 exporter rejects windows exceeding 90 days'
);
SELECT orca_test_assert(
  (SELECT count(*) >= 1 FROM orca_sla_risk_export('00000400-0000-0000-0000-000000000001', now() - interval '1 day', now() + interval '1 hour', now(), 24, 'synthetic-hmac-secret-key')
   WHERE label_status = 'CENSORED' AND handed_over_at IS NULL AND cancelled_at IS NULL AND outcome_available_at IS NULL AND warehouse_time_zone = 'Asia/Ho_Chi_Minh'),
  'UC-166 exporter keeps unmatured labels CENSORED with NULL timestamps and warehouse timezone'
);
-- Watermark-bounded evidence: handover happened AFTER watermark_future_minus_1m must NOT leak into label or handed_over_at;
-- with watermark well past deadline + 24h, parcel 1 (handed over before deadline) is FINALIZED label=0 with outcome_available_at populated.
SELECT orca_test_assert(
  (SELECT count(*) = 1 FROM orca_sla_risk_export('00000400-0000-0000-0000-000000000001', now() - interval '1 day', now() + interval '1 hour', now() + interval '10 days', 24, 'synthetic-hmac-secret-key')
   WHERE label_status = 'FINALIZED' AND label = 0 AND outcome_available_at IS NOT NULL AND handed_over_at IS NOT NULL),
  'UC-166 exporter finalizes matured on-time handover with outcome_available_at'
);
RESET SESSION AUTHORIZATION;

-- Post-watermark handover event must not be visible when p_watermark precedes handed_over_at.
UPDATE fulfillment_orders SET handed_over_at = now() + interval '12 days' WHERE id = '00006710-0000-4000-8000-000000000002';
SET SESSION AUTHORIZATION orca_sla_risk_exporter;
SELECT orca_test_assert(
  (SELECT count(*) = 0 FROM orca_sla_risk_export('00000400-0000-0000-0000-000000000001', now() - interval '1 day', now() + interval '1 hour', now() + interval '10 days', 24, 'synthetic-hmac-secret-key')
   WHERE handed_over_at > now() + interval '10 days'),
  'UC-166 exporter never leaks handover timestamps occurring after p_watermark'
);
SELECT orca_test_assert(
  (SELECT count(*) >= 1 FROM orca_sla_risk_export('00000400-0000-0000-0000-000000000001', now() - interval '1 day', now() + interval '1 hour', now() + interval '10 days', 24, 'synthetic-hmac-secret-key')
   WHERE run_state = 'FAILED' AND record_type = 'RUN_MARKER' AND run_key IS NOT NULL AND published_at IS NOT NULL),
  'UC-166 H1 exporter preserves FAILED run markers with run_key and published_at in timeline'
);
SELECT orca_test_assert(
  (SELECT
    (m->>'warehouseId')::uuid = '00000400-0000-0000-0000-000000000001'::uuid
    AND m->>'warehouseKey' = (
      SELECT e.warehouse_key
      FROM public.orca_sla_risk_export('00000400-0000-0000-0000-000000000001', now() - interval '1 day', now() + interval '1 hour', now() + interval '10 days', 24, 'synthetic-hmac-secret-key') e
      LIMIT 1
    )
    AND m->>'warehouseTimeZone' = 'Asia/Ho_Chi_Minh'
   FROM (SELECT public.orca_sla_risk_export_manifest('00000400-0000-0000-0000-000000000001', now() - interval '1 day', now() + interval '1 hour', now() + interval '10 days', 24, 'synthetic-hmac-secret-key') AS m) q),
  'UC-166 H2 export manifest binds warehouseId, warehouseKey, and warehouseTimeZone'
);
RESET SESSION AUTHORIZATION;
ROLLBACK TO SAVEPOINT sp_before_7b;
RELEASE SAVEPOINT sp_before_7b;

-- 9. H4: Replaced shortage original lot (RELEASED reservation, sorting BEFORE replacement lot by bin_code/id)
--    must NOT be double-counted in capture_and_claim, must NOT set hasReservationIssue, and must NOT be chosen
--    ahead of the active PICK_ASSIGNED replacement lot in read_latest or read_picking_targets.
DO $$
DECLARE
  v_wh uuid := '00000400-0000-0000-0000-000000000001';
  v_tenant uuid := '00000100-0000-0000-0000-000000000001';
  v_product uuid := '00000500-0000-0000-0000-000000000001';
  v_zone uuid;
  v_bin_old uuid := '00006780-0000-4000-8000-000000000001';
  v_bin_new uuid := '00006780-0000-4000-8000-000000000002';
  v_lot_old uuid := '00006781-0000-4000-8000-000000000001';
  v_lot_new uuid := '00006781-0000-4000-8000-000000000002';
  v_stock_old uuid := '00006782-0000-4000-8000-000000000001';
  v_stock_new uuid := '00006782-0000-4000-8000-000000000002';
  v_wave uuid := '00006783-0000-4000-8000-000000000001';
  v_order uuid := '00006784-0000-4000-8000-000000000001';
  v_oi uuid := '00006784-0000-4000-8000-000000000002';
  v_fo uuid := '00006785-0000-4000-8000-000000000001';
  v_foi uuid := '00006786-0000-4000-8000-000000000001';
  v_fil_old uuid := '00006787-0000-4000-8000-000000000001';
  v_fil_new uuid := '00006787-0000-4000-8000-000000000002';
BEGIN
  -- Clear lingering session actor scope from section 8 before superuser fixture setup,
  -- and temporarily open WH1 calendar for synthetic fulfillment_orders insert.
  PERFORM set_config('app.actor_scope', '', true),
          set_config('app.platform_user', '', true),
          set_config('app.orca_action', '', true),
          set_config('app.warehouse', '', true);
  UPDATE warehouses SET closed_dates = ARRAY[]::text[] WHERE id = v_wh;

  SELECT id INTO v_zone FROM warehouse_zones WHERE warehouse_id = v_wh AND is_active LIMIT 1;
  INSERT INTO bin_locations (id, warehouse_id, zone_id, code, barcode, max_weight_g, max_volume_m3, is_active, created_at, updated_at)
  VALUES
    (v_bin_old, v_wh, v_zone, 'AAA-01-OLD', 'BC-AAA-01-OLD', 100000, 10, true, now(), now()),
    (v_bin_new, v_wh, v_zone, 'ZZZ-99-NEW', 'BC-ZZZ-99-NEW', 100000, 10, true, now(), now());

  INSERT INTO product_lots (id, tenant_id, product_id, lot_code, first_received_at, status, created_at, updated_at)
  VALUES
    (v_lot_old, v_tenant, v_product, 'LOT-H4-OLD', now() - interval '2 days', 'SELLABLE', now(), now()),
    (v_lot_new, v_tenant, v_product, 'LOT-H4-NEW', now() - interval '1 day', 'SELLABLE', now(), now());

  INSERT INTO inventory_stocks (id, tenant_id, warehouse_id, product_id, lot_id, bin_id, on_hand_qty, reserved_qty, stock_state, unit_weight_g, unit_volume_m3, created_at, updated_at)
  VALUES
    (v_stock_old, v_tenant, v_wh, v_product, v_lot_old, v_bin_old, 0, 0, 'SELLABLE', 500, 0.001, now(), now()),
    (v_stock_new, v_tenant, v_wh, v_product, v_lot_new, v_bin_new, 8, 8, 'SELLABLE', 500, 0.001, now(), now());

  INSERT INTO orders (
    id, tenant_id, external_order_code, source_channel,
    recipient_name, recipient_phone, recipient_address, to_province_code, to_ward_code,
    declared_value, cod_amount, total_amount, shipping_fee_payer, customer_shipping_fee,
    status, kind, created_at, updated_at
  ) VALUES (
    v_order, v_tenant, 'H4-REPLACED-001', 'MANUAL',
    'Synthetic H4', '0900000099', '1 H4 St', '79', '26734',
    100000, 0, 100000, 'SENDER', 0, 'ALLOCATED', 'SALES', now() - interval '1 hour', now()
  );

  INSERT INTO fulfillment_orders (
    id, tenant_id, parent_order_id, warehouse_id, sequence_no,
    cod_amount, chargeable_weight_g, status, pick_assigned_at, created_at, updated_at, version
  ) VALUES (
    v_fo, v_tenant, v_order, v_wh, 1, 0, 500, 'PICKING', now() - interval '30 minutes', now() - interval '1 hour', now(), 1
  );

  INSERT INTO order_items (id, tenant_id, order_id, product_id, qty, unit_price, created_at, updated_at)
  VALUES (v_oi, v_tenant, v_order, v_product, 10, 10000, now() - interval '1 hour', now());

  INSERT INTO fulfillment_order_items (id, tenant_id, fulfillment_order_id, parent_order_item_id, product_id, qty, warehouse_id, updated_at)
  VALUES (v_foi, v_tenant, v_fo, v_oi, v_product, 10, v_wh, now());

  INSERT INTO pick_waves (id, warehouse_id, wave_code, cutoff_at, status, assigned_to_platform_user_id, created_by_platform_user_id, created_at, updated_at)
  VALUES (v_wave, v_wh, 'PICK-H4-TEST', now() - interval '5 minutes', 'IN_PROGRESS', '00000300-0000-0000-0000-000000000004', '00000300-0000-0000-0000-000000000003', now(), now());

  -- Original line sorts FIRST (AAA-01-OLD, smaller UUID), had 2 picked and 8 released on replacement;
  -- Replacement line sorts SECOND (ZZZ-99-NEW, larger UUID), has 8 PICK_ASSIGNED remaining.
  INSERT INTO fulfillment_item_lots (id, tenant_id, fulfillment_item_id, stock_id, lot_id, bin_id, pick_wave_id, allocated_qty, picked_qty, returned_qty, warehouse_id, product_id, created_at, updated_at)
  VALUES
    (v_fil_old, v_tenant, v_foi, v_stock_old, v_lot_old, v_bin_old, v_wave, 10, 2, 0, v_wh, v_product, now(), now()),
    (v_fil_new, v_tenant, v_foi, v_stock_new, v_lot_new, v_bin_new, v_wave, 8, 0, 0, v_wh, v_product, now(), now());

  INSERT INTO inventory_reservations (id, tenant_id, fulfillment_order_id, product_id, warehouse_id, stock_id, fulfillment_item_lot_id, qty, consumed_qty, status, assigned_at, operation_key, created_at, updated_at)
  VALUES
    (gen_random_uuid(), v_tenant, v_fo, v_product, v_wh, v_stock_old, v_fil_old, 8, 0, 'RELEASED', NULL, 'h4-old-rel', now(), now()),
    (gen_random_uuid(), v_tenant, v_fo, v_product, v_wh, v_stock_new, v_fil_new, 8, 0, 'PICK_ASSIGNED', now(), 'h4-new-rep', now(), now());

  -- Restore WH1 non-overdue calendar (today closed -> deadline tomorrow 14:00+07).
  UPDATE warehouses
  SET closed_dates = ARRAY[to_char((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 'YYYY-MM-DD')]
  WHERE id = v_wh;
END $$;

SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope', 'SYSTEM', true),
       set_config('app.system_job', 'fulfillment_sla_risk', true),
       set_config('app.job_id', 'sla-risk-capture', true),
       set_config('app.orca_action', 'fulfillment_sla_risk.create', true),
       set_config('app.seller_user', '', true),
       set_config('app.platform_user', '', true),
       set_config('app.current_tenant', '', true),
       set_config('app.warehouse', '', true);
DO $$
DECLARE
  v_claim jsonb;
  v_run uuid;
  v_tok uuid;
  v_feat jsonb;
  v_items jsonb;
BEGIN
  v_claim := public.orca_sla_risk_capture_and_claim(
    '00000400-0000-0000-0000-000000000001',
    date_trunc('minute', now()) + interval '10 minutes',
    'v1', 120, 5000, 'EMPIRICAL_DURATION', 'baseline-v1', repeat('b', 64), true, repeat('e', 64)
  );
  v_run := (v_claim->>'runId')::uuid;
  v_tok := (v_claim->>'leaseToken')::uuid;
  PERFORM set_config('app.job_id', v_run::text, true);
  PERFORM set_config('app.orca_action', 'fulfillment_sla_risk.read', true);
  SELECT b.features INTO v_feat
  FROM public.orca_sla_risk_read_unscored_batch(v_run, '00000400-0000-0000-0000-000000000001', v_tok, 1, 200) b
  WHERE b.fulfillment_order_id = '00006785-0000-4000-8000-000000000001'::uuid;

  PERFORM public.orca_test_assert(
    (v_feat->>'remainingPickQty')::integer = 8
    AND (v_feat->>'totalAllocatedQty')::integer = 10
    AND (v_feat->>'totalPickedQty')::integer = 2
    AND (v_feat->>'hasReservationIssue')::boolean = false,
    'UC-166 H4 capture_and_claim does not double-count RELEASED original lot or raise false reservation issue'
  );

  SELECT jsonb_agg(jsonb_build_object(
    'fulfillmentOrderId', b.fulfillment_order_id,
    'outcome', 'SCORED',
    'source', 'EMPIRICAL_DURATION',
    'tier', 'HIGH',
    'rankScore', CASE WHEN b.fulfillment_order_id = '00006785-0000-4000-8000-000000000001'::uuid THEN 200.0 ELSE 50.0 END,
    'probability', NULL,
    'reasons', jsonb_build_array(jsonb_build_object('code', 'PICK_REMAINING', 'evidence', jsonb_build_object('remainingPickQty', 8, 'distinctSkuCount', 1))),
    'recommendationCode', 'REVIEW_PICK_BACKLOG',
    'policyVersion', 'v1'
  )) INTO v_items
  FROM public.orca_sla_risk_read_unscored_batch(v_run, '00000400-0000-0000-0000-000000000001', v_tok, 1, 200) b;

  PERFORM set_config('app.orca_action', 'fulfillment_sla_risk.update', true);
  PERFORM public.orca_sla_risk_write_scores(v_run, '00000400-0000-0000-0000-000000000001', v_tok, 1, v_items);
  PERFORM public.orca_sla_risk_finalize_run(v_run, '00000400-0000-0000-0000-000000000001', v_tok, 1, NULL);
END $$;
RESET SESSION AUTHORIZATION;

SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope', 'PLATFORM', true),
       set_config('app.platform_user', '00000300-0000-0000-0000-000000000003', true),
       set_config('app.seller_user', '', true),
       set_config('app.current_tenant', '', true),
       set_config('app.system_job', '', true),
       set_config('app.warehouse', '00000400-0000-0000-0000-000000000001', true),
       set_config('app.orca_action', 'execution.read', true);

SELECT orca_test_assert(
  (SELECT elem->'target'->>'lineId'
   FROM jsonb_array_elements(
     orca_sla_risk_read_latest(
       '00000400-0000-0000-0000-000000000001', 20, 600, 'serve',
       jsonb_build_array(jsonb_build_object('source', 'EMPIRICAL_DURATION', 'artifactDigest', repeat('b', 64), 'releaseDecisionDigest', repeat('e', 64)))
     )->'risks'
   ) elem
   WHERE elem->>'fulfillmentOrderId' = '00006785-0000-4000-8000-000000000001') = '00006787-0000-4000-8000-000000000002',
  'UC-166 H4 read_latest target points to replacement lot UUID, never RELEASED original lot'
);

SELECT orca_test_assert(
  (SELECT
    jsonb_array_length(t->'unblockedPickLines') = 1
    AND t->'unblockedPickLines'->0->>'lineId' = '00006787-0000-4000-8000-000000000002'
    AND (t->'unblockedPickLines'->0->>'remainingQty')::integer = 8
   FROM (SELECT orca_sla_risk_read_picking_targets('00000400-0000-0000-0000-000000000001', '00006785-0000-4000-8000-000000000001') AS t) q),
  'UC-166 H4 read_picking_targets excludes RELEASED original lot and returns only replacement lot'
);
RESET SESSION AUTHORIZATION;

-- 10. M5: orca_sla_exceptions applies warehouse & reason filters BEFORE LIMIT so 55 newer non-matching alerts
--     do not hide an older matching warehouse handover-overdue alert on page 1.
INSERT INTO operational_exceptions (
  id, tenant_id, warehouse_id, aggregate_type, aggregate_id,
  reason_code, status, correlation_id, evidence_refs, created_at, updated_at
)
SELECT
  gen_random_uuid(),
  '00000100-0000-0000-0000-000000000001',
  '00000400-0000-0000-0000-000000000001',
  'shipment',
  gen_random_uuid(),
  'SLA.TRACKING_STALLED',
  'OPEN',
  'm5-noise-' || g::text,
  jsonb_build_object('stallHours', 48),
  now() - make_interval(secs => g),
  now()
FROM generate_series(1, 55) g;

INSERT INTO operational_exceptions (
  id, tenant_id, warehouse_id, aggregate_type, aggregate_id,
  reason_code, status, correlation_id, evidence_refs, created_at, updated_at
) VALUES (
  '00006790-0000-4000-8000-000000000001',
  '00000100-0000-0000-0000-000000000001',
  '00000400-0000-0000-0000-000000000001',
  'fulfillment_order',
  '00006710-0000-4000-8000-000000000001',
  'SLA.HANDOVER_OVERDUE',
  'OPEN',
  'm5-target-overdue',
  jsonb_build_object('deadline', to_char(now() - interval '1 hour', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')),
  now() - interval '2 hours',
  now()
);

SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope', 'PLATFORM', true),
       set_config('app.platform_user', '00000300-0000-0000-0000-000000000003', true),
       set_config('app.seller_user', '', true),
       set_config('app.current_tenant', '', true),
       set_config('app.system_job', '', true),
       set_config('app.warehouse', '00000400-0000-0000-0000-000000000001', true),
       set_config('app.orca_action', 'shipment.read', true);

SELECT orca_test_assert(
  (SELECT count(*) = 1 AND bool_and(id = '00006790-0000-4000-8000-000000000001'::uuid)
   FROM orca_sla_exceptions(true, 50, NULL, '00000400-0000-0000-0000-000000000001'::uuid, 'SLA.HANDOVER_OVERDUE')),
  'UC-166 M5 orca_sla_exceptions filters warehouse and reason BEFORE LIMIT past 55 newer non-matching rows'
);
RESET SESSION AUTHORIZATION;

-- 11. High #4 (2026-11-23 Gemini/Display Review): Capture with OPEN_PICK_SHORTAGE -> close shortage
--     via replacement WITHOUT bumping fulfillment_orders.version -> GET read_latest MUST strip stale
--     OPEN_PICK_SHORTAGE, downgrade recommendationCode from CHECK_PICK_SHORTAGE to REVIEW_PICK_BACKLOG,
--     and point verified target to the replacement line (in complete parity with POST).
SET SESSION AUTHORIZATION orca_worker_app;
DO $$
DECLARE
  v_wh uuid := '00000400-0000-0000-0000-000000000001';
  v_fo uuid := '00006785-0000-4000-8000-000000000001';
  v_fil_new uuid := '00006787-0000-4000-8000-000000000002';
  v_claim jsonb;
  v_run uuid;
  v_tok uuid;
  v_items jsonb;
BEGIN
  PERFORM set_config('app.actor_scope', 'SYSTEM', true),
          set_config('app.system_job', 'fulfillment_sla_risk', true),
          set_config('app.job_id', 'sla-risk-capture', true),
          set_config('app.orca_action', 'fulfillment_sla_risk.create', true),
          set_config('app.seller_user', '', true),
          set_config('app.platform_user', '', true),
          set_config('app.current_tenant', '', true),
          set_config('app.warehouse', '', true);
  v_claim := public.orca_sla_risk_capture_and_claim(
    v_wh,
    date_trunc('minute', now()) + interval '20 minutes',
    'v1', 120, 5000, 'EMPIRICAL_DURATION', 'baseline-v1', repeat('b', 64), true, repeat('e', 64)
  );
  v_run := (v_claim->>'runId')::uuid;
  v_tok := (v_claim->>'leaseToken')::uuid;
  PERFORM set_config('app.job_id', v_run::text, true);
  PERFORM set_config('app.orca_action', 'fulfillment_sla_risk.read', true);

  -- Score the parcel WITH stale OPEN_PICK_SHORTAGE + CHECK_PICK_SHORTAGE in the snapshot,
  -- simulating snapshot captured BEFORE replacement closed the exception (version unchanged).
  SELECT jsonb_agg(jsonb_build_object(
    'fulfillmentOrderId', b.fulfillment_order_id,
    'outcome', 'SCORED',
    'source', 'EMPIRICAL_DURATION',
    'tier', 'HIGH',
    'rankScore', CASE WHEN b.fulfillment_order_id = v_fo THEN 300.0 ELSE 50.0 END,
    'probability', NULL,
    'reasons', CASE WHEN b.fulfillment_order_id = v_fo THEN jsonb_build_array(
      jsonb_build_object('code', 'OPEN_PICK_SHORTAGE', 'evidence', jsonb_build_object('remainingPickQty', 8)),
      jsonb_build_object('code', 'PICK_REMAINING', 'evidence', jsonb_build_object('remainingPickQty', 8, 'distinctSkuCount', 1))
    ) ELSE jsonb_build_array(
      jsonb_build_object('code', 'PICK_REMAINING', 'evidence', jsonb_build_object('remainingPickQty', 2, 'distinctSkuCount', 1))
    ) END,
    'recommendationCode', CASE WHEN b.fulfillment_order_id = v_fo THEN 'CHECK_PICK_SHORTAGE' ELSE 'REVIEW_PICK_BACKLOG' END,
    'policyVersion', 'v1'
  )) INTO v_items
  FROM public.orca_sla_risk_read_unscored_batch(v_run, v_wh, v_tok, 1, 200) b;

  PERFORM set_config('app.orca_action', 'fulfillment_sla_risk.update', true);
  PERFORM public.orca_sla_risk_write_scores(v_run, v_wh, v_tok, 1, v_items);
  PERFORM public.orca_sla_risk_finalize_run(v_run, v_wh, v_tok, 1, NULL);
END $$;
RESET SESSION AUTHORIZATION;

SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope', 'PLATFORM', true),
       set_config('app.platform_user', '00000300-0000-0000-0000-000000000003', true),
       set_config('app.seller_user', '', true),
       set_config('app.current_tenant', '', true),
       set_config('app.system_job', '', true),
       set_config('app.warehouse', '00000400-0000-0000-0000-000000000001', true),
       set_config('app.orca_action', 'execution.read', true);

SELECT orca_test_assert(
  (SELECT
    elem->>'recommendationCode' = 'REVIEW_PICK_BACKLOG'
    AND elem->'target'->>'kind' = 'picking_progress_line'
    AND elem->'target'->>'lineId' = '00006787-0000-4000-8000-000000000002'
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(elem->'reasons') r
      WHERE r->>'code' = 'OPEN_PICK_SHORTAGE'
    )
    AND (elem->>'fulfillmentVersion')::integer = 1
   FROM jsonb_array_elements(
     orca_sla_risk_read_latest(
       '00000400-0000-0000-0000-000000000001', 20, 600, 'serve',
       jsonb_build_array(jsonb_build_object('source', 'EMPIRICAL_DURATION', 'artifactDigest', repeat('b', 64), 'releaseDecisionDigest', repeat('e', 64)))
     )->'risks'
   ) elem
   WHERE elem->>'fulfillmentOrderId' = '00006785-0000-4000-8000-000000000001'),
  'UC-166 High #4 read_latest strips stale OPEN_PICK_SHORTAGE and aligns recommendationCode/target after replacement'
);
RESET SESSION AUTHORIZATION;

-- 12. Medium #2: Composite (created_at, id) keyset pagination on orca_sla_exceptions retains all
--     55 alerts created at the EXACT SAME timestamp across pages without dropping tied rows.
DO $$
DECLARE
  v_same_ts timestamptz := now() - interval '3 minutes';
BEGIN
  PERFORM set_config('app.actor_scope', '', true),
          set_config('app.platform_user', '', true),
          set_config('app.orca_action', '', true),
          set_config('app.warehouse', '', true);
  INSERT INTO operational_exceptions (
    id, tenant_id, warehouse_id, aggregate_type, aggregate_id,
    reason_code, status, correlation_id, evidence_refs, created_at, updated_at
  )
  SELECT
    ('00006890-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
    '00000100-0000-0000-0000-000000000001',
    '00000400-0000-0000-0000-000000000001',
    'fulfillment_order',
    gen_random_uuid(),
    'SLA.HANDOVER_OVERDUE',
    'OPEN',
    'm2-tied-ts-' || g::text,
    jsonb_build_object('deadline', to_char(now() - interval '10 minutes', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')),
    v_same_ts,
    v_same_ts
  FROM generate_series(1, 55) g;
END $$;

SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope', 'PLATFORM', true),
       set_config('app.platform_user', '00000300-0000-0000-0000-000000000003', true),
       set_config('app.seller_user', '', true),
       set_config('app.current_tenant', '', true),
       set_config('app.system_job', '', true),
       set_config('app.warehouse', '00000400-0000-0000-0000-000000000001', true),
       set_config('app.orca_action', 'shipment.read', true);

SELECT orca_test_assert(
  (WITH p1 AS (
     SELECT id, created_at
     FROM orca_sla_exceptions(true, 50, NULL, '00000400-0000-0000-0000-000000000001'::uuid, 'SLA.HANDOVER_OVERDUE', NULL::uuid)
   ),
   last_p1 AS (
     SELECT id, created_at FROM p1 ORDER BY created_at ASC, id ASC LIMIT 1
   ),
   p2 AS (
     SELECT e.id, e.created_at
     FROM last_p1 l,
     LATERAL orca_sla_exceptions(true, 50, l.created_at, '00000400-0000-0000-0000-000000000001'::uuid, 'SLA.HANDOVER_OVERDUE', l.id) e
   ),
   combined AS (
     SELECT id FROM p1 UNION ALL SELECT id FROM p2
   )
   SELECT (SELECT count(*) FROM p1) = 50
      AND (SELECT count(*) FROM p2) >= 6
      AND (SELECT count(*) FROM combined) = (SELECT count(DISTINCT id) FROM combined)
      AND (SELECT count(*) FROM combined WHERE id::text LIKE '00006890-0000-4000-8000-%') = 55),
  'UC-166 Medium #2 composite (created_at, id) cursor paginates all 55 identical-timestamp alerts with zero loss or duplicates'
);
RESET SESSION AUTHORIZATION;

-- 13. High #4 (2026-11-23 Manager & Time Review): Real capture WITHOUT shortage ->
--     open a NEW PICK_SHORT exception on line 2 while keeping an unblocked line 3 active
--     (without bumping fulfillment_orders.version) -> GET read_latest MUST immediately surface
--     OPEN_PICK_SHORTAGE + CHECK_PICK_SHORTAGE + target=picking_shortage_line + targetStateToken
--     in complete parity with POST live targets.
SET SESSION AUTHORIZATION orca_worker_app;
DO $$
DECLARE
  v_wh uuid := '00000400-0000-0000-0000-000000000001';
  v_fo uuid := '00006785-0000-4000-8000-000000000001';
  v_claim jsonb;
  v_run uuid;
  v_tok uuid;
  v_items jsonb;
BEGIN
  PERFORM set_config('app.actor_scope', 'SYSTEM', true),
          set_config('app.system_job', 'fulfillment_sla_risk', true),
          set_config('app.job_id', 'sla-risk-capture', true),
          set_config('app.orca_action', 'fulfillment_sla_risk.create', true),
          set_config('app.seller_user', '', true),
          set_config('app.platform_user', '', true),
          set_config('app.current_tenant', '', true),
          set_config('app.warehouse', '', true);
  v_claim := public.orca_sla_risk_capture_and_claim(
    v_wh,
    date_trunc('minute', now()) + interval '25 minutes',
    'v1', 120, 5000, 'EMPIRICAL_DURATION', 'baseline-v1', repeat('b', 64), true, repeat('e', 64)
  );
  v_run := (v_claim->>'runId')::uuid;
  v_tok := (v_claim->>'leaseToken')::uuid;
  PERFORM set_config('app.job_id', v_run::text, true);
  PERFORM set_config('app.orca_action', 'fulfillment_sla_risk.read', true);

  -- Score the parcel cleanly WITHOUT OPEN_PICK_SHORTAGE (snapshot taken before shortage opens).
  SELECT jsonb_agg(jsonb_build_object(
    'fulfillmentOrderId', b.fulfillment_order_id,
    'outcome', 'SCORED',
    'source', 'EMPIRICAL_DURATION',
    'tier', 'HIGH',
    'rankScore', CASE WHEN b.fulfillment_order_id = v_fo THEN 300.0 ELSE 50.0 END,
    'probability', NULL,
    'reasons', jsonb_build_array(
      jsonb_build_object('code', 'PICK_REMAINING', 'evidence', jsonb_build_object('remainingPickQty', 8, 'distinctSkuCount', 1))
    ),
    'recommendationCode', 'REVIEW_PICK_BACKLOG',
    'policyVersion', 'v1'
  )) INTO v_items
  FROM public.orca_sla_risk_read_unscored_batch(v_run, v_wh, v_tok, 1, 200) b;

  PERFORM set_config('app.orca_action', 'fulfillment_sla_risk.update', true);
  PERFORM public.orca_sla_risk_write_scores(v_run, v_wh, v_tok, 1, v_items);
  PERFORM public.orca_sla_risk_finalize_run(v_run, v_wh, v_tok, 1, NULL);
END $$;
RESET SESSION AUTHORIZATION;

DO $$
DECLARE
  v_wh uuid := '00000400-0000-0000-0000-000000000001';
  v_tenant uuid := '00000100-0000-0000-0000-000000000001';
  v_fo uuid := '00006785-0000-4000-8000-000000000001';
  v_foi uuid;
  v_prod uuid;
  v_wave uuid;
  v_bin uuid;
  v_lot uuid;
  v_stock uuid;
  v_fil_2 uuid := '00006787-0000-4000-8000-000000000002';
  v_fil_3 uuid := '00006787-0000-4000-8000-000000000003';
  v_exc_new uuid := '00006788-0000-4000-8000-000000000099';
BEGIN
  PERFORM set_config('app.actor_scope', '', true),
          set_config('app.platform_user', '', true),
          set_config('app.orca_action', '', true),
          set_config('app.warehouse', '', true);

  SELECT foi.id, foi.product_id, fil.pick_wave_id, fil.bin_id, fil.lot_id, fil.stock_id
  INTO v_foi, v_prod, v_wave, v_bin, v_lot, v_stock
  FROM fulfillment_order_items foi
  JOIN fulfillment_item_lots fil ON fil.id = v_fil_2
  WHERE foi.fulfillment_order_id = v_fo
  LIMIT 1;

  -- Add a second unblocked pick line (v_fil_3) so BOTH shortage line and unblocked progress line exist.
  INSERT INTO fulfillment_item_lots (
    id, tenant_id, warehouse_id, fulfillment_item_id, stock_id, product_id, lot_id, bin_id,
    pick_wave_id, allocated_qty, picked_qty, returned_qty, created_at, updated_at
  ) VALUES (
    v_fil_3, v_tenant, v_wh, v_foi, v_stock, v_prod, v_lot, v_bin,
    v_wave, 5, 0, 0, now(), now()
  );

  -- Open a brand-new PICK_SHORT exception on v_fil_2 WITHOUT bumping fulfillment_orders.version!
  INSERT INTO operational_exceptions (
    id, tenant_id, warehouse_id, aggregate_type, aggregate_id,
    reason_code, status, correlation_id, evidence_refs, created_at, updated_at
  ) VALUES (
    v_exc_new, v_tenant, v_wh, 'pick_line', v_fil_2,
    'PICK_SHORT', 'OPEN', 'high4-new-shortage',
    jsonb_build_object('shortQty', 2),
    now(), now()
  );
END $$;

SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope', 'PLATFORM', true),
       set_config('app.platform_user', '00000300-0000-0000-0000-000000000003', true),
       set_config('app.seller_user', '', true),
       set_config('app.current_tenant', '', true),
       set_config('app.system_job', '', true),
       set_config('app.warehouse', '00000400-0000-0000-0000-000000000001', true),
       set_config('app.orca_action', 'execution.read', true);

SELECT orca_test_assert(
  (WITH latest AS (
     SELECT elem
     FROM jsonb_array_elements(
       orca_sla_risk_read_latest(
         '00000400-0000-0000-0000-000000000001', 20, 600, 'serve',
         jsonb_build_array(jsonb_build_object('source', 'EMPIRICAL_DURATION', 'artifactDigest', repeat('b', 64), 'releaseDecisionDigest', repeat('e', 64)))
       )->'risks'
     ) elem
     WHERE elem->>'fulfillmentOrderId' = '00006785-0000-4000-8000-000000000001'
   ),
   live_targets AS (
     SELECT orca_sla_risk_read_picking_targets(
       '00000400-0000-0000-0000-000000000001',
       '00006785-0000-4000-8000-000000000001'
     ) AS t
   )
   SELECT
     l.elem->>'recommendationCode' = 'CHECK_PICK_SHORTAGE'
     AND l.elem->'target'->>'kind' = 'picking_shortage_line'
     AND l.elem->'target'->>'lineId' = '00006787-0000-4000-8000-000000000002'
     AND l.elem->'target'->>'exceptionId' = '00006788-0000-4000-8000-000000000099'
     AND l.elem->'reasons'->0->>'code' = 'OPEN_PICK_SHORTAGE'
     AND jsonb_array_length(l.elem->'reasons') <= 3
     AND length(l.elem->>'targetStateToken') = 32
     AND jsonb_array_length(lt.t->'shortageLines') = 1
     AND lt.t->'shortageLines'->0->>'lineId' = '00006787-0000-4000-8000-000000000002'
     AND jsonb_array_length(lt.t->'unblockedPickLines') = 1
     AND lt.t->'unblockedPickLines'->0->>'lineId' = '00006787-0000-4000-8000-000000000003'
   FROM latest l, live_targets lt),
  'UC-166 High #4 reverse direction: newly opened PICK_SHORT without version bump immediately updates GET reason, recommendationCode, target, and targetStateToken in parity with POST'
);
RESET SESSION AUTHORIZATION;

-- 14. Medium #4: Microsecond precision on orca_sla_exceptions cursor survives ISO-8601 UTC formatting
--     (to_char '...US"Z"') across 55 rows sharing an exact non-zero microsecond timestamp.
DO $$
DECLARE
  v_us_ts timestamptz := '2026-11-23T01:00:00.123456Z'::timestamptz;
BEGIN
  PERFORM set_config('app.actor_scope', '', true),
          set_config('app.platform_user', '', true),
          set_config('app.orca_action', '', true),
          set_config('app.warehouse', '', true);
  INSERT INTO operational_exceptions (
    id, tenant_id, warehouse_id, aggregate_type, aggregate_id,
    reason_code, status, correlation_id, evidence_refs, created_at, updated_at
  )
  SELECT
    ('00006891-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
    '00000100-0000-0000-0000-000000000001',
    '00000400-0000-0000-0000-000000000001',
    'fulfillment_order',
    gen_random_uuid(),
    'SLA.HANDOVER_OVERDUE',
    'OPEN',
    'm4-us-tied-ts-' || g::text,
    jsonb_build_object('deadline', '2026-11-23T00:50:00Z'),
    v_us_ts,
    v_us_ts
  FROM generate_series(1, 55) g;
END $$;

SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope', 'PLATFORM', true),
       set_config('app.platform_user', '00000300-0000-0000-0000-000000000003', true),
       set_config('app.seller_user', '', true),
       set_config('app.current_tenant', '', true),
       set_config('app.system_job', '', true),
       set_config('app.warehouse', '00000400-0000-0000-0000-000000000001', true),
       set_config('app.orca_action', 'shipment.read', true);

SELECT orca_test_assert(
  (WITH p1 AS (
     SELECT id, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS ts_iso_us
     FROM orca_sla_exceptions(true, 50, '2026-11-23T01:00:01.000000Z'::timestamptz, '00000400-0000-0000-0000-000000000001'::uuid, 'SLA.HANDOVER_OVERDUE', NULL::uuid)
   ),
   last_p1 AS (
     SELECT id, ts_iso_us FROM p1 ORDER BY ts_iso_us ASC, id ASC LIMIT 1
   ),
   p2 AS (
     SELECT e.id
     FROM last_p1 l,
     LATERAL orca_sla_exceptions(true, 50, l.ts_iso_us::timestamptz, '00000400-0000-0000-0000-000000000001'::uuid, 'SLA.HANDOVER_OVERDUE', l.id) e
   ),
   combined AS (
     SELECT id FROM p1 UNION ALL SELECT id FROM p2
   )
   SELECT (SELECT ts_iso_us FROM last_p1) = '2026-11-23T01:00:00.123456Z'
      AND (SELECT count(*) FROM combined WHERE id::text LIKE '00006891-0000-4000-8000-%') = 55
      AND (SELECT count(DISTINCT id) FROM combined WHERE id::text LIKE '00006891-0000-4000-8000-%') = 55),
  'UC-166 Medium #4 microsecond ISO-8601 cursor preserves .123456Z precision across 55 tied rows with zero loss or duplicates'
);
RESET SESSION AUTHORIZATION;

ROLLBACK;

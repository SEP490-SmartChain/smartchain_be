-- Synthetic fixtures only; ORCA-EXC-WORK-001 unified exception worklist read projection.
-- Verifies priority ordering, tie-breaking, multi-page cursor stability, same-ID dedup,
-- multi-warehouse isolation, address-evidence gating, workflow step actions, hash UUIDs,
-- revoked assignments, and zero PII/financial leakage under app_user and orca_app.
BEGIN;

DELETE FROM public.exception_operations;
DELETE FROM public.operational_exceptions;

-- Ensure known active warehouse assignments for WH1 only (WH2 unassigned for Ops & Manager).
INSERT INTO public.platform_user_warehouses (id, platform_user_id, warehouse_id, revoked_at, updated_at)
VALUES
  ('00009130-0000-0000-0000-000000000002', '00000300-0000-0000-0000-000000000002', '00000400-0000-0000-0000-000000000001', NULL, now()),
  ('00009130-0000-0000-0000-000000000003', '00000300-0000-0000-0000-000000000003', '00000400-0000-0000-0000-000000000001', NULL, now())
ON CONFLICT DO NOTHING;
UPDATE public.platform_user_warehouses
SET revoked_at = NULL, updated_at = now()
WHERE platform_user_id IN ('00000300-0000-0000-0000-000000000002', '00000300-0000-0000-0000-000000000003')
  AND warehouse_id = '00000400-0000-0000-0000-000000000001';
UPDATE public.platform_user_warehouses
SET revoked_at = now(), updated_at = now()
WHERE platform_user_id IN ('00000300-0000-0000-0000-000000000002', '00000300-0000-0000-0000-000000000003')
  AND warehouse_id <> '00000400-0000-0000-0000-000000000001';

-- Orders & parcels across WH1 and WH2 (including multi-warehouse parent order).
INSERT INTO public.orders (
  id, tenant_id, external_order_code, source_channel,
  recipient_name, recipient_phone, recipient_address, to_province_code, to_ward_code,
  declared_value, cod_amount, total_amount, customer_shipping_fee, shipping_fee_payer,
  status, hold_reason, updated_at
) VALUES
  ('00009100-0000-4000-8000-000000000001', '00000100-0000-0000-0000-000000000001', 'DH-1042', 'TEST', 'PRIVATE NAME 1', '0900000001', 'PRIVATE ADDR 1', '01', '00001', 100000, 50000, 100000, 0, 'RECIPIENT', 'PACKED', NULL, now()),
  ('00009100-0000-4000-8000-000000000002', '00000100-0000-0000-0000-000000000001', 'DH-1057', 'TEST', 'PRIVATE NAME 2', '0900000002', 'PRIVATE ADDR 2', '01', '00001', 100000, 50000, 100000, 0, 'RECIPIENT', 'FAILED', 'VALIDATION_FAILED', now()),
  ('00009100-0000-4000-8000-000000000003', '00000100-0000-0000-0000-000000000001', 'DH-1058', 'TEST', 'PRIVATE NAME 3', '0900000003', 'PRIVATE ADDR 3', '01', '00001', 100000, 50000, 100000, 0, 'RECIPIENT', 'MANUAL_REVIEW', 'ALLOCATION_FAILED', now()),
  ('00009100-0000-4000-8000-000000000004', '00000100-0000-0000-0000-000000000001', 'DH-MULTI', 'TEST', 'PRIVATE NAME 4', '0900000004', 'PRIVATE ADDR 4', '01', '00001', 100000, 50000, 100000, 0, 'RECIPIENT', 'PACKED', NULL, now());

INSERT INTO public.fulfillment_orders (
  id, tenant_id, parent_order_id, warehouse_id, sequence_no, cod_amount, chargeable_weight_g, status, updated_at
) VALUES
  ('00009110-0000-4000-8000-000000000001', '00000100-0000-0000-0000-000000000001', '00009100-0000-4000-8000-000000000001', '00000400-0000-0000-0000-000000000001', 2, 0, 500, 'PACKED', now()),
  ('00009110-0000-4000-8000-000000000002', '00000100-0000-0000-0000-000000000001', '00009100-0000-4000-8000-000000000001', '00000400-0000-0000-0000-000000000001', 3, 0, 500, 'PICKING', now()),
  ('00009110-0000-4000-8000-000000000003', '00000100-0000-0000-0000-000000000001', '00009100-0000-4000-8000-000000000004', '00000400-0000-0000-0000-000000000001', 1, 0, 500, 'PACKED', now()),
  ('00009110-0000-4000-8000-000000000004', '00000100-0000-0000-0000-000000000001', '00009100-0000-4000-8000-000000000004', '00000400-0000-0000-0000-000000000002', 2, 0, 500, 'PACKED', now());

INSERT INTO public.packing_records (
  id, tenant_id, fulfillment_order_id, warehouse_id, content_verified_at, actual_weight_g, actual_length_cm, actual_width_cm, actual_height_cm, packed_by_platform_user_id, packed_at, updated_at
) VALUES
  ('00009120-0000-4000-8000-000000000001', '00000100-0000-0000-0000-000000000001', '00009110-0000-4000-8000-000000000001', '00000400-0000-0000-0000-000000000001', now(), 500, 10, 10, 10, '00000300-0000-0000-0000-000000000004', now(), now()),
  ('00009120-0000-4000-8000-000000000003', '00000100-0000-0000-0000-000000000001', '00009110-0000-4000-8000-000000000003', '00000400-0000-0000-0000-000000000001', now(), 500, 10, 10, 10, '00000300-0000-0000-0000-000000000004', now(), now());

INSERT INTO public.shipments (
  id, tenant_id, fulfillment_order_id, warehouse_id, packing_record_id, carrier_id, service_id, carrier_account_id,
  chargeable_weight_g, shipping_fee, status, tracking_number, booking_ref, booking_state, cod_amount_vnd,
  rating_snapshot, dispatch_snapshot, purchase_expected_fee_vnd, seller_freight_snapshot_vnd,
  label_url, label_retry_count, active, updated_at
) VALUES
  ('00009140-0000-4000-8000-000000000001', '00000100-0000-0000-0000-000000000001', '00009110-0000-4000-8000-000000000001', '00000400-0000-0000-0000-000000000001', '00009120-0000-4000-8000-000000000001', '00001000-0000-0000-0000-000000000001', '00001010-0000-0000-0000-000000000001', '00001020-0000-0000-0000-000000000001', 500, 19000, 'LABEL_FAILED', 'TRACK-WL-1', 'wl-book-1', 'CONFIRMED', 0, '{}', '{}', 19000, 25000, NULL, 5, true, now()),
  ('00009140-0000-4000-8000-000000000002', '00000100-0000-0000-0000-000000000001', '00009110-0000-4000-8000-000000000003', '00000400-0000-0000-0000-000000000001', '00009120-0000-4000-8000-000000000003', '00001000-0000-0000-0000-000000000001', '00001010-0000-0000-0000-000000000001', '00001020-0000-0000-0000-000000000001', 500, 19000, 'IN_TRANSIT', 'TRACK-WL-MULTI', 'wl-book-2', 'CONFIRMED', 0, '{}', '{}', 19000, 25000, 'https://example.test/label.pdf', 0, true, now());

-- Insert exceptions spanning Tiers 1..4, tied timestamps, same parcel with 2 distinct IDs,
-- hash-derived UUID, warehouse-less queue, multi-warehouse partial visibility, and WH2 isolation.
INSERT INTO public.operational_exceptions (
  id, tenant_id, warehouse_id, order_id, aggregate_type, aggregate_id,
  reason_code, status, assigned_to_platform_user_id, resolution_ref, correlation_id,
  evidence_refs, created_at, updated_at
) VALUES
  -- 1) Tier 1 overdue (earlier deadline -> rank #1), also visible to ops -> deduped to SLA + hasOperationsDetail=true
  ('11111111-2222-c333-e444-555555555501', '00000100-0000-0000-0000-000000000001', '00000400-0000-0000-0000-000000000001', '00009100-0000-4000-8000-000000000001', 'fulfillment_order', '00009110-0000-4000-8000-000000000001',
   'SLA.HANDOVER_OVERDUE', 'OPEN', NULL, NULL, 'wl-1',
   '{"deadline":"2026-12-01T07:00:00Z","readyAt":"2026-12-01T03:00:00Z","secret":"PRIVATE_EVIDENCE"}', '2026-12-01T07:05:00Z', '2026-12-01T07:05:00Z'),

  -- 2) Tier 1 overdue (later deadline, same parcel 00009110...002 in PICKING stage -> rank #2; tests 2 IDs on same order)
  ('11111111-2222-c333-e444-555555555502', '00000100-0000-0000-0000-000000000001', '00000400-0000-0000-0000-000000000001', '00009100-0000-4000-8000-000000000001', 'fulfillment_order', '00009110-0000-4000-8000-000000000002',
   'SLA.HANDOVER_OVERDUE', 'OPEN', NULL, NULL, 'wl-2',
   '{"deadline":"2026-12-01T09:00:00Z"}', '2026-12-01T07:05:00Z', '2026-12-01T07:05:00Z'),

  -- 3) Tier 2 missing label on SAME parcel 00009110...001 (distinct ID -> stays separate row!), assigned to Ops
  ('11111111-2222-c333-e444-555555555503', '00000100-0000-0000-0000-000000000001', '00000400-0000-0000-0000-000000000001', '00009100-0000-4000-8000-000000000001', 'shipment', '00009140-0000-4000-8000-000000000001',
   'DISPATCH.LABEL_RETRIES_EXHAUSTED', 'ASSIGNED', '00000300-0000-0000-0000-000000000002', NULL, 'wl-3',
   '{}', '2026-12-01T10:00:00Z', '2026-12-01T10:00:00Z'),

  -- 4) Tier 2 blocked order with VALIDATION_FAILED -> CORRECT_ADDRESS for Ops (tied timestamp with #5)
  ('11111111-2222-c333-e444-555555555504', '00000100-0000-0000-0000-000000000001', NULL, '00009100-0000-4000-8000-000000000002', 'order', '00009100-0000-4000-8000-000000000002',
   'VALIDATION_FAILED', 'OPEN', NULL, NULL, 'wl-4',
   '{}', '2026-12-01T11:00:00.123456Z', '2026-12-01T11:00:00.123456Z'),

  -- 5) Tier 2 blocked order with ALLOCATION_FAILED -> VIEW_DETAIL (not CORRECT_ADDRESS!), same timestamp as #4
  ('11111111-2222-c333-e444-555555555505', '00000100-0000-0000-0000-000000000001', NULL, '00009100-0000-4000-8000-000000000003', 'order', '00009100-0000-4000-8000-000000000003',
   'ALLOCATION_FAILED', 'OPEN', NULL, NULL, 'wl-5',
   '{}', '2026-12-01T11:00:00.123456Z', '2026-12-01T11:00:00.123456Z'),

  -- 6) Tier 3 multi-warehouse parent order SLA tracking stalled (in_sla=true, in_ops=false for WH1 Ops/Manager -> hasOperationsDetail=false, sellerName=null)
  ('11111111-2222-c333-e444-555555555506', '00000100-0000-0000-0000-000000000001', '00000400-0000-0000-0000-000000000001', NULL, 'shipment', '00009140-0000-4000-8000-000000000002',
   'SLA.TRACKING_STALLED', 'OPEN', NULL, NULL, 'wl-6',
   '{"lastProgressAt":"2026-11-29T00:00:00Z","stallHours":48}', '2026-12-01T12:00:00Z', '2026-12-01T12:00:00Z'),

  -- 7) Tier 3 warehouse-less queue failure (visible to Ops & Admin, NOT Manager)
  ('11111111-2222-c333-e444-555555555507', NULL, NULL, NULL, 'queue', '00009150-0000-4000-8000-000000000001',
   'QUEUE.FAILED', 'OPEN', NULL, NULL, 'wl-7',
   '{"queueKind":"OTHER","queueState":"FAILED"}', '2026-12-01T13:00:00Z', '2026-12-01T13:00:00Z'),

  -- 8) Tier 4 RESOLVED item (only in RESOLVED/ALL)
  ('11111111-2222-c333-e444-555555555508', '00000100-0000-0000-0000-000000000001', '00000400-0000-0000-0000-000000000001', '00009100-0000-4000-8000-000000000001', 'fulfillment_order', '00009110-0000-4000-8000-000000000001',
   'SLA.HANDOVER_OVERDUE', 'RESOLVED', NULL, 'AUTO:HANDED_OVER', 'wl-8',
   '{"deadline":"2026-11-30T07:00:00Z"}', '2026-11-30T07:05:00Z', '2026-12-02T01:00:00Z'),

  -- 9) WH2 item (outside Ops & Manager WH1 scope, visible only to Admin)
  ('11111111-2222-c333-e444-555555555509', '00000100-0000-0000-0000-000000000001', '00000400-0000-0000-0000-000000000002', '00009100-0000-4000-8000-000000000004', 'fulfillment_order', '00009110-0000-4000-8000-000000000004',
   'SLA.HANDOVER_OVERDUE', 'OPEN', NULL, NULL, 'wl-9',
   '{"deadline":"2026-11-29T07:00:00Z"}', '2026-11-29T07:05:00Z', '2026-11-29T07:05:00Z');

CREATE TEMP TABLE tmp_wl(role_name text, payload jsonb) ON COMMIT DROP;
GRANT SELECT, INSERT ON tmp_wl TO app_user, orca_app;

-- 1. Denied actors: Worker, Staff, Accountant, Seller, wrong action
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','sla_monitor',true),
 set_config('app.orca_action','exception.read',true),set_config('app.platform_user','',true),set_config('app.seller_user','',true);
SELECT orca_test_error($q$SELECT public.orca_exception_worklist('ACTIVE','ALL',NULL,NULL,NULL,NULL,NULL,50,NULL,NULL,NULL,NULL,NULL,NULL)$q$,'42501','ORCA-EXC-WORK-001 worker cannot call worklist');
RESET SESSION AUTHORIZATION;

SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000004',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','exception.read',true);
SELECT orca_test_error($q$SELECT public.orca_exception_worklist('ACTIVE','ALL',NULL,NULL,NULL,NULL,NULL,50,NULL,NULL,NULL,NULL,NULL,NULL)$q$,'42501','ORCA-EXC-WORK-001 Warehouse Staff denied');

SELECT set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true);
SELECT orca_test_error($q$SELECT public.orca_exception_worklist('ACTIVE','ALL',NULL,NULL,NULL,NULL,NULL,50,NULL,NULL,NULL,NULL,NULL,NULL)$q$,'42501','ORCA-EXC-WORK-001 Accountant denied');

SELECT set_config('app.platform_user','00000300-0000-0000-0000-000000000002',true),set_config('app.orca_action','shipment.read',true);
SELECT orca_test_error($q$SELECT public.orca_exception_worklist('ACTIVE','ALL',NULL,NULL,NULL,NULL,NULL,50,NULL,NULL,NULL,NULL,NULL,NULL)$q$,'42501','ORCA-EXC-WORK-001 wrong action denied');

-- 2. Ops Dispatcher active queue: counts, priority order, dedup, address evidence, multi-warehouse partial row, zero PII
SELECT set_config('app.orca_action','exception.read',true),set_config('app.warehouse','',true);
INSERT INTO tmp_wl SELECT 'OPS_ALL', public.orca_exception_worklist('ACTIVE','ALL',NULL,NULL,NULL,NULL,'11111111-2222-c333-e444-555555555507'::uuid,50,NULL,NULL,NULL,NULL,NULL,NULL);

SELECT orca_test_assert((SELECT (payload->'counts'->>'all')::int = 7 AND (payload->'counts'->>'mine')::int = 1 AND (payload->'counts'->>'unassigned')::int = 6 FROM tmp_wl WHERE role_name='OPS_ALL'),
 'ORCA-EXC-WORK-001 Ops sees 7 active items (1 mine, 6 unassigned), excluding WH2 and resolved');

SELECT orca_test_assert((SELECT
  (payload->'items'->0->>'id') = '11111111-2222-c333-e444-555555555501'
  AND (payload->'items'->0->>'source') = 'SLA'
  AND (payload->'items'->0->>'hasOperationsDetail')::boolean = true
  AND (payload->'items'->0->'actions'->>'primaryKind') = 'VIEW_DETAIL'
  AND (payload->'items'->1->>'id') = '11111111-2222-c333-e444-555555555502'
  AND (payload->'items'->2->>'id') = '11111111-2222-c333-e444-555555555503'
  AND (payload->'items'->2->'actions'->>'primaryKind') = 'RETRY_LABEL'
  AND (payload->'items'->3->>'id') = '11111111-2222-c333-e444-555555555504'
  AND (payload->'items'->3->'actions'->>'primaryKind') = 'CORRECT_ADDRESS'
  AND (payload->'items'->4->>'id') = '11111111-2222-c333-e444-555555555505'
  AND (payload->'items'->4->'actions'->>'primaryKind') = 'VIEW_DETAIL'
  AND (payload->'items'->5->>'id') = '11111111-2222-c333-e444-555555555506'
  AND (payload->'items'->5->>'hasOperationsDetail')::boolean = false
  AND (payload->'items'->5->>'sellerName') IS NULL
  AND (payload->'items'->5->'actions'->>'primaryKind') = 'CLAIM_SLA'
  AND (payload->'items'->6->>'id') = '11111111-2222-c333-e444-555555555507'
  AND (payload->'focusedItem'->>'id') = '11111111-2222-c333-e444-555555555507'
  FROM tmp_wl WHERE role_name='OPS_ALL'),
 'ORCA-EXC-WORK-001 Ops ranking, dedup, primaryKind, multi-wh privacy and highlight match');

SELECT orca_test_assert((SELECT payload::text NOT LIKE '%PRIVATE%' FROM tmp_wl WHERE role_name='OPS_ALL'),
 'ORCA-EXC-WORK-001 worklist leaks zero recipient PII or raw evidence');

-- Cross-warehouse highlight does NOT leak WH2 item to WH1 Ops
SELECT orca_test_assert((SELECT (public.orca_exception_worklist('ACTIVE','ALL',NULL,NULL,NULL,NULL,'11111111-2222-c333-e444-555555555509'::uuid,50,NULL,NULL,NULL,NULL,NULL,NULL)->'focusedItem') IS NULL),
 'ORCA-EXC-WORK-001 highlight outside operator scope returns null');

-- Multi-page keyset pagination (limit=2) returns all 7 unique IDs with consistent counts
INSERT INTO tmp_wl SELECT 'OPS_P1', public.orca_exception_worklist('ACTIVE','ALL',NULL,NULL,NULL,NULL,NULL,2,NULL,NULL,NULL,NULL,NULL,NULL);
INSERT INTO tmp_wl SELECT 'OPS_P2', public.orca_exception_worklist('ACTIVE','ALL',NULL,NULL,NULL,NULL,NULL,2,'PRIORITY',
  (SELECT (payload->'items'->1->>'priorityTier')::int FROM tmp_wl WHERE role_name='OPS_P1'),
  (SELECT (payload->'items'->1->>'_cursorPrimaryTsUs')::timestamptz FROM tmp_wl WHERE role_name='OPS_P1'),
  (SELECT (payload->'items'->1->>'_cursorCreatedAtUs')::timestamptz FROM tmp_wl WHERE role_name='OPS_P1'),
  (SELECT (payload->'items'->1->>'_cursorUpdatedAtUs')::timestamptz FROM tmp_wl WHERE role_name='OPS_P1'),
  (SELECT (payload->'items'->1->>'id')::uuid FROM tmp_wl WHERE role_name='OPS_P1'));
INSERT INTO tmp_wl SELECT 'OPS_P3', public.orca_exception_worklist('ACTIVE','ALL',NULL,NULL,NULL,NULL,NULL,2,'PRIORITY',
  (SELECT (payload->'items'->1->>'priorityTier')::int FROM tmp_wl WHERE role_name='OPS_P2'),
  (SELECT (payload->'items'->1->>'_cursorPrimaryTsUs')::timestamptz FROM tmp_wl WHERE role_name='OPS_P2'),
  (SELECT (payload->'items'->1->>'_cursorCreatedAtUs')::timestamptz FROM tmp_wl WHERE role_name='OPS_P2'),
  (SELECT (payload->'items'->1->>'_cursorUpdatedAtUs')::timestamptz FROM tmp_wl WHERE role_name='OPS_P2'),
  (SELECT (payload->'items'->1->>'id')::uuid FROM tmp_wl WHERE role_name='OPS_P2'));
INSERT INTO tmp_wl SELECT 'OPS_P4', public.orca_exception_worklist('ACTIVE','ALL',NULL,NULL,NULL,NULL,NULL,2,'PRIORITY',
  (SELECT (payload->'items'->1->>'priorityTier')::int FROM tmp_wl WHERE role_name='OPS_P3'),
  (SELECT (payload->'items'->1->>'_cursorPrimaryTsUs')::timestamptz FROM tmp_wl WHERE role_name='OPS_P3'),
  (SELECT (payload->'items'->1->>'_cursorCreatedAtUs')::timestamptz FROM tmp_wl WHERE role_name='OPS_P3'),
  (SELECT (payload->'items'->1->>'_cursorUpdatedAtUs')::timestamptz FROM tmp_wl WHERE role_name='OPS_P3'),
  (SELECT (payload->'items'->1->>'id')::uuid FROM tmp_wl WHERE role_name='OPS_P3'));

SELECT orca_test_assert((
  SELECT count(DISTINCT x.id) = 7 AND count(*) = 7
  FROM (
    SELECT jsonb_array_elements(payload->'items')->>'id' AS id
    FROM tmp_wl
    WHERE role_name IN ('OPS_P1','OPS_P2','OPS_P3','OPS_P4')
  ) x
), 'ORCA-EXC-WORK-001 keyset pagination covers all 7 IDs once across pages');

-- 3. Warehouse Manager: sees WH1 items only (not queue, not orders without WH), opens workflow steps on overdue handover
SELECT set_config('app.platform_user','00000300-0000-0000-0000-000000000003',true);
INSERT INTO tmp_wl SELECT 'MGR_ALL', public.orca_exception_worklist('ACTIVE','ALL',NULL,NULL,NULL,NULL,NULL,50,NULL,NULL,NULL,NULL,NULL,NULL);
SELECT orca_test_assert((SELECT
  (payload->'counts'->>'all')::int = 4
  AND (payload->'items'->0->'actions'->>'primaryKind') = 'OPEN_WORKFLOW_STEP'
  AND (payload->'items'->0->'actions'->>'workflowStep') = 'HANDOVER'
  AND (payload->'items'->1->'actions'->>'primaryKind') = 'OPEN_WORKFLOW_STEP'
  AND (payload->'items'->1->'actions'->>'workflowStep') = 'PICKING'
  AND (payload->'items'->2->'actions'->>'primaryKind') = 'VIEW_DETAIL'
  AND (payload->'items'->3->'actions'->>'primaryKind') = 'VIEW_DETAIL'
  FROM tmp_wl WHERE role_name='MGR_ALL'),
 'ORCA-EXC-WORK-001 Manager sees 4 WH1 items and OPEN_WORKFLOW_STEP for handover/picking');

-- 4. ORCA_ADMIN sees WH2 item as well (8 total active)
SELECT set_config('app.platform_user','00000300-0000-0000-0000-000000000001',true);
INSERT INTO tmp_wl SELECT 'ADMIN_ALL', public.orca_exception_worklist('ACTIVE','ALL',NULL,NULL,NULL,NULL,NULL,50,NULL,NULL,NULL,NULL,NULL,NULL);
SELECT orca_test_assert((SELECT (payload->'counts'->>'all')::int = 8 AND (payload->'items'->0->>'id') = '11111111-2222-c333-e444-555555555509' FROM tmp_wl WHERE role_name='ADMIN_ALL'),
 'ORCA-EXC-WORK-001 Admin sees all 8 active items across WH1 and WH2');

-- 5. RESOLVED state filter works
SELECT orca_test_assert((SELECT (public.orca_exception_worklist('RESOLVED','ALL',NULL,NULL,NULL,NULL,NULL,50,NULL,NULL,NULL,NULL,NULL,NULL)->'items'->0->>'id') = '11111111-2222-c333-e444-555555555508'),
 'ORCA-EXC-WORK-001 RESOLVED state returns resolved item sorted by updatedAt desc');

-- 6. Revoked Manager assignment fails closed with 42501
RESET SESSION AUTHORIZATION;
UPDATE public.platform_user_warehouses SET revoked_at = now() WHERE platform_user_id = '00000300-0000-0000-0000-000000000003';
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000003',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','exception.read',true);
SELECT orca_test_error($q$SELECT public.orca_exception_worklist('ACTIVE','ALL',NULL,NULL,NULL,NULL,NULL,50,NULL,NULL,NULL,NULL,NULL,NULL)$q$,'42501','ORCA-EXC-WORK-001 revoked Manager assignment denied');
RESET SESSION AUTHORIZATION;

-- 7. Restricted orca_app principal also executes cleanly
SET SESSION AUTHORIZATION orca_app;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000001',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','exception.read',true);
SELECT orca_test_assert((SELECT (public.orca_exception_worklist('ACTIVE','ALL',NULL,NULL,NULL,NULL,NULL,50,NULL,NULL,NULL,NULL,NULL,NULL)->'counts'->>'all')::int = 8),
 'ORCA-EXC-WORK-001 orca_app principal reads worklist cleanly');
RESET SESSION AUTHORIZATION;

-- 8. NULL orders.hold_reason with ALLOCATION_FAILED/MANUAL_REVIEW emits strict boolean false (never SQL NULL) and scoped sellerId
INSERT INTO public.orders (
  id, tenant_id, external_order_code, source_channel,
  recipient_name, recipient_phone, recipient_address, to_province_code, to_ward_code,
  declared_value, cod_amount, total_amount, customer_shipping_fee, shipping_fee_payer,
  status, hold_reason, updated_at
) VALUES
  ('00009100-0000-4000-8000-000000000005', '00000100-0000-0000-0000-000000000001', 'DH-NULL-HOLD', 'TEST', 'PRIVATE NAME 5', '0900000005', 'PRIVATE ADDR 5', '01', '00001', 100000, 50000, 100000, 0, 'RECIPIENT', 'MANUAL_REVIEW', NULL, now());

INSERT INTO public.operational_exceptions (
  id, tenant_id, warehouse_id, order_id, aggregate_type, aggregate_id,
  reason_code, status, assigned_to_platform_user_id, resolution_ref, correlation_id,
  evidence_refs, created_at, updated_at
) VALUES
  ('11111111-2222-c333-e444-555555555510', '00000100-0000-0000-0000-000000000001', NULL, '00009100-0000-4000-8000-000000000005', 'order', '00009100-0000-4000-8000-000000000005',
   'ALLOCATION_FAILED', 'OPEN', NULL, NULL, 'wl-10',
   '{}', '2026-12-01T11:30:00Z', '2026-12-01T11:30:00Z');

SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000002',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','exception.read',true),set_config('app.warehouse','',true);
SELECT orca_test_assert((
  WITH wl AS (
    SELECT public.orca_exception_worklist('ACTIVE','ALL',NULL,NULL,NULL,NULL,'11111111-2222-c333-e444-555555555510'::uuid,50,NULL,NULL,NULL,NULL,NULL,NULL) AS payload
  ),
  null_hold_item AS (
    SELECT payload->'focusedItem' AS item FROM wl
  ),
  handover_item AS (
    SELECT payload->'items'->0 AS item FROM wl
  ),
  multi_wh_item AS (
    SELECT elem AS item
    FROM wl, jsonb_array_elements(payload->'items') AS elem
    WHERE elem->>'id' = '11111111-2222-c333-e444-555555555506'
  )
  SELECT
    jsonb_typeof(nh.item->'hasAddressErrorEvidence') = 'boolean'
    AND (nh.item->>'hasAddressErrorEvidence')::boolean = false
    AND jsonb_typeof(nh.item->'actions'->'canCorrectAddress') = 'boolean'
    AND (nh.item->'actions'->>'canCorrectAddress')::boolean = false
    AND (nh.item->'actions'->>'primaryKind') = 'VIEW_DETAIL'
    AND (ho.item->>'sellerId') = '00000100-0000-0000-0000-000000000001'
    AND (mw.item->'sellerId') = 'null'::jsonb
  FROM null_hold_item nh, handover_item ho, multi_wh_item mw
), 'ORCA-EXC-WORK-001 NULL hold_reason returns boolean false and sellerId respects scope');
RESET SESSION AUTHORIZATION;

ROLLBACK;

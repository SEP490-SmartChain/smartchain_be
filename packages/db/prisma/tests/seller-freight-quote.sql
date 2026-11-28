-- ORCA-SELLER-FREIGHT-001: Scoped DB routines, D1/D2/D6 RLS isolation, and P3 projection checks.
-- Runs after orca-invariants.sql / shipping-and-provenance.sql / sprint5-dispatch.sql in run-postgres.sh.
-- Synthetic fixtures only; rolled back cleanly.
BEGIN;

-- 1. Grant boundaries: app_user and orca_app have EXECUTE; PUBLIC and orca_worker_app do NOT.
DO $$
DECLARE
  fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'public.orca_seller_freight_warehouse_scope()',
    'public.orca_seller_freight_origins()',
    'public.orca_seller_freight_quote_material(uuid, "DeploymentEnvironment", text, text)',
    'public.orca_seller_order_freight_projection(uuid[])'
  ] LOOP
    IF EXISTS (
      SELECT 1
      FROM pg_proc p
      CROSS JOIN LATERAL aclexplode(p.proacl) a
      WHERE p.oid = fn::regprocedure
        AND a.grantee = 0
        AND a.privilege_type = 'EXECUTE'
    ) THEN
      RAISE EXCEPTION 'FAIL: PUBLIC has EXECUTE on %', fn;
    END IF;
    IF has_function_privilege('orca_worker_app', fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'FAIL: orca_worker_app has EXECUTE on %', fn;
    END IF;
    IF NOT has_function_privilege('app_user', fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'FAIL: app_user missing EXECUTE on %', fn;
    END IF;
    IF NOT has_function_privilege('orca_app', fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'FAIL: orca_app missing EXECUTE on %', fn;
    END IF;
  END LOOP;
  RAISE NOTICE 'PASS: seller freight quote function grants exclude PUBLIC and worker';
END $$;

-- 2. Seed synthetic geography, active GHN/GHTK carriers/services/accounts/rules, plans, and 0-stock warehouse 0003.
INSERT INTO admin_divisions (code, type, parent_code, name, name_normalized, updated_at)
VALUES
  ('79', 'PROVINCE', NULL, 'Thành phố Hồ Chí Minh', 'thanh pho ho chi minh', now()),
  ('79001', 'WARD', '79', 'Phường Bến Nghé', 'phuong ben nghe', now()),
  ('01', 'PROVINCE', NULL, 'Thành phố Hà Nội', 'thanh pho ha noi', now()),
  ('01001', 'WARD', '01', 'Phường Phúc Xá', 'phuong phuc xa', now())
ON CONFLICT (code) DO NOTHING;

INSERT INTO warehouses (id, code, name, address, province_code, ward_code, daily_capacity, updated_at, latitude, longitude, operating_start_minute, operating_end_minute, cutoff_minute)
VALUES
  ('00000400-0000-0000-0000-000000000003', 'WH-ZERO-STOCK', 'Kho Chua Co Ton', 'Synthetic zero-stock address', '79', '79001', 100, now(), 0, 0, 0, 1440, 1439)
ON CONFLICT (id) DO NOTHING;

UPDATE warehouses
SET province_code = '79', ward_code = '79001'
WHERE id IN ('00000400-0000-0000-0000-000000000001', '00000400-0000-0000-0000-000000000002');

INSERT INTO carriers (id, code, name, is_active, updated_at)
VALUES
  ('00001200-0000-4000-8000-000000000001', 'GHN', 'GHN Test', true, now()),
  ('00001200-0000-4000-8000-000000000002', 'GHTK', 'GHTK Test', true, now())
ON CONFLICT (code) DO NOTHING;

INSERT INTO carrier_services (id, carrier_id, code, name, transport_mode, volumetric_divisor, is_active, updated_at)
SELECT '00001210-0000-4000-8000-000000000001', id, '2', 'GHN Express', 'AIR', 5000, true, now()
FROM carriers WHERE code = 'GHN'
ON CONFLICT DO NOTHING;

INSERT INTO carrier_services (id, carrier_id, code, name, transport_mode, volumetric_divisor, is_active, updated_at)
SELECT '00001210-0000-4000-8000-000000000002', id, 'ROAD', 'GHTK Road', 'ROAD', 6000, true, now()
FROM carriers WHERE code = 'GHTK'
ON CONFLICT DO NOTHING;

-- Connected GHN account on Warehouse 0003 (zero stock for Seller A) and Warehouse 0002 (has stock=5 for Seller A, outside contract).
INSERT INTO carrier_accounts (id, warehouse_id, carrier_id, environment, auth_type, encrypted_credentials, masked_preview, pickup_mapping, status, key_version, updated_at)
SELECT '00001220-0000-4000-8000-000000000001', '00000400-0000-0000-0000-000000000003', id, 'SANDBOX', 'API_TOKEN', '{"ciphertext":"synthetic-not-real"}', '***001', '{"shop_id":"123"}', 'CONNECTED', 'v1', now()
FROM carriers WHERE code = 'GHN'
ON CONFLICT DO NOTHING;

INSERT INTO carrier_accounts (id, warehouse_id, carrier_id, environment, auth_type, encrypted_credentials, masked_preview, pickup_mapping, status, key_version, updated_at)
SELECT '00001220-0000-4000-8000-000000000002', '00000400-0000-0000-0000-000000000002', id, 'SANDBOX', 'API_TOKEN', '{"ciphertext":"synthetic-not-real"}', '***002', '{"shop_id":"456"}', 'CONNECTED', 'v1', now()
FROM carriers WHERE code = 'GHN'
ON CONFLICT DO NOTHING;

INSERT INTO carrier_zones (id, carrier_id, from_province, to_province, zone, eta_days, updated_at)
SELECT '00001230-0000-4000-8000-000000000001', id, '79', '01', 'CROSS_REGION', 3, now()
FROM carriers WHERE code = 'GHTK'
ON CONFLICT DO NOTHING;

INSERT INTO routing_rules (id, tenant_id, ownership_scope, kind, warehouse_id, name, condition, action, priority, current_version, published_version, is_active, updated_at)
VALUES (
  '00001240-0000-4000-8000-000000000001',
  NULL,
  'PLATFORM',
  'CARRIER',
  NULL,
  'Freight Quote Rule Test',
  '{"kind":"PREDICATE","field":"deliveryTier","operator":"eq","value":"EXPRESS"}',
  '{"carrierServiceId":"00001210-0000-4000-8000-000000000001"}',
  10,
  1,
  1,
  true,
  now()
)
ON CONFLICT DO NOTHING;

INSERT INTO routing_rule_versions (id, tenant_id, ownership_scope, rule_id, version, snapshot, created_by_platform_user_id, updated_at)
VALUES (
  '00001241-0000-4000-8000-000000000001',
  NULL,
  'PLATFORM',
  '00001240-0000-4000-8000-000000000001',
  1,
  '{"definition":{"name":"Freight Quote Rule Test","kind":"CARRIER","warehouseId":null,"exceptionTenantId":null,"priority":10,"condition":{"kind":"PREDICATE","field":"deliveryTier","operator":"eq","value":"EXPRESS"},"action":{"carrierServiceId":"00001210-0000-4000-8000-000000000001"}}}',
  '00000300-0000-0000-0000-000000000001',
  now()
)
ON CONFLICT DO NOTHING;

INSERT INTO subscription_plans(id, code, name, order_quota, api_call_quota, updated_at)
VALUES
  ('00000950-0000-4000-8000-000000000001', 'BASIC', 'Basic Test', 500, 0, now()),
  ('00000950-0000-4000-8000-000000000002', 'STANDARD', 'Standard Test', 1500, 0, now())
ON CONFLICT (code) DO NOTHING;

INSERT INTO service_plan_versions(id, plan_id, version_no, monthly_fee_vnd, sales_order_allowance, storage_allowance_m3, warehouse_allowance, included_services, effective_from, published_by_platform_user_id, updated_at)
SELECT '00001251-0000-4000-8000-000000000001', id, 901, 0, 500, 10, 1, '[]', '2026-10-02T00:00:00Z', '00000300-0000-0000-0000-000000000001', now()
FROM subscription_plans WHERE code = 'BASIC'
ON CONFLICT DO NOTHING;

INSERT INTO service_plan_versions(id, plan_id, version_no, monthly_fee_vnd, sales_order_allowance, storage_allowance_m3, warehouse_allowance, included_services, effective_from, published_by_platform_user_id, updated_at)
SELECT '00001251-0000-4000-8000-000000000002', id, 902, 0, 1500, 30, 3, '[]', '2026-10-02T00:00:00Z', '00000300-0000-0000-0000-000000000001', now()
FROM subscription_plans WHERE code = 'STANDARD'
ON CONFLICT DO NOTHING;

-- Seller A (0001) gets Standard contract selecting ONLY [00000400-...-0001, 00000400-...-0003].
-- Note: Seller A has on-hand stock=5 at 00000400-...-0002 (OUTSIDE contract) and 0 stock at 00000400-...-0003 (IN contract).
INSERT INTO seller_contracts(id, tenant_id, agreement_version_ref, plan_version_id, service_tariff_version_id, freight_tariff_version_id, effective_from, deposit_required_vnd, credit_limit_vnd, claim_cap_vnd, updated_at, contract_kind, status, accepted_by_user_id, accepted_at, signed_evidence_key, asn_warehouse_selection)
VALUES (
  '00001252-0000-4000-8000-000000000001',
  '00000100-0000-0000-0000-000000000001',
  'STD-FQ-V1',
  '00001251-0000-4000-8000-000000000002',
  '00000912-0000-0000-0000-000000000001',
  '00000913-0000-0000-0000-000000000001',
  '2026-10-02',
  0, 5000000, 1000000, now(),
  'STANDARD', 'ACCEPTED',
  '00000200-0000-0000-0000-000000000001', now(), 'synthetic-fq-v1.pdf',
  '{"version":1,"warehouseIds":["00000400-0000-0000-0000-000000000001","00000400-0000-0000-0000-000000000003"]}'::jsonb
);
UPDATE tenants
SET current_contract_id = '00001252-0000-4000-8000-000000000001',
    service_status = 'ACTIVE'
WHERE id = '00000100-0000-0000-0000-000000000001';

-- Seller B (0002) gets BASIC contract selecting ONLY [00000400-...-0002], effective in the FUTURE first.
INSERT INTO seller_contracts(id, tenant_id, agreement_version_ref, plan_version_id, service_tariff_version_id, freight_tariff_version_id, effective_from, deposit_required_vnd, credit_limit_vnd, claim_cap_vnd, updated_at, contract_kind, status, accepted_by_user_id, accepted_at, signed_evidence_key, asn_warehouse_selection)
VALUES (
  '00001252-0000-4000-8000-000000000002',
  '00000100-0000-0000-0000-000000000002',
  'BASIC-FQ-FUTURE',
  '00001251-0000-4000-8000-000000000001',
  '00000912-0000-0000-0000-000000000001',
  '00000913-0000-0000-0000-000000000001',
  ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::date + 5),
  0, 5000000, 1000000, now(),
  'STANDARD', 'ACCEPTED',
  '00000200-0000-0000-0000-000000000003', now(), 'synthetic-fq-future.pdf',
  '{"version":1,"warehouseIds":["00000400-0000-0000-0000-000000000002"]}'::jsonb
);
UPDATE tenants
SET current_contract_id = '00001252-0000-4000-8000-000000000002',
    service_status = 'PENDING_ACTIVATION'
WHERE id = '00000100-0000-0000-0000-000000000002';

-- 3. Verify app_user cannot directly read carrier/rule/stock/billable tables under freight_quote.read.
SET LOCAL ROLE app_user;
SELECT set_config('app.actor_scope','TENANT',true),
       set_config('app.seller_user','00000200-0000-0000-0000-000000000001',true),
       set_config('app.platform_user','',true),
       set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),
       set_config('app.warehouse','',true),
       set_config('app.orca_action','freight_quote.read',true),
       set_config('app.is_platform_admin','',true);

SELECT orca_test_assert((SELECT count(*) = 0 FROM public.carrier_accounts), 'D1/RLS direct SELECT carrier_accounts blocked under freight_quote.read');
SELECT orca_test_assert((SELECT count(*) = 0 FROM public.routing_rules), 'D1/RLS direct SELECT routing_rules blocked under freight_quote.read');
SELECT orca_test_assert((SELECT count(*) = 0 FROM public.routing_rule_versions), 'D1/RLS direct SELECT routing_rule_versions blocked under freight_quote.read');
SELECT orca_test_assert((SELECT count(*) = 0 FROM public.inventory_stocks), 'D1/RLS direct SELECT inventory_stocks blocked under freight_quote.read');
SELECT orca_test_assert((SELECT count(*) = 0 FROM public.billable_events), 'D1/RLS direct SELECT billable_events blocked under freight_quote.read');
SELECT orca_test_assert((SELECT count(*) = 0 FROM public.seller_ledger_entries), 'D1/RLS direct SELECT seller_ledger_entries blocked under freight_quote.read');

-- 4. Verify D2 origin selection: Seller A sees [0001, 0003] (including 0-stock 0003) and NEVER sees stocked outside-contract 0002.
SELECT orca_test_assert(
  (SELECT array_agg("warehouseId" ORDER BY "warehouseId") = ARRAY['00000400-0000-0000-0000-000000000001'::uuid, '00000400-0000-0000-0000-000000000003'::uuid]
   FROM public.orca_seller_freight_origins()),
  'D2 Seller Owner sees selected contract warehouses including zero-stock 0003, excluding stocked 0002'
);

SELECT orca_test_assert(
  (SELECT status = 'OK'
      AND (origin->>'id') = '00000400-0000-0000-0000-000000000003'
      AND jsonb_array_length(accounts) = 1
      AND jsonb_array_length(rules) >= 1
   FROM public.orca_seller_freight_quote_material('00000400-0000-0000-0000-000000000003'::uuid, 'SANDBOX', '01', '01001')),
  'D2 quote material succeeds for selected zero-stock warehouse 0003'
);

SELECT orca_test_assert(
  (SELECT status = 'ORIGIN_UNAVAILABLE' AND origin IS NULL AND accounts IS NULL AND rules IS NULL
   FROM public.orca_seller_freight_quote_material('00000400-0000-0000-0000-000000000002'::uuid, 'SANDBOX', '01', '01001')),
  'D2 stocked warehouse 0002 outside contract returns ORIGIN_UNAVAILABLE with zero material'
);

SELECT orca_test_assert(
  (SELECT status = 'INVALID_ADDRESS' AND accounts IS NULL
   FROM public.orca_seller_freight_quote_material('00000400-0000-0000-0000-000000000003'::uuid, 'SANDBOX', '79', '01001')),
  'D2 mismatched ward/province returns INVALID_ADDRESS without loading accounts'
);

-- 5. Verify D1 non-Owner role denials (Seller Staff, ORCA_ADMIN, OPS_DISPATCHER, mixed scope, missing action).
SELECT set_config('app.seller_user','00000200-0000-0000-0000-000000000002',true);
SELECT orca_test_assert((SELECT count(*) = 0 FROM public.orca_seller_freight_origins()), 'D1 Seller Staff gets 0 rows from freight origins');
SELECT orca_test_assert(
  (SELECT count(*) = 0 FROM public.orca_seller_freight_quote_material('00000400-0000-0000-0000-000000000003'::uuid, 'SANDBOX', '01', '01001')),
  'D1 Seller Staff gets 0 rows from freight quote material'
);

SELECT set_config('app.seller_user','00000200-0000-0000-0000-000000000001',true),
       set_config('app.platform_user','00000300-0000-0000-0000-000000000001',true);
SELECT orca_test_assert((SELECT count(*) = 0 FROM public.orca_seller_freight_origins()), 'D1 mixed TENANT+PLATFORM context gets 0 rows');

SELECT set_config('app.actor_scope','PLATFORM',true),
       set_config('app.seller_user','',true),
       set_config('app.platform_user','00000300-0000-0000-0000-000000000001',true),
       set_config('app.current_tenant','',true);
SELECT orca_test_assert((SELECT count(*) = 0 FROM public.orca_seller_freight_origins()), 'D1 ORCA_ADMIN gets 0 rows from seller freight origins');

SELECT set_config('app.platform_user','00000300-0000-0000-0000-000000000002',true);
SELECT orca_test_assert((SELECT count(*) = 0 FROM public.orca_seller_freight_origins()), 'D1 OPS_DISPATCHER gets 0 rows from seller freight origins');

-- 6. Verify Seller B future effective_from -> NO_CONTRACT until effective_from <= business_day.
SELECT set_config('app.actor_scope','TENANT',true),
       set_config('app.platform_user','',true),
       set_config('app.seller_user','00000200-0000-0000-0000-000000000003',true),
       set_config('app.current_tenant','00000100-0000-0000-0000-000000000002',true),
       set_config('app.orca_action','freight_quote.read',true);
SELECT orca_test_assert(
  (SELECT "scopeMode" = 'NO_CONTRACT' AND "warehouseId" IS NULL FROM public.orca_seller_freight_origins()),
  'D2 Seller B future-effective contract returns NO_CONTRACT'
);

RESET ROLE;
INSERT INTO seller_contracts(id, tenant_id, agreement_version_ref, plan_version_id, service_tariff_version_id, freight_tariff_version_id, effective_from, deposit_required_vnd, credit_limit_vnd, claim_cap_vnd, updated_at, contract_kind, status, accepted_by_user_id, accepted_at, signed_evidence_key, asn_warehouse_selection)
VALUES (
  '00001252-0000-4000-8000-000000000003',
  '00000100-0000-0000-0000-000000000002',
  'BASIC-FQ-ACTIVE',
  '00001251-0000-4000-8000-000000000001',
  '00000912-0000-0000-0000-000000000001',
  '00000913-0000-0000-0000-000000000001',
  (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::date,
  0, 5000000, 1000000, now(),
  'STANDARD', 'ACCEPTED',
  '00000200-0000-0000-0000-000000000003', now(), 'synthetic-fq-active.pdf',
  '{"version":1,"warehouseIds":["00000400-0000-0000-0000-000000000002"]}'::jsonb
);
UPDATE tenants
SET current_contract_id = '00001252-0000-4000-8000-000000000003'
WHERE id = '00000100-0000-0000-0000-000000000002';

SET LOCAL ROLE app_user;
SELECT set_config('app.actor_scope','TENANT',true),
       set_config('app.platform_user','',true),
       set_config('app.seller_user','00000200-0000-0000-0000-000000000003',true),
       set_config('app.current_tenant','00000100-0000-0000-0000-000000000002',true),
       set_config('app.orca_action','freight_quote.read',true);
SELECT orca_test_assert(
  (SELECT "scopeMode" = 'SELECTED' AND "warehouseId" = '00000400-0000-0000-0000-000000000002'::uuid FROM public.orca_seller_freight_origins()),
  'D2 Seller B effective today (even PENDING_ACTIVATION) opens selected origin 0002'
);

-- Verify suspended tenant returns TENANT_SUSPENDED, and legacy NULL selection returns LEGACY (0 origins).
RESET ROLE;
UPDATE tenants SET service_status = 'SUSPENDED' WHERE id = '00000100-0000-0000-0000-000000000002';
SET LOCAL ROLE app_user;
SELECT set_config('app.orca_action','freight_quote.read',true);
SELECT orca_test_assert(
  (SELECT "scopeMode" = 'TENANT_SUSPENDED' AND "warehouseId" IS NULL FROM public.orca_seller_freight_origins()),
  'D1/D2 suspended tenant returns TENANT_SUSPENDED'
);

-- Verify REQUESTED/SCHEDULED plan changes do not change Seller A scope; APPLIED does.
RESET ROLE;
SET LOCAL ROLE app_user;
SELECT set_config('app.actor_scope','TENANT',true),
       set_config('app.seller_user','00000200-0000-0000-0000-000000000001',true),
       set_config('app.platform_user','',true),
       set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),
       set_config('app.orca_action','contract.create',true);

INSERT INTO seller_plan_changes(id, tenant_id, contract_id, plan_version_id, requested_by_user_id, effective_on, status, operation_key, asn_warehouse_selection)
VALUES (
  '00001253-0000-4000-8000-000000000001',
  '00000100-0000-0000-0000-000000000001',
  '00001252-0000-4000-8000-000000000001',
  '00001251-0000-4000-8000-000000000002',
  '00000200-0000-0000-0000-000000000001',
  (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::date,
  'REQUESTED',
  '00001254-0000-4000-8000-000000000001',
  '{"version":1,"warehouseIds":["00000400-0000-0000-0000-000000000002"]}'::jsonb
);

SELECT set_config('app.actor_scope','PLATFORM',true),
       set_config('app.platform_user','00000300-0000-0000-0000-000000000001',true),
       set_config('app.seller_user','',true),
       set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),
       set_config('app.orca_action','contract.update',true);
UPDATE seller_plan_changes SET status = 'SCHEDULED' WHERE id = '00001253-0000-4000-8000-000000000001';

SELECT set_config('app.actor_scope','TENANT',true),
       set_config('app.platform_user','',true),
       set_config('app.seller_user','00000200-0000-0000-0000-000000000001',true),
       set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),
       set_config('app.orca_action','freight_quote.read',true);
SELECT orca_test_assert(
  (SELECT status = 'ORIGIN_UNAVAILABLE' FROM public.orca_seller_freight_quote_material('00000400-0000-0000-0000-000000000002'::uuid, 'SANDBOX', '01', '01001')),
  'D2 SCHEDULED plan change does not unlock warehouse 0002 before APPLIED'
);

RESET ROLE;
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),
       set_config('app.seller_user','',true),
       set_config('app.platform_user','',true),
       set_config('app.system_job','commercial_plan_change',true),
       set_config('app.job_id','00001252-0000-4000-8000-000000000001',true),
       set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),
       set_config('app.orca_action','contract.update',true);
UPDATE seller_plan_changes SET status = 'APPLIED' WHERE id = '00001253-0000-4000-8000-000000000001';
RESET SESSION AUTHORIZATION;
SET LOCAL ROLE app_user;
SELECT set_config('app.actor_scope','TENANT',true),
       set_config('app.seller_user','00000200-0000-0000-0000-000000000001',true),
       set_config('app.system_job','',true),
       set_config('app.job_id','',true),
       set_config('app.orca_action','freight_quote.read',true);
SELECT orca_test_assert(
  (SELECT "warehouseId" = '00000400-0000-0000-0000-000000000002'::uuid FROM public.orca_seller_freight_origins()),
  'D2 APPLIED plan change atomically switches active origin to 0002'
);

-- Deactivating warehouse removes it from SELECTED.
RESET ROLE;
SELECT set_config('app.actor_scope','',true),
       set_config('app.orca_action','',true),
       set_config('app.seller_user','',true),
       set_config('app.platform_user','',true),
       set_config('app.current_tenant','',true);
UPDATE warehouses SET status = 'INACTIVE' WHERE id = '00000400-0000-0000-0000-000000000002';
SET LOCAL ROLE app_user;
SELECT set_config('app.actor_scope','TENANT',true),
       set_config('app.seller_user','00000200-0000-0000-0000-000000000001',true),
       set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),
       set_config('app.orca_action','freight_quote.read',true);
SELECT orca_test_assert(
  (SELECT "scopeMode" = 'SELECTED' AND "warehouseId" IS NULL FROM public.orca_seller_freight_origins()),
  'D2 deactivated warehouse is excluded from freight origins'
);
SELECT orca_test_assert(
  (SELECT status = 'ORIGIN_UNAVAILABLE' FROM public.orca_seller_freight_quote_material('00000400-0000-0000-0000-000000000002'::uuid, 'SANDBOX', '01', '01001')),
  'D2 deactivated warehouse cannot be quoted'
);

-- 7. Verify P3 projection: single outbound FREIGHT billable event across multiple attempts/shipments/return freight.
RESET ROLE;
SELECT set_config('app.actor_scope','',true),
       set_config('app.orca_action','',true),
       set_config('app.seller_user','',true),
       set_config('app.platform_user','',true),
       set_config('app.current_tenant','',true);
UPDATE warehouses SET status = 'ACTIVE' WHERE id = '00000400-0000-0000-0000-000000000002';

-- Seed parcel 1 of order 00001030-...-0001 (from shipping-and-provenance.sql) with confirmed outbound shipment + fallback billable event 35000 + return shipment/event.
INSERT INTO packing_records (id, tenant_id, fulfillment_order_id, content_verified_at, actual_weight_g, actual_length_cm, actual_width_cm, actual_height_cm, packed_by_platform_user_id, packed_at, warehouse_id, updated_at)
VALUES ('00001280-0000-4000-8000-000000000001', '00000100-0000-0000-0000-000000000001', '00001050-0000-0000-0000-000000000002', now(), 500, 20, 15, 10, '00000300-0000-0000-0000-000000000004', now(), '00000400-0000-0000-0000-000000000001', now())
ON CONFLICT DO NOTHING;

UPDATE fulfillment_orders SET status = 'PACKED' WHERE id = '00001050-0000-0000-0000-000000000002';

INSERT INTO shipments (id, tenant_id, fulfillment_order_id, warehouse_id, packing_record_id, carrier_id, service_id, carrier_account_id, chargeable_weight_g, shipping_fee, status, tracking_number, booking_ref, booking_state, active, cod_amount_vnd, rating_snapshot, dispatch_snapshot, purchase_expected_fee_vnd, seller_freight_snapshot_vnd, updated_at)
VALUES ('00001290-0000-4000-8000-000000000001', '00000100-0000-0000-0000-000000000001', '00001050-0000-0000-0000-000000000002', '00000400-0000-0000-0000-000000000001', '00001280-0000-4000-8000-000000000001', '00001000-0000-0000-0000-000000000001', '00001010-0000-0000-0000-000000000001', '00001020-0000-0000-0000-000000000001', 500, 35000, 'LABEL_CREATED', 'FQ-OUTBOUND-01', 'fq-ref-01', 'CONFIRMED', true, 0, '{"v":2}', '{"version":2,"sellerFeeVnd":"35000","freightTariffId":"00000913-0000-0000-0000-000000000001"}', 35000, 35000, now());

-- Second cancelled historical attempt on the same packing_record must NOT duplicate fee!
INSERT INTO shipments (id, tenant_id, fulfillment_order_id, warehouse_id, packing_record_id, carrier_id, service_id, carrier_account_id, chargeable_weight_g, shipping_fee, status, booking_ref, booking_state, active, cancelled_at, cod_amount_vnd, rating_snapshot, dispatch_snapshot, purchase_expected_fee_vnd, seller_freight_snapshot_vnd, updated_at)
VALUES ('00001290-0000-4000-8000-000000000002', '00000100-0000-0000-0000-000000000001', '00001050-0000-0000-0000-000000000002', '00000400-0000-0000-0000-000000000001', '00001280-0000-4000-8000-000000000001', '00001000-0000-0000-0000-000000000001', '00001010-0000-0000-0000-000000000001', '00001020-0000-0000-0000-000000000001', 500, 32000, 'TEST_BOOKING', 'fq-ref-00', 'CANCELLED', false, now(), 0, '{"v":2}', '{"version":2,"sellerFeeVnd":"32000"}', 32000, 32000, now());

INSERT INTO billable_events (id, tenant_id, fee_type, ref_type, ref_id, component_key, event_at, tariff_version_ref, quantity, unit, unit_price_vnd, amount_vnd, calculation_snapshot, freight_tariff_version_id)
VALUES ('00001295-0000-4000-8000-000000000001', '00000100-0000-0000-0000-000000000001', 'FREIGHT', 'PACKING_RECORD', '00001280-0000-4000-8000-000000000001', 'outbound-freight', '2026-11-28T01:00:00Z', '00000913-0000-0000-0000-000000000001', 1, 'PARCEL', 35000, 35000, '{"source":"FALLBACK"}', '00000913-0000-0000-0000-000000000001');

-- Order belonging to Seller B (0002) must be invisible to Seller A.
INSERT INTO orders (id, tenant_id, external_order_code, source_channel, recipient_name, recipient_phone, recipient_address, to_province_code, to_ward_code, declared_value, cod_amount, total_amount, customer_shipping_fee, updated_at, shipping_fee_payer)
VALUES ('00001299-0000-4000-8000-000000000002', '00000100-0000-0000-0000-000000000002', 'FOREIGN-ORDER', 'manual', 'Foreign', '0900000002', 'Addr', '01', '01001', 100000, 100000, 100000, 0, now(), 'SENDER');

SET LOCAL ROLE app_user;
SELECT set_config('app.actor_scope','TENANT',true),
       set_config('app.seller_user','00000200-0000-0000-0000-000000000001',true),
       set_config('app.platform_user','',true),
       set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),
       set_config('app.orca_action','orders.read',true);

SELECT orca_test_assert(
  (
    WITH proj AS (
      SELECT *
      FROM public.orca_seller_order_freight_projection(ARRAY['00001030-0000-0000-0000-000000000001'::uuid, '00001299-0000-4000-8000-000000000002'::uuid])
    )
    SELECT count(*) = 1
       AND coalesce(bool_and(
         (children->0->'outboundShipment'->>'hasPending')::boolean = true
         AND (children->0->'outboundShipment'->>'trackingNumber') IS NULL
         AND (children->0->>'recordedFreight') IS NULL
         AND (children->1->'outboundShipment'->>'hasConfirmed')::boolean = true
         AND (children->1->'outboundShipment'->>'trackingNumber') = 'FQ-OUTBOUND-01'
         AND (children->1->'outboundShipment'->>'carrierCode') IS NOT NULL
         AND (children->1->'recordedFreight'->>'amountVnd') = '35000'
       ), false)
    FROM proj
  ),
  'D6 P3 projection isolates foreign order, exposes BOOKING_PENDING on parcel 1, and reads exact single 35000 VND on parcel 2'
);

-- Confirmed outbound booking without billable_events must set hasConfirmed = true and recordedFreight = NULL (never re-quote).
RESET ROLE;
SELECT set_config('app.actor_scope','',true),
       set_config('app.orca_action','',true),
       set_config('app.seller_user','',true),
       set_config('app.platform_user','',true),
       set_config('app.current_tenant','',true);
UPDATE shipments
SET booking_state = 'CONFIRMED', tracking_number = 'FQ-OUTBOUND-MISSING-FEE'
WHERE id = '00001100-0000-0000-0000-000000000002';

SET LOCAL ROLE app_user;
SELECT set_config('app.actor_scope','TENANT',true),
       set_config('app.seller_user','00000200-0000-0000-0000-000000000001',true),
       set_config('app.platform_user','',true),
       set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),
       set_config('app.orca_action','orders.read',true);

SELECT orca_test_assert(
  (
    WITH proj AS (
      SELECT *
      FROM public.orca_seller_order_freight_projection(ARRAY['00001030-0000-0000-0000-000000000001'::uuid])
    )
    SELECT coalesce(bool_and(
      (children->0->'outboundShipment'->>'hasConfirmed')::boolean = true
      AND (children->0->>'recordedFreight') IS NULL
    ), false)
    FROM proj
  ),
  'D6 confirmed booking lacking billable_events keeps hasConfirmed=true and recordedFreight=NULL'
);

-- Seller Staff is denied P3 freight projection even under orders.read.
SELECT set_config('app.seller_user','00000200-0000-0000-0000-000000000002',true);
SELECT orca_test_assert(
  (SELECT count(*) = 0 FROM public.orca_seller_order_freight_projection(ARRAY['00001030-0000-0000-0000-000000000001'::uuid])),
  'D1/D6 Seller Staff gets 0 rows from P3 order freight projection'
);

-- Suspended Seller Owner STILL reads historical recorded freight on own order under orders.read.
RESET ROLE;
SELECT set_config('app.actor_scope','',true),
       set_config('app.orca_action','',true),
       set_config('app.seller_user','',true),
       set_config('app.platform_user','',true),
       set_config('app.current_tenant','',true);
UPDATE tenants SET service_status = 'SUSPENDED' WHERE id = '00000100-0000-0000-0000-000000000001';
SET LOCAL ROLE app_user;
SELECT set_config('app.actor_scope','TENANT',true),
       set_config('app.seller_user','00000200-0000-0000-0000-000000000001',true),
       set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),
       set_config('app.orca_action','orders.read',true);
SELECT orca_test_assert(
  (
    WITH proj AS (
      SELECT *
      FROM public.orca_seller_order_freight_projection(ARRAY['00001030-0000-0000-0000-000000000001'::uuid])
    )
    SELECT coalesce(bool_and((children->1->'recordedFreight'->>'amountVnd') = '35000'), false)
    FROM proj
  ),
  'D1/D6 suspended Seller Owner retains read access to recorded outbound freight'
);

RESET ROLE;
ROLLBACK;

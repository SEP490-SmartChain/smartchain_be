-- ORCA-SELLER-WH-001: Seller ASN warehouse selection schema, guards, scope resolver, and worker checks.
-- Synthetic fixtures from orca-invariants.sql; disposable DB only.
BEGIN;

SELECT set_config('app.actor_scope','PLATFORM',true),
       set_config('app.platform_user','00000300-0000-0000-0000-000000000001',true),
       set_config('app.seller_user','',true),
       set_config('app.current_tenant','',true),
       set_config('app.orca_action','tariff.create',true);

-- Seed BASIC (allowance 1) and STANDARD (allowance 3) plans + published terms.
INSERT INTO subscription_plans(id,code,name,order_quota,api_call_quota,updated_at)
VALUES
  ('00000950-0000-4000-8000-000000000001','BASIC','Basic Test',500,0,now()),
  ('00000950-0000-4000-8000-000000000002','STANDARD','Standard Test',1500,0,now())
ON CONFLICT (code) DO NOTHING;

INSERT INTO service_plan_versions(id,plan_id,version_no,monthly_fee_vnd,sales_order_allowance,storage_allowance_m3,warehouse_allowance,included_services,effective_from,published_by_platform_user_id,updated_at)
SELECT '00000951-0000-4000-8000-000000000001', id, 99, 0, 500, 10, 1, '[]', '2026-10-02T00:00:00Z', '00000300-0000-0000-0000-000000000001', now()
FROM subscription_plans WHERE code = 'BASIC';

INSERT INTO service_plan_versions(id,plan_id,version_no,monthly_fee_vnd,sales_order_allowance,storage_allowance_m3,warehouse_allowance,included_services,effective_from,published_by_platform_user_id,updated_at)
SELECT '00000951-0000-4000-8000-000000000002', id, 99, 12000000, 1500, 30, 3, '[]', '2026-10-02T00:00:00Z', '00000300-0000-0000-0000-000000000001', now()
FROM subscription_plans WHERE code = 'STANDARD';

-- 1. CHECK constraints reject malformed/unsorted/duplicate/over-limit payloads.
SELECT orca_test_assert(
  NOT public.orca_valid_asn_warehouse_selection('{"version":2,"warehouseIds":["00000400-0000-0000-0000-000000000001"]}'::jsonb),
  'WH-001 rejects wrong selection version'
);
SELECT orca_test_assert(
  NOT public.orca_valid_asn_warehouse_selection('{"version":1,"warehouseIds":[]}'::jsonb),
  'WH-001 rejects empty warehouseIds'
);
SELECT orca_test_assert(
  NOT public.orca_valid_asn_warehouse_selection('{"version":1,"warehouseIds":["00000400-0000-0000-0000-000000000001","00000400-0000-0000-0000-000000000001"]}'::jsonb),
  'WH-001 rejects duplicate warehouseIds'
);
SELECT orca_test_assert(
  NOT public.orca_valid_asn_warehouse_selection('{"version":1,"warehouseIds":["00000400-0000-0000-0000-000000000002","00000400-0000-0000-0000-000000000001"]}'::jsonb),
  'WH-001 rejects unsorted warehouseIds'
);
SELECT orca_test_assert(
  NOT public.orca_valid_asn_warehouse_selection('{"version":1,"warehouseIds":["00000400-0000-0000-0000-000000000001","00000400-0000-0000-0000-000000000002","00000400-0000-0000-0000-000000000003","00000400-0000-0000-0000-000000000004"]}'::jsonb),
  'WH-001 rejects more than 3 warehouses'
);

-- 2. Trigger rejects non-null selection on CUSTOM contract and mutations on DRAFT contract.
SELECT orca_test_error(
  'INSERT INTO seller_contracts(id,tenant_id,agreement_version_ref,plan_version_id,service_tariff_version_id,freight_tariff_version_id,effective_from,deposit_required_vnd,credit_limit_vnd,claim_cap_vnd,updated_at,contract_kind,status,asn_warehouse_selection) VALUES(''00000952-0000-4000-8000-000000000001'',''00000100-0000-0000-0000-000000000001'',''CUSTOM-WH-V1'',''00000951-0000-4000-8000-000000000001'',''00000912-0000-0000-0000-000000000001'',''00000913-0000-0000-0000-000000000001'',''2026-10-02'',0,5000000,1000000,now(),''CUSTOM'',''DRAFT'',''{"version":1,"warehouseIds":["00000400-0000-0000-0000-000000000001"]}''::jsonb)',
  '42501',
  'WH-001 CUSTOM contract cannot store asn_warehouse_selection'
);

-- Setup Tenant 1 with legacy accepted contract (no selection) and Tenant 2 without contract.
SET LOCAL ROLE app_user;
SELECT set_config('app.actor_scope','TENANT',true),
       set_config('app.seller_user','00000200-0000-0000-0000-000000000001',true),
       set_config('app.platform_user','',true),
       set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),
       set_config('app.orca_action','contract.create',true);

INSERT INTO seller_contracts(id,tenant_id,agreement_version_ref,plan_version_id,service_tariff_version_id,freight_tariff_version_id,effective_from,deposit_required_vnd,credit_limit_vnd,claim_cap_vnd,updated_at,contract_kind,status,asn_warehouse_selection)
VALUES(
  '00000952-0000-4000-8000-000000000002',
  '00000100-0000-0000-0000-000000000001',
  'BASIC-WH-V1',
  '00000951-0000-4000-8000-000000000001',
  '00000912-0000-0000-0000-000000000001',
  '00000913-0000-0000-0000-000000000001',
  '2026-10-02',0,5000000,1000000,now(),'STANDARD','DRAFT',
  '{"version":1,"warehouseIds":["00000400-0000-0000-0000-000000000001"]}'::jsonb
);

SELECT set_config('app.orca_action','contract.update',true);
SELECT orca_test_error(
  'UPDATE seller_contracts SET asn_warehouse_selection = ''{"version":1,"warehouseIds":["00000400-0000-0000-0000-000000000002"]}''::jsonb WHERE id=''00000952-0000-4000-8000-000000000002''',
  '42501',
  'WH-001 seller_contracts.asn_warehouse_selection is immutable even in DRAFT'
);

RESET ROLE;
UPDATE seller_contracts
SET status='ACCEPTED',
    accepted_by_user_id='00000200-0000-0000-0000-000000000001',
    accepted_at=now(),
    signed_evidence_key='synthetic-wh-evidence.pdf'
WHERE id='00000952-0000-4000-8000-000000000002';
UPDATE tenants
SET current_contract_id='00000952-0000-4000-8000-000000000002',
    service_status='ACTIVE'
WHERE id='00000100-0000-0000-0000-000000000001';

-- Verify orca_asn_warehouse_scope() denies wrong scope/action and permits Seller Staff asn.create.
SET LOCAL ROLE app_user;
SELECT set_config('app.orca_action','contract.read',true);
SELECT orca_test_assert(
  (SELECT count(*) = 0 FROM public.orca_asn_warehouse_scope()),
  'WH-001 orca_asn_warehouse_scope returns 0 rows outside ASN/inventory actions'
);

SELECT set_config('app.seller_user','00000200-0000-0000-0000-000000000002',true),
       set_config('app.orca_action','asn.create',true);
SELECT orca_test_assert(
  (SELECT mode = 'SELECTED' AND "warehouseIds" = ARRAY['00000400-0000-0000-0000-000000000001'::uuid] FROM public.orca_asn_warehouse_scope()),
  'WH-001 Seller Staff inherits selected warehouse scope under asn.create'
);

SELECT orca_test_assert(
  (SELECT count(*) = 1 FROM public.orca_asn_warehouse_storage_capacity('00000400-0000-0000-0000-000000000001'::uuid)),
  'WH-001 storage capacity allows selected warehouse'
);
SELECT orca_test_assert(
  (SELECT count(*) = 0 FROM public.orca_asn_warehouse_storage_capacity('00000400-0000-0000-0000-000000000002'::uuid)),
  'WH-001 storage capacity blocks unselected warehouse'
);

-- Verify worker helper refuses human role, then succeeds under commercial_plan_change.
SELECT orca_test_error(
  'SELECT 1 FROM public.orca_plan_change_worker_warehouse_check(ARRAY[''00000400-0000-0000-0000-000000000001''::uuid])',
  '42501',
  'WH-001 app_user cannot call worker warehouse check'
);

-- REQUESTED and SCHEDULED plan changes must not alter current ASN scope; APPLIED changes it atomically on effective_on.
SELECT set_config('app.seller_user','00000200-0000-0000-0000-000000000001',true),
       set_config('app.orca_action','contract.create',true);

INSERT INTO seller_plan_changes(id,tenant_id,contract_id,plan_version_id,requested_by_user_id,effective_on,status,operation_key,asn_warehouse_selection)
VALUES(
  '00000953-0000-4000-8000-000000000001',
  '00000100-0000-0000-0000-000000000001',
  '00000952-0000-4000-8000-000000000002',
  '00000951-0000-4000-8000-000000000002',
  '00000200-0000-0000-0000-000000000001',
  '2026-10-03',
  'REQUESTED',
  '00000954-0000-4000-8000-000000000001',
  '{"version":1,"warehouseIds":["00000400-0000-0000-0000-000000000001","00000400-0000-0000-0000-000000000002"]}'::jsonb
);

SELECT set_config('app.orca_action','contract.update',true);
SELECT orca_test_error(
  'UPDATE seller_plan_changes SET asn_warehouse_selection = NULL WHERE id=''00000953-0000-4000-8000-000000000001''',
  '23514',
  'WH-001 seller_plan_changes.asn_warehouse_selection is immutable'
);
SELECT set_config('app.orca_action','asn.create',true);
SELECT orca_test_assert(
  (SELECT mode = 'SELECTED' AND "warehouseIds" = ARRAY['00000400-0000-0000-0000-000000000001'::uuid] FROM public.orca_asn_warehouse_scope()),
  'WH-001 REQUESTED plan change does not change ASN scope before APPLIED'
);

RESET ROLE;
SET LOCAL ROLE app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),
       set_config('app.platform_user','00000300-0000-0000-0000-000000000001',true),
       set_config('app.seller_user','',true),
       set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),
       set_config('app.orca_action','contract.update',true);

UPDATE seller_plan_changes
SET status = 'SCHEDULED'
WHERE id = '00000953-0000-4000-8000-000000000001';

SELECT set_config('app.actor_scope','TENANT',true),
       set_config('app.platform_user','',true),
       set_config('app.seller_user','00000200-0000-0000-0000-000000000002',true),
       set_config('app.orca_action','asn.create',true);
SELECT orca_test_assert(
  (SELECT mode = 'SELECTED' AND "warehouseIds" = ARRAY['00000400-0000-0000-0000-000000000001'::uuid] FROM public.orca_asn_warehouse_scope()),
  'WH-001 SCHEDULED plan change does not change ASN scope before APPLIED'
);

RESET ROLE;
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),
       set_config('app.seller_user','',true),
       set_config('app.platform_user','',true),
       set_config('app.system_job','commercial_plan_change',true),
       set_config('app.job_id','00000952-0000-4000-8000-000000000002',true),
       set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),
       set_config('app.orca_action','contract.update',true);

-- Tenant 1 has on-hand stock at both 0001 and 0002 in orca-invariants.sql.
SELECT orca_test_assert(
  (SELECT "allSelectedActive" AND "requiredWarehouseIds" = ARRAY['00000400-0000-0000-0000-000000000001'::uuid, '00000400-0000-0000-0000-000000000002'::uuid]
   FROM public.orca_plan_change_worker_warehouse_check(ARRAY['00000400-0000-0000-0000-000000000001'::uuid, '00000400-0000-0000-0000-000000000002'::uuid])),
  'WH-001 worker check reports active status and required warehouses'
);

UPDATE seller_plan_changes
SET status = 'APPLIED'
WHERE id = '00000953-0000-4000-8000-000000000001';

RESET SESSION AUTHORIZATION;
SET LOCAL ROLE app_user;
SELECT set_config('app.actor_scope','TENANT',true),
       set_config('app.seller_user','00000200-0000-0000-0000-000000000002',true),
       set_config('app.system_job','',true),
       set_config('app.job_id','',true),
       set_config('app.orca_action','asn.create',true);

SELECT orca_test_assert(
  (SELECT mode = 'SELECTED' AND "warehouseIds" = ARRAY['00000400-0000-0000-0000-000000000001'::uuid, '00000400-0000-0000-0000-000000000002'::uuid]
   FROM public.orca_asn_warehouse_scope()),
  'WH-001 APPLIED plan change switches ASN scope atomically to new Standard warehouses'
);

-- Tenant 2 without active contract returns NO_CONTRACT.
SELECT set_config('app.seller_user','00000200-0000-0000-0000-000000000003',true),
       set_config('app.current_tenant','00000100-0000-0000-0000-000000000002',true);
SELECT orca_test_assert(
  (SELECT mode = 'NO_CONTRACT' FROM public.orca_asn_warehouse_scope()),
  'WH-001 seller without contract fails closed with NO_CONTRACT'
);

RESET ROLE;
ROLLBACK;

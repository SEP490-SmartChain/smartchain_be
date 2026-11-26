-- LOCAL DEVELOPMENT ONLY. Synthetic, zero-fee fixtures for Sprint 3 browser tests.
-- Not a real contract, signature, payment, or platform login account.
-- Run against local orca with the database owner, after migrations and seed 14.
-- Keeps activation constraints enabled; never replaces an existing contract.
BEGIN;
DO $fixture$
DECLARE
  seller_id uuid;
  publisher_id uuid;
  fixture_plan_id uuid;
  plan_version_id uuid;
  service_tariff_id uuid;
  freight_tariff_id uuid;
  contract_id uuid;
  existing_contract_id uuid;
  seller_status text;
BEGIN
  IF current_database() <> 'orca' THEN
    RAISE EXCEPTION 'Expected local orca database';
  END IF;
  SELECT id, current_contract_id, service_status::text
    INTO seller_id, existing_contract_id, seller_status
    FROM tenants WHERE slug = 'orca-demo' AND deleted_at IS NULL FOR UPDATE;
  IF seller_id IS NULL THEN RAISE EXCEPTION 'Seed demo workspace first'; END IF;
  IF seller_status = 'ACTIVE' THEN RETURN; END IF;
  IF seller_status <> 'PENDING_ACTIVATION' OR existing_contract_id IS NOT NULL THEN
    RAISE EXCEPTION 'Refusing to replace an existing contract or service state';
  END IF;
  PERFORM set_config('app.current_tenant', seller_id::text, true);

  -- Locked, without role grants or a usable password; FK attribution only.
  INSERT INTO platform_users(id,email,password_hash,full_name,status,updated_at)
    VALUES(gen_random_uuid(),'fixture-publisher@local.orca.test',
      'LOCAL-TEST-NO-LOGIN','LOCAL TEST ONLY fixture publisher','LOCKED',now())
    ON CONFLICT(email) DO NOTHING;
  SELECT id INTO publisher_id FROM platform_users
    WHERE email='fixture-publisher@local.orca.test' AND status='LOCKED' AND deleted_at IS NULL;
  IF publisher_id IS NULL THEN RAISE EXCEPTION 'Fixture publisher conflict'; END IF;

  INSERT INTO subscription_plans(id,code,name,order_quota,api_call_quota,updated_at)
    VALUES(gen_random_uuid(),'LOCAL-SPRINT3-TEST','LOCAL TEST ONLY - zero fee',100,1000,now())
    ON CONFLICT(code) DO NOTHING;
  SELECT id INTO fixture_plan_id FROM subscription_plans WHERE code='LOCAL-SPRINT3-TEST';
  INSERT INTO service_plan_versions(id,plan_id,version_no,monthly_fee_vnd,
    sales_order_allowance,storage_allowance_m3,warehouse_allowance,included_services,
    effective_from,published_by_platform_user_id,updated_at)
    VALUES(gen_random_uuid(),fixture_plan_id,1,0,100,1,1,'{}',current_date,publisher_id,now())
    ON CONFLICT(plan_id,version_no) DO NOTHING;
  SELECT id INTO plan_version_id FROM service_plan_versions WHERE plan_id=fixture_plan_id AND version_no=1;

  -- Created as DRAFT so the return-handling line can be added; published lines are immutable.
  INSERT INTO service_tariff_versions(id,code,version_no,effective_from,status,
    published_by_platform_user_id,updated_at)
    VALUES(gen_random_uuid(),'LOCAL-SPRINT3-TEST',1,current_date,'DRAFT',publisher_id,now())
    ON CONFLICT(code,version_no) DO NOTHING;
  SELECT id INTO service_tariff_id FROM service_tariff_versions
    WHERE code='LOCAL-SPRINT3-TEST' AND version_no=1;
  -- Contracted return handling (BR-47/INVENTORY.RETURN_TARIFF_REQUIRED): a posted return needs this line.
  INSERT INTO service_tariff_lines(id,tariff_version_id,fee_type,unit,lower_bound,upper_bound,
    unit_price_vnd,rounding_policy,updated_at)
    VALUES(gen_random_uuid(),service_tariff_id,'RETURN_HANDLING','PARCEL',1,NULL,15000,
      '{"version":1,"rounding":"CEIL_VND"}',now())
    ON CONFLICT DO NOTHING;
  UPDATE service_tariff_versions SET status='PUBLISHED',updated_at=now()
    WHERE id=service_tariff_id AND status='DRAFT';
  INSERT INTO seller_freight_tariff_versions(id,code,version_no,effective_from,status,reference_basis,updated_at)
    VALUES(gen_random_uuid(),'LOCAL-SPRINT3-TEST',1,current_date,'PUBLISHED',
      '{"fixture":"local-sprint3-only"}',now()) ON CONFLICT(code,version_no) DO NOTHING;
  SELECT id INTO freight_tariff_id FROM seller_freight_tariff_versions
    WHERE code='LOCAL-SPRINT3-TEST' AND version_no=1;

  contract_id := gen_random_uuid();
  INSERT INTO seller_contracts(id,tenant_id,contract_kind,agreement_version_ref,
    plan_version_id,service_tariff_version_id,freight_tariff_version_id,status,
    confirmed_by_platform_user_id,confirmed_at,signed_evidence_key,effective_from,
    deposit_required_vnd,credit_limit_vnd,claim_cap_vnd,updated_at)
    VALUES(contract_id,seller_id,'CUSTOM','LOCAL-TEST-ONLY-NOT-A-REAL-AGREEMENT',
      plan_version_id,service_tariff_id,freight_tariff_id,'CONFIRMED',publisher_id,now(),
      'local-fixtures/not-a-real-signature',current_date,0,0,0,now());
  UPDATE tenants SET current_contract_id=contract_id,service_status='ACTIVE',
    service_activated_at=now(),updated_at=now() WHERE id=seller_id;
END $fixture$;
SELECT slug,service_status FROM tenants WHERE slug='orca-demo';
COMMIT;

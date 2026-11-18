-- ==============================================================================
-- ORCA MASTER SEED SCRIPT (End-to-End Business Flow)
-- Full data coverage for:
--   1. Platform Users & RBAC (Admin, Manager, Ops, Accountant, WhStaff)
--   2. Warehouses & Physical Storage (HN, HCM hubs, Zones, 400 Bins)
--   3. Carriers, Services & Production Connected Accounts (GHN, GHTK, VTP)
--   4. Subscription Plans (BASIC, STANDARD) & Published Tariffs & Agreements
--   5. Tenant & Seller Users (owner1, staff) with Active Confirmed Contract
--   6. Products, SKUs, Lots (Sellable, Near Expiry, Expired, Quarantine)
--   7. Stock, Reservations & Movements in Bins
--   8. Orders, Fulfillments, Shipments with Tracking & Freight Margins
--   9. Billable Events & Accrued Service Revenues
--  10. Seller Ledger Entries (Deposit & Operating)
-- ==============================================================================
BEGIN;

SET row_security = off;

-- Temporarily disable user triggers during bulk demo seeding
ALTER TABLE shipments DISABLE TRIGGER USER;
ALTER TABLE fulfillment_orders DISABLE TRIGGER USER;
ALTER TABLE inventory_stocks DISABLE TRIGGER USER;
ALTER TABLE inventory_transactions DISABLE TRIGGER USER;
ALTER TABLE billable_events DISABLE TRIGGER USER;
ALTER TABLE commercial_agreements DISABLE TRIGGER USER;
ALTER TABLE seller_contracts DISABLE TRIGGER USER;
ALTER TABLE tenants DISABLE TRIGGER USER;
ALTER TABLE seller_ledger_entries DISABLE TRIGGER USER;

-- ------------------------------------------------------------------------------
-- 1. Standard Roles
-- ------------------------------------------------------------------------------
INSERT INTO roles (id, code, name, description, created_at, updated_at)
VALUES
  (gen_random_uuid(), 'SELLER_OWNER', 'Seller Owner', 'Chủ gian hàng bán lẻ', now(), now()),
  (gen_random_uuid(), 'SELLER_STAFF', 'Seller Staff', 'Nhân viên gian hàng', now(), now()),
  (gen_random_uuid(), 'ORCA_ADMIN', 'Platform Administrator', 'Quản trị viên toàn hệ thống ORCA', now(), now()),
  (gen_random_uuid(), 'OPS_DISPATCHER', 'Operations Dispatcher', 'Điều phối viên vận hành logistics', now(), now()),
  (gen_random_uuid(), 'WAREHOUSE_MANAGER', 'Warehouse Manager', 'Trưởng kho phụ trách vận hành', now(), now()),
  (gen_random_uuid(), 'WAREHOUSE_STAFF', 'Warehouse Staff', 'Nhân viên kho soạn hàng và kiểm kê', now(), now()),
  (gen_random_uuid(), 'ORCA_ACCOUNTANT', 'Platform Accountant', 'Kế toán tài chính ORCA', now(), now())
ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, updated_at = now();

-- ------------------------------------------------------------------------------
-- 2. Platform Users (Password: Demo@123456)
-- ------------------------------------------------------------------------------
-- Argon2id hash for 'Demo@123456'
DO $$
DECLARE
  v_pwd_hash text := '$argon2id$v=19$m=65536,p=4,t=3$tbxUp3fct6znYwqbZ4+4Yw$WsflekkVKKAuZgt3pzWy77ZQqOsVoC3gwE3YNSnh/9Q';
  v_admin_id uuid := '7e951a11-af5b-4b46-afa2-a95b45126c72';
  v_ops_id uuid := 'fdd3cc33-015e-4570-a9e8-9faf9d667161';
  v_manager_id uuid := '854cf056-5876-444d-8a98-6e42ef3fac23';
  v_whstaff_id uuid := '9e119bd8-f518-47a3-ba05-42c0be6ea780';
  v_accountant_id uuid := '6b951a11-af5b-4b46-afa2-a95b45126c73';
BEGIN
  INSERT INTO platform_users (id, email, password_hash, full_name, status, created_at, updated_at)
  VALUES
    (v_admin_id, 'admin@orca.test', v_pwd_hash, 'ORCA Platform Admin', 'ACTIVE', now(), now()),
    (v_ops_id, 'ops@orca.test', v_pwd_hash, 'ORCA Operations Dispatcher', 'ACTIVE', now(), now()),
    (v_manager_id, 'manager@orca.test', v_pwd_hash, 'ORCA Warehouse Manager', 'ACTIVE', now(), now()),
    (v_whstaff_id, 'whstaff@orca.test', v_pwd_hash, 'ORCA Warehouse Staff', 'ACTIVE', now(), now()),
    (v_accountant_id, 'accountant@orca.test', v_pwd_hash, 'ORCA Platform Accountant', 'ACTIVE', now(), now())
  ON CONFLICT (email) DO UPDATE SET password_hash = v_pwd_hash, status = 'ACTIVE';

  -- Assign platform roles
  INSERT INTO platform_user_roles (id, platform_user_id, role_id, assigned_at, created_at, updated_at)
  SELECT gen_random_uuid(), pu.id, r.id, now(), now(), now()
  FROM platform_users pu
  JOIN roles r ON (
    (pu.email = 'admin@orca.test' AND r.code = 'ORCA_ADMIN') OR
    (pu.email = 'ops@orca.test' AND r.code = 'OPS_DISPATCHER') OR
    (pu.email = 'manager@orca.test' AND r.code = 'WAREHOUSE_MANAGER') OR
    (pu.email = 'whstaff@orca.test' AND r.code = 'WAREHOUSE_STAFF') OR
    (pu.email = 'accountant@orca.test' AND r.code = 'ORCA_ACCOUNTANT')
  )
  ON CONFLICT DO NOTHING;
END $$;

-- ------------------------------------------------------------------------------
-- 3. Warehouses & Physical Storage
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  v_hn_id uuid := '244eb21f-4c97-431e-9ad4-b8c404a08fdc';
  v_hcm_id uuid := '344eb21f-4c97-431e-9ad4-b8c404a08fdc';
  v_ops_id uuid := 'fdd3cc33-015e-4570-a9e8-9faf9d667161';
  v_manager_id uuid := '854cf056-5876-444d-8a98-6e42ef3fac23';
  v_whstaff_id uuid := '9e119bd8-f518-47a3-ba05-42c0be6ea780';
BEGIN
  INSERT INTO warehouses (
    id, tenant_id, code, name, address, province_code, ward_code,
    latitude, longitude, daily_capacity, cutoff_minute, time_zone, status, ownership_scope, created_at, updated_at
  )
  VALUES
    (v_hn_id, NULL, 'DEMO-RSV-HN', 'Demo Reservation Hub (Hà Nội)', '1 Demo Street, Hoàn Kiếm, Hà Nội', '01', '00004', 21.0285, 105.8542, 1000, 840, 'Asia/Ho_Chi_Minh', 'ACTIVE', 'PLATFORM', now(), now()),
    (v_hcm_id, NULL, 'ORCA-HCM', 'ORCA Hub Tân Bình (TP.HCM)', '45 Trường Sơn, Tân Bình, TP.HCM', '79', '26740', 10.8231, 106.6297, 1000, 840, 'Asia/Ho_Chi_Minh', 'ACTIVE', 'PLATFORM', now(), now())
  ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, address = EXCLUDED.address, status = 'ACTIVE', updated_at = now();

  -- Warehouse assignments
  INSERT INTO platform_user_warehouses (id, platform_user_id, warehouse_id, assigned_at, created_at, updated_at)
  VALUES
    (gen_random_uuid(), v_manager_id, v_hn_id, now(), now(), now()),
    (gen_random_uuid(), v_manager_id, v_hcm_id, now(), now(), now()),
    (gen_random_uuid(), v_ops_id, v_hn_id, now(), now(), now()),
    (gen_random_uuid(), v_ops_id, v_hcm_id, now(), now(), now()),
    (gen_random_uuid(), v_whstaff_id, v_hn_id, now(), now(), now())
  ON CONFLICT DO NOTHING;

  -- Zones for HN and HCM
  INSERT INTO warehouse_zones (id, warehouse_id, code, zone_type, is_active, created_at, updated_at)
  VALUES
    (md5('zone-hn-storage')::uuid, v_hn_id, 'STORAGE', 'STORAGE', true, now(), now()),
    (md5('zone-hn-receiving')::uuid, v_hn_id, 'RECEIVING', 'RECEIVING', true, now(), now()),
    (md5('zone-hn-packing')::uuid, v_hn_id, 'PACKING', 'PACKING', true, now(), now()),
    (md5('zone-hn-quarantine')::uuid, v_hn_id, 'QUARANTINE', 'QUARANTINE', true, now(), now()),
    (md5('zone-hcm-storage')::uuid, v_hcm_id, 'STORAGE', 'STORAGE', true, now(), now()),
    (md5('zone-hcm-receiving')::uuid, v_hcm_id, 'RECEIVING', 'RECEIVING', true, now(), now()),
    (md5('zone-hcm-packing')::uuid, v_hcm_id, 'PACKING', 'PACKING', true, now(), now()),
    (md5('zone-hcm-quarantine')::uuid, v_hcm_id, 'QUARANTINE', 'QUARANTINE', true, now(), now())
  ON CONFLICT (id) DO UPDATE SET is_active = true;

  -- Bins for HN
  INSERT INTO bin_locations (id, warehouse_id, zone_id, code, barcode, max_weight_g, max_volume_m3, is_active, created_at, updated_at)
  SELECT
    md5('bin-hn-' || n)::uuid,
    v_hn_id,
    md5('zone-hn-' || CASE WHEN n <= 150 THEN 'storage' WHEN n <= 170 THEN 'receiving' WHEN n <= 190 THEN 'packing' ELSE 'quarantine' END)::uuid,
    'HN-' || lpad(n::text, 3, '0'),
    'BIN-HN-' || lpad(n::text, 3, '0'),
    500000, 2.0, true, now(), now()
  FROM generate_series(1, 200) n
  ON CONFLICT (id) DO UPDATE SET is_active = true;

  -- Bins for HCM
  INSERT INTO bin_locations (id, warehouse_id, zone_id, code, barcode, max_weight_g, max_volume_m3, is_active, created_at, updated_at)
  SELECT
    md5('bin-hcm-' || n)::uuid,
    v_hcm_id,
    md5('zone-hcm-' || CASE WHEN n <= 150 THEN 'storage' WHEN n <= 170 THEN 'receiving' WHEN n <= 190 THEN 'packing' ELSE 'quarantine' END)::uuid,
    'HCM-' || lpad(n::text, 3, '0'),
    'BIN-HCM-' || lpad(n::text, 3, '0'),
    500000, 2.0, true, now(), now()
  FROM generate_series(1, 200) n
  ON CONFLICT (id) DO UPDATE SET is_active = true;
END $$;

-- ------------------------------------------------------------------------------
-- 4. Carriers, Services, Standard Statuses & Production Accounts
-- ------------------------------------------------------------------------------
INSERT INTO carriers (id, code, name, is_active, created_at, updated_at)
VALUES
  ('10000000-0000-4000-8000-000000000001', 'GHN', 'Giao Hàng Nhanh', true, now(), now()),
  ('10000000-0000-4000-8000-000000000002', 'GHTK', 'Giao Hàng Tiết Kiệm', true, now(), now()),
  ('10000000-0000-4000-8000-000000000003', 'VTP', 'Viettel Post', true, now(), now())
ON CONFLICT (code) DO NOTHING;

INSERT INTO carrier_services (id, carrier_id, code, name, transport_mode, volumetric_divisor, is_active, created_at, updated_at)
VALUES
  ('30000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'GHN-STANDARD', 'GHN Tiêu Chuẩn', 'ROAD', 5000, true, now(), now()),
  ('30000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002', 'GHTK-STANDARD', 'GHTK Tiêu Chuẩn', 'ROAD', 5000, true, now(), now()),
  ('30000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000003', 'VTP-STANDARD', 'Viettel Post Nhanh', 'ROAD', 5000, true, now(), now())
ON CONFLICT (id) DO NOTHING;

INSERT INTO standard_shipment_statuses (code, name, is_terminal, triggers_reconciliation, created_at, updated_at)
VALUES 
  ('DELIVERED', 'Delivered', true, true, now(), now()),
  ('IN_TRANSIT', 'In Transit', false, false, now(), now()),
  ('FAILED', 'Delivery Failed', true, false, now(), now()),
  ('RETURNED', 'Returned to Warehouse', true, true, now(), now()),
  ('CANCELLED', 'Cancelled', true, false, now(), now()),
  ('BOOKING_PENDING', 'Booking pending', false, false, now(), now()),
  ('LABEL_CREATED', 'Waybill created', false, false, now(), now())
ON CONFLICT (code) DO NOTHING;

INSERT INTO carrier_accounts (
  id, warehouse_id, carrier_id, environment, auth_type,
  encrypted_credentials, masked_preview, pickup_mapping, status, key_version, created_at, updated_at
)
VALUES
  ('20000000-0000-4000-8000-000000000001', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', '10000000-0000-4000-8000-000000000001', 'PRODUCTION', 'API_TOKEN', '{"token":"ghn-demo-prod-token"}'::jsonb, 'GHN-PROD-***', '{}'::jsonb, 'CONNECTED', 'v1', now(), now()),
  ('20000000-0000-4000-8000-000000000002', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', '10000000-0000-4000-8000-000000000002', 'PRODUCTION', 'API_TOKEN', '{"token":"ghtk-demo-prod-token"}'::jsonb, 'GHTK-PROD-***', '{}'::jsonb, 'CONNECTED', 'v1', now(), now()),
  ('20000000-0000-4000-8000-000000000003', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', '10000000-0000-4000-8000-000000000003', 'PRODUCTION', 'API_TOKEN', '{"token":"vtp-demo-prod-token"}'::jsonb, 'VTP-PROD-***', '{}'::jsonb, 'CONNECTED', 'v1', now(), now())
ON CONFLICT (id) DO UPDATE SET updated_at = now();

-- ------------------------------------------------------------------------------
-- 5. Subscription Plans (BASIC, STANDARD) & Tariffs & Agreements
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  v_admin_id uuid := '7e951a11-af5b-4b46-afa2-a95b45126c72';
  v_plan_basic uuid := 'c2a2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
  v_plan_std uuid := 'c3a2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';

  v_ver_basic uuid := 'd2a2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
  v_ver_std uuid := 'd3a2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';

  v_service_tariff uuid := '81b625d5-14ca-477c-b9a2-845f3d8a797a';
  v_freight_tariff uuid := '91b625d5-14ca-477c-b9a2-845f3d8a797a';
BEGIN
  -- Insert published Subscription Plans (SRS BASIC & STANDARD)
  INSERT INTO subscription_plans (id, code, name, order_quota, api_call_quota, created_at, updated_at)
  VALUES
    (v_plan_basic, 'BASIC', 'Gói Dịch Vụ Cơ Bản (Basic)', 500, 1000, now(), now()),
    (v_plan_std, 'STANDARD', 'Gói Dịch Vụ Tiêu Chuẩn (Standard)', 1500, 10000, now(), now())
  ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, order_quota = EXCLUDED.order_quota, api_call_quota = EXCLUDED.api_call_quota, updated_at = now();

  -- Service Plan Versions (published, warehouse allowances support current multi-hub usage)
  INSERT INTO service_plan_versions (
    id, plan_id, version_no, monthly_fee_vnd, sales_order_allowance,
    storage_allowance_m3, warehouse_allowance, included_services,
    effective_from, published_by_platform_user_id, created_at, updated_at
  )
  VALUES
    (v_ver_basic, v_plan_basic, 1, 4000000, 500, 10.0, 1, '{"prioritySupport":false}', '2026-01-01', v_admin_id, now(), now()),
    (v_ver_std, v_plan_std, 1, 12000000, 1500, 30.0, 3, '{"prioritySupport":true}', '2026-01-01', v_admin_id, now(), now())
  ON CONFLICT (plan_id, version_no) DO NOTHING;

  -- Published Service Tariff Version & SRS Overage Rates
  INSERT INTO service_tariff_versions (id, code, version_no, effective_from, status, published_by_platform_user_id, created_at, updated_at)
  VALUES (v_service_tariff, 'TARIFF-DEFAULT', 1, '2026-01-01', 'DRAFT', v_admin_id, now(), now())
  ON CONFLICT (code, version_no) DO NOTHING;

  IF EXISTS (SELECT 1 FROM service_tariff_versions WHERE id = v_service_tariff AND status = 'DRAFT') THEN
    INSERT INTO service_tariff_lines (
      id, tariff_version_id, fee_type, unit, lower_bound, upper_bound,
      unit_price_vnd, rounding_policy, created_at, updated_at
    )
    VALUES
      (gen_random_uuid(), v_service_tariff, 'PICK_PACK_ORDER', 'ORDER', 0, NULL, 8000, '{"version":1,"rounding":"CEIL_VND"}'::jsonb, now(), now()),
      (gen_random_uuid(), v_service_tariff, 'INBOUND_CARTON', 'CARTON', 0, NULL, 20000, '{"version":1,"rounding":"CEIL_VND"}'::jsonb, now(), now()),
      (gen_random_uuid(), v_service_tariff, 'RETURN_HANDLING', 'PARCEL', 0, NULL, 5000, '{"version":1,"rounding":"CEIL_VND"}'::jsonb, now(), now())
    ON CONFLICT DO NOTHING;

    UPDATE service_tariff_versions
    SET status = 'PUBLISHED', updated_at = now()
    WHERE id = v_service_tariff AND status = 'DRAFT';
  END IF;

  -- Published Seller Freight Tariff Version
  INSERT INTO seller_freight_tariff_versions (id, code, version_no, effective_from, status, reference_basis, created_at, updated_at)
  VALUES (v_freight_tariff, 'FREIGHT-DEFAULT', 1, '2026-01-01', 'PUBLISHED', '{"basis":"standard-carrier-rates"}', now(), now())
  ON CONFLICT (code, version_no) DO NOTHING;

  -- Standard Commercial Agreements
  INSERT INTO commercial_agreements (
    id, version_ref, plan_version_id, service_tariff_version_id, freight_tariff_version_id,
    template_id, signer_role, provider_owner_email, composition_mode, template_hash,
    original_pdf_key, deposit_required_vnd, credit_limit_vnd, claim_cap_vnd,
    published_at, published_by_platform_user_id, created_at
  )
  VALUES
    ('a1111111-2222-4333-8444-000000000002', 'AGREEMENT-BASIC-V1', v_ver_basic, v_service_tariff, v_freight_tariff, 'tmpl_basic_1', 'Seller Representative', 'owner1@orca.test', 'EXISTING_FIELDS', 'dummy-hash', 'agreements/terms-basic.pdf', 3000000, 5000000, 20000000, now(), v_admin_id, now()),
    ('a1111111-2222-4333-8444-000000000003', 'AGREEMENT-STD-V1', v_ver_std, v_service_tariff, v_freight_tariff, 'tmpl_std_1', 'Seller Representative', 'owner1@orca.test', 'EXISTING_FIELDS', 'dummy-hash', 'agreements/terms-std.pdf', 3000000, 5000000, 35000000, now(), v_admin_id, now())
  ON CONFLICT (version_ref) DO NOTHING;
END $$;

-- ------------------------------------------------------------------------------
-- 6. Tenant, Users & Active Confirmed Contract
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  v_tenant_id uuid := 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa';
  v_owner_id uuid := 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
  v_staff_id uuid := 'd74aa7ea-7c65-4b37-ade2-35f87506e36b';
  v_admin_id uuid := '7e951a11-af5b-4b46-afa2-a95b45126c72';
  v_contract_id uuid := 'e1a2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
  v_ver_std uuid := 'd3a2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
  v_agreement_id uuid := 'a1111111-2222-4333-8444-000000000003';
  v_service_tariff uuid := '81b625d5-14ca-477c-b9a2-845f3d8a797a';
  v_freight_tariff uuid := '91b625d5-14ca-477c-b9a2-845f3d8a797a';
  v_pwd_hash text := '$argon2id$v=19$m=65536,p=4,t=3$tbxUp3fct6znYwqbZ4+4Yw$WsflekkVKKAuZgt3pzWy77ZQqOsVoC3gwE3YNSnh/9Q';
  v_owner_role uuid;
  v_staff_role uuid;
BEGIN
  -- Insert Tenant
  INSERT INTO tenants (id, name, slug, status, service_status, created_at, updated_at)
  VALUES (v_tenant_id, 'ORCA Demo Shop 1', 'orca-demo-1', 'ACTIVE', 'ACTIVE', now(), now())
  ON CONFLICT (slug) DO UPDATE SET service_status = 'ACTIVE';

  -- Insert Users
  INSERT INTO users (id, tenant_id, email, password_hash, full_name, status, email_verified_at, created_at, updated_at)
  VALUES
    (v_owner_id, v_tenant_id, 'owner1@orca.test', v_pwd_hash, 'Chủ Shop Demo 1', 'ACTIVE', now(), now(), now()),
    (v_staff_id, v_tenant_id, 'staff@orca.test', v_pwd_hash, 'Nhân Viên Shop Demo 1', 'ACTIVE', now(), now(), now())
  ON CONFLICT (id) DO UPDATE SET password_hash = v_pwd_hash, status = 'ACTIVE';

  -- User Roles
  SELECT id INTO v_owner_role FROM roles WHERE code = 'SELLER_OWNER';
  SELECT id INTO v_staff_role FROM roles WHERE code = 'SELLER_STAFF';

  INSERT INTO user_roles (user_id, role_id, tenant_id, created_at, updated_at)
  VALUES
    (v_owner_id, v_owner_role, v_tenant_id, now(), now()),
    (v_staff_id, v_staff_role, v_tenant_id, now(), now())
  ON CONFLICT (user_id, role_id) DO NOTHING;

  -- Active Confirmed Contract (STANDARD SRS tier)
  INSERT INTO seller_contracts (
    id, tenant_id, agreement_id, contract_kind, agreement_version_ref, plan_version_id,
    service_tariff_version_id, freight_tariff_version_id, status, version,
    confirmed_by_platform_user_id, confirmed_at, signed_evidence_key, effective_from,
    deposit_required_vnd, credit_limit_vnd, claim_cap_vnd, created_at, updated_at
  )
  VALUES (
    v_contract_id, v_tenant_id, v_agreement_id, 'CUSTOM', 'AGREEMENT-STD-V1', v_ver_std,
    v_service_tariff, v_freight_tariff, 'CONFIRMED', 1,
    v_admin_id, now(), 's3://contracts/signed-contract-std.pdf', '2026-01-01',
    3000000, 5000000, 35000000, now(), now()
  )
  ON CONFLICT (id) DO UPDATE SET status = 'CONFIRMED', plan_version_id = v_ver_std;

  -- Link tenant to active contract
  UPDATE tenants
  SET current_contract_id = v_contract_id, service_status = 'ACTIVE', service_activated_at = now(), updated_at = now()
  WHERE id = v_tenant_id;
END $$;

-- ------------------------------------------------------------------------------
-- 7. Products, SKUs & Lots
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  v_tenant_id uuid := 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa';
  v_p1 uuid := 'b1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
  v_p2 uuid := 'b2b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
  v_p3 uuid := 'b3b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
  v_p4 uuid := 'b4b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';

  v_lot_sellable uuid := 'e1111111-1111-4000-8000-000000000001';
  v_lot_near_exp uuid := 'e2222222-2222-4000-8000-000000000002';
  v_lot_expired  uuid := 'e3333333-3333-4000-8000-000000000003';
  v_lot_quarantine uuid := 'e4444444-4444-4000-8000-000000000004';
BEGIN
  INSERT INTO products (
    id, tenant_id, sku, name, weight_g, length_cm, width_cm, height_cm, declared_value,
    is_active, min_inbound_shelf_life_pct, min_outbound_days, near_expiry_days, version, created_at, updated_at
  )
  VALUES
    (v_p1, v_tenant_id, 'ORCA-TSHIRT-01', 'Áo thun cotton ORCA Basic', 250, 25.0, 20.0, 2.0, 150000, true, 60.0, 30, 30, 1, now(), now()),
    (v_p2, v_tenant_id, 'ORCA-SHOES-02', 'Giày Sneaker ORCA Runner', 800, 32.0, 22.0, 12.0, 650000, true, 60.0, 30, 30, 1, now(), now()),
    (v_p3, v_tenant_id, 'ORCA-FLASK-03', 'Bình giữ nhiệt ORCA Thermal 500ml', 350, 8.0, 8.0, 24.0, 220000, true, 60.0, 30, 30, 1, now(), now()),
    (v_p4, v_tenant_id, 'ORCA-CAP-04', 'Mũ lưỡi trai ORCA Classic', 150, 18.0, 18.0, 10.0, 95000, true, 60.0, 30, 30, 1, now(), now())
  ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, is_active = true, updated_at = now();

  -- 4 Lots covering Sellable, Near Expiry, Expired, Quarantine
  INSERT INTO product_lots (
    id, tenant_id, product_id, lot_code, code_source, manufactured_on, expires_on, first_received_at, status, version, created_at, updated_at
  )
  VALUES
    (v_lot_sellable, v_tenant_id, v_p1, 'LOT-TSHIRT-2026-A', 'UNSPECIFIED', current_date - 30, current_date + 180, now() - interval '25 days', 'SELLABLE', 1, now(), now()),
    (v_lot_near_exp, v_tenant_id, v_p2, 'LOT-SHOES-2026-B', 'UNSPECIFIED', current_date - 150, current_date + 20, now() - interval '45 days', 'NEAR_EXPIRY', 1, now(), now()),
    (v_lot_expired, v_tenant_id, v_p3, 'LOT-FLASK-2025-C', 'UNSPECIFIED', current_date - 400, current_date - 5, now() - interval '100 days', 'EXPIRED', 1, now(), now()),
    (v_lot_quarantine, v_tenant_id, v_p4, 'LOT-CAP-2026-D', 'UNSPECIFIED', current_date - 20, current_date + 300, now() - interval '10 days', 'QUARANTINE', 1, now(), now())
  ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status;
END $$;

-- ------------------------------------------------------------------------------
-- 8. Inventory Stocks & Bins Placement
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  v_tenant_id uuid := 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa';
  v_hn_id uuid := '244eb21f-4c97-431e-9ad4-b8c404a08fdc';
  v_hcm_id uuid := '344eb21f-4c97-431e-9ad4-b8c404a08fdc';

  v_p1 uuid := 'b1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
  v_p2 uuid := 'b2b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
  v_p3 uuid := 'b3b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';

  v_lot_sellable uuid := 'e1111111-1111-4000-8000-000000000001';
  v_lot_near_exp uuid := 'e2222222-2222-4000-8000-000000000002';
  v_lot_expired  uuid := 'e3333333-3333-4000-8000-000000000003';

  v_bin_hn_1 uuid := md5('bin-hn-1')::uuid;
  v_bin_hn_2 uuid := md5('bin-hn-2')::uuid;
  v_bin_hn_3 uuid := md5('bin-hn-3')::uuid;
  v_bin_hcm_1 uuid := md5('bin-hcm-1')::uuid;

  v_stock_1 uuid;
  v_stock_2 uuid;
  v_stock_3 uuid;
  v_stock_4 uuid;
BEGIN
  SELECT id INTO v_stock_1 FROM inventory_stocks WHERE tenant_id = v_tenant_id AND product_id = v_p1 AND lot_id = v_lot_sellable AND bin_id = v_bin_hn_1 LIMIT 1;
  IF v_stock_1 IS NULL THEN v_stock_1 := gen_random_uuid(); END IF;

  SELECT id INTO v_stock_2 FROM inventory_stocks WHERE tenant_id = v_tenant_id AND product_id = v_p2 AND lot_id = v_lot_near_exp AND bin_id = v_bin_hn_2 LIMIT 1;
  IF v_stock_2 IS NULL THEN v_stock_2 := gen_random_uuid(); END IF;

  SELECT id INTO v_stock_3 FROM inventory_stocks WHERE tenant_id = v_tenant_id AND product_id = v_p3 AND lot_id = v_lot_expired AND bin_id = v_bin_hn_3 LIMIT 1;
  IF v_stock_3 IS NULL THEN v_stock_3 := gen_random_uuid(); END IF;

  SELECT id INTO v_stock_4 FROM inventory_stocks WHERE tenant_id = v_tenant_id AND product_id = v_p1 AND bin_id = v_bin_hcm_1 LIMIT 1;
  IF v_stock_4 IS NULL THEN v_stock_4 := gen_random_uuid(); END IF;

  -- Stock records (StockState: SELLABLE, QUARANTINE; with required unit_weight_g and unit_volume_m3)
  INSERT INTO inventory_stocks (
    id, tenant_id, warehouse_id, product_id, lot_id, bin_id, position_kind, stock_state,
    unit_weight_g, unit_volume_m3, on_hand_qty, reserved_qty, version, created_at, updated_at
  )
  VALUES
    (v_stock_1, v_tenant_id, v_hn_id, v_p1, v_lot_sellable, v_bin_hn_1, 'LOT_BIN', 'SELLABLE', 250, 0.001800, 1000, 25, 1, now(), now()),
    (v_stock_2, v_tenant_id, v_hn_id, v_p2, v_lot_near_exp, v_bin_hn_2, 'LOT_BIN', 'SELLABLE', 800, 0.008400, 45, 0, 1, now(), now()),
    (v_stock_3, v_tenant_id, v_hn_id, v_p3, v_lot_expired, v_bin_hn_3, 'LOT_BIN', 'QUARANTINE', 350, 0.001500, 25, 0, 1, now(), now()),
    (v_stock_4, v_tenant_id, v_hcm_id, v_p1, v_lot_sellable, v_bin_hcm_1, 'LOT_BIN', 'SELLABLE', 250, 0.001800, 330, 0, 1, now(), now())
  ON CONFLICT (tenant_id, product_id, lot_id, bin_id)
  DO UPDATE SET on_hand_qty = EXCLUDED.on_hand_qty, reserved_qty = EXCLUDED.reserved_qty, updated_at = now();

  -- Historical inventory transactions for throughput & loss metrics
  INSERT INTO inventory_transactions (
    id, tenant_id, warehouse_id, product_id, lot_id, bin_id, stock_id,
    type, on_hand_delta, reserved_delta, on_hand_after, reserved_after,
    ref_type, ref_id, actor_scope, system_reference, created_at, updated_at
  )
  VALUES
    (gen_random_uuid(), v_tenant_id, v_hn_id, v_p1, v_lot_sellable, v_bin_hn_1, v_stock_1, 'RECEIVE', 1400, 0, 1400, 0, 'INITIAL_INBOUND', gen_random_uuid(), 'SYSTEM', 'SEED', now() - interval '18 days', now()),
    (gen_random_uuid(), v_tenant_id, v_hn_id, v_p1, v_lot_sellable, v_bin_hn_1, v_stock_1, 'PICK', -200, 0, 1200, 0, 'DISPATCH', gen_random_uuid(), 'SYSTEM', 'SEED', now() - interval '10 days', now()),
    (gen_random_uuid(), v_tenant_id, v_hn_id, v_p3, v_lot_expired, v_bin_hn_3, v_stock_3, 'ADJUST', -15, 0, 25, 0, 'EXPIRY_DISPOSE', gen_random_uuid(), 'SYSTEM', 'SEED', now() - interval '5 days', now());
END $$;

-- ------------------------------------------------------------------------------
-- 9. Orders, Fulfillment Orders & Outbound Shipments
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  v_tenant_id uuid := 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa';
  v_hn_id uuid := '244eb21f-4c97-431e-9ad4-b8c404a08fdc';

  v_carrier_ghn uuid := '10000000-0000-4000-8000-000000000001';
  v_carrier_ghtk uuid := '10000000-0000-4000-8000-000000000002';
  v_carrier_vtp uuid := '10000000-0000-4000-8000-000000000003';

  v_service_ghn uuid := '30000000-0000-4000-8000-000000000001';
  v_service_ghtk uuid := '30000000-0000-4000-8000-000000000002';
  v_service_vtp uuid := '30000000-0000-4000-8000-000000000003';

  v_acc_ghn uuid := '20000000-0000-4000-8000-000000000001';
  v_acc_ghtk uuid := '20000000-0000-4000-8000-000000000002';
  v_acc_vtp uuid := '20000000-0000-4000-8000-000000000003';

  v_order_id uuid;
  v_fo_id uuid;
  v_date timestamptz;
  v_carrier uuid;
  v_service uuid;
  v_carrier_acc uuid;
  v_ship_status text;
  i int;
BEGIN
  FOR i IN 1..25 LOOP
    v_order_id := gen_random_uuid();
    v_fo_id := gen_random_uuid();
    v_date := now() - ((26 - i) * interval '18 hours');

    -- Cycle carriers
    IF i % 3 = 1 THEN
      v_carrier := v_carrier_ghn;
      v_service := v_service_ghn;
      v_carrier_acc := v_acc_ghn;
    ELSIF i % 3 = 2 THEN
      v_carrier := v_carrier_ghtk;
      v_service := v_service_ghtk;
      v_carrier_acc := v_acc_ghtk;
    ELSE
      v_carrier := v_carrier_vtp;
      v_service := v_service_vtp;
      v_carrier_acc := v_acc_vtp;
    END IF;

    -- Shipment status
    IF i <= 14 THEN v_ship_status := 'DELIVERED';
    ELSIF i <= 17 THEN v_ship_status := 'IN_TRANSIT';
    ELSIF i <= 19 THEN v_ship_status := 'RETURNED';
    ELSE v_ship_status := 'FAILED';
    END IF;

    -- 1. Orders
    SELECT id INTO v_order_id FROM orders WHERE tenant_id = v_tenant_id AND external_order_code = 'ORD-2026-' || lpad(i::text, 4, '0');
    IF v_order_id IS NULL THEN
      v_order_id := gen_random_uuid();
      INSERT INTO orders (
        id, tenant_id, external_order_code, source_channel, recipient_name, recipient_phone,
        recipient_address, to_province_code, to_district_code, to_ward_code,
        declared_value, cod_amount, total_amount, shipping_fee_payer, customer_shipping_fee,
        status, kind, version, created_at, updated_at
      )
      VALUES (
        v_order_id, v_tenant_id, 'ORD-2026-' || lpad(i::text, 4, '0'), 'SHOPEE',
        'Khách Hàng ' || i, '0901234' || lpad(i::text, 3, '0'),
        i || ' Đường Lê Lợi, Phường Bến Nghé, Quận 1, TP.HCM', '79', '760', '26740',
        350000, 350000, 350000, 'SENDER'::"ShippingFeePayer", 30000,
        CASE WHEN i <= 15 THEN 'DELIVERED'::"OrderStatus" WHEN i <= 20 THEN 'DISPATCHED'::"OrderStatus" WHEN i <= 23 THEN 'ALLOCATED'::"OrderStatus" ELSE 'CANCELLED'::"OrderStatus" END,
        'SALES', 1, v_date, v_date
      );
    END IF;

    -- 2. Fulfillment Orders
    SELECT id INTO v_fo_id FROM fulfillment_orders WHERE tenant_id = v_tenant_id AND parent_order_id = v_order_id;
    IF v_fo_id IS NULL THEN
      v_fo_id := gen_random_uuid();
      INSERT INTO fulfillment_orders (
        id, tenant_id, parent_order_id, warehouse_id, sequence_no,
        cod_amount, chargeable_weight_g, status, picked_at, handed_over_at,
        version, created_at, updated_at
      )
      VALUES (
        v_fo_id, v_tenant_id, v_order_id, v_hn_id, 1,
        0, 500,
        CASE WHEN i <= 15 THEN 'HANDED_OVER'::"FulfillmentOrderStatus" WHEN i <= 20 THEN 'HANDED_OVER'::"FulfillmentOrderStatus" WHEN i <= 23 THEN 'PACKED'::"FulfillmentOrderStatus" ELSE 'CANCELLED'::"FulfillmentOrderStatus" END,
        v_date + interval '1 hour',
        CASE WHEN i <= 20 THEN v_date + interval '3 hours 30 mins' ELSE NULL END,
        1, v_date, v_date
      );
    END IF;

    -- 3. Outbound Shipments on 20 parcels with margins
    IF i <= 20 AND NOT EXISTS (SELECT 1 FROM shipments WHERE tenant_id = v_tenant_id AND fulfillment_order_id = v_fo_id) THEN
      INSERT INTO shipments (
        id, tenant_id, fulfillment_order_id, warehouse_id,
        carrier_id, service_id, carrier_account_id,
        direction, booking_state, active, status,
        chargeable_weight_g, shipping_fee,
        seller_freight_snapshot_vnd, purchase_expected_fee_vnd, reconciled_cost_vnd,
        picked_up_at, delivered_at, created_at, updated_at
      )
      VALUES (
        gen_random_uuid(), v_tenant_id, v_fo_id, v_hn_id,
        v_carrier, v_service, v_carrier_acc,
        'OUTBOUND', 'COMPLETED', true, v_ship_status,
        500, 35000,
        35000 + ((i % 5) * 5000),
        28000 + ((i % 5) * 4000),
        28000 + ((i % 5) * 4000),
        v_date + interval '4 hours',
        CASE WHEN i <= 14 THEN v_date + interval '36 hours' ELSE NULL END,
        v_date, v_date
      );
    END IF;
  END LOOP;
END $$;

-- ------------------------------------------------------------------------------
-- 10. Billable Events & Accrued Service Fees
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  v_tenant_id uuid := 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa';
  v_tariff_id uuid := '81b625d5-14ca-477c-b9a2-845f3d8a797a';
BEGIN
  INSERT INTO billable_events (
    id, tenant_id, fee_type, ref_type, ref_id, component_key,
    event_at, tariff_version_ref, service_tariff_version_id,
    quantity, unit, unit_price_vnd, amount_vnd, calculation_snapshot, created_at
  )
  VALUES
    (gen_random_uuid(), v_tenant_id, 'FULFILLMENT', 'ORDER', gen_random_uuid(), 'fulfillment-charge', now() - interval '14 days', v_tariff_id, v_tariff_id, 1, 'order', 1850000, 1850000, '{}'::jsonb, now() - interval '14 days'),
    (gen_random_uuid(), v_tenant_id, 'STORAGE', 'MONTH', gen_random_uuid(), 'storage-charge', now() - interval '12 days', v_tariff_id, v_tariff_id, 1, 'month', 650000, 650000, '{}'::jsonb, now() - interval '12 days'),
    (gen_random_uuid(), v_tenant_id, 'PICK_PACK', 'PARCEL', gen_random_uuid(), 'pick-pack-charge', now() - interval '8 days', v_tariff_id, v_tariff_id, 1, 'parcel', 920000, 920000, '{}'::jsonb, now() - interval '8 days'),
    (gen_random_uuid(), v_tenant_id, 'RECEIVING', 'INBOUND', gen_random_uuid(), 'receiving-charge', now() - interval '5 days', v_tariff_id, v_tariff_id, 1, 'inbound', 450000, 450000, '{}'::jsonb, now() - interval '5 days'),
    (gen_random_uuid(), v_tenant_id, 'FULFILLMENT', 'ORDER', gen_random_uuid(), 'fulfillment-charge-2', now() - interval '2 days', v_tariff_id, v_tariff_id, 1, 'order', 2100000, 2100000, '{}'::jsonb, now() - interval '2 days'),
    (gen_random_uuid(), v_tenant_id, 'SHIPPING', 'SHIPMENT', gen_random_uuid(), 'shipping-charge', now() - interval '1 days', v_tariff_id, v_tariff_id, 1, 'shipment', 1250000, 1250000, '{}'::jsonb, now() - interval '1 days')
  ON CONFLICT DO NOTHING;
END $$;

-- ------------------------------------------------------------------------------
-- 11. Seller Ledger Entries (Deposit & Operating)
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  v_tenant_id uuid := 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa';
BEGIN
  -- Deposit Ledger (3,000,000 VND deposited per BR-52)
  INSERT INTO seller_ledger_entries (
    id, tenant_id, account_kind, entry_type, signed_amount_vnd, source_type, source_id,
    component_key, effective_at, posted_at, evidence_ref, created_at
  )
  VALUES (
    '11111111-1111-4111-a111-000000000001', v_tenant_id, 'DEPOSIT', 'PAYMENT', 3000000,
    'BANK_RECEIPT', gen_random_uuid(), 'DEPOSIT', now() - interval '20 days', now() - interval '20 days',
    'bank-ref:VNT99281', now() - interval '20 days'
  )
  ON CONFLICT (id) DO NOTHING;

  -- Operating Ledger Entries
  INSERT INTO seller_ledger_entries (
    id, tenant_id, account_kind, entry_type, signed_amount_vnd, source_type, source_id,
    component_key, effective_at, posted_at, evidence_ref, created_at
  )
  VALUES
    ('22222222-2222-4222-a222-000000000001', v_tenant_id, 'OPERATING', 'PAYMENT', 15000000, 'BANK_RECEIPT', gen_random_uuid(), 'PREPAYMENT', now() - interval '18 days', now() - interval '18 days', 'bank-ref:VNT99282', now() - interval '18 days'),
    ('22222222-2222-4222-a222-000000000002', v_tenant_id, 'OPERATING', 'FEE', -2450000, 'BILLABLE_EVENT', gen_random_uuid(), 'STORAGE', now() - interval '15 days', now() - interval '15 days', 'event-ref:stg-01', now() - interval '15 days'),
    ('22222222-2222-4222-a222-000000000003', v_tenant_id, 'OPERATING', 'FEE', -450000, 'BILLABLE_EVENT', gen_random_uuid(), 'RECEIVING', now() - interval '12 days', now() - interval '12 days', 'event-ref:rcv-01', now() - interval '12 days')
  ON CONFLICT (id) DO NOTHING;
END $$;

-- Re-enable user triggers
ALTER TABLE shipments ENABLE TRIGGER USER;
ALTER TABLE fulfillment_orders ENABLE TRIGGER USER;
ALTER TABLE inventory_stocks ENABLE TRIGGER USER;
ALTER TABLE inventory_transactions ENABLE TRIGGER USER;
ALTER TABLE billable_events ENABLE TRIGGER USER;
ALTER TABLE commercial_agreements ENABLE TRIGGER USER;
ALTER TABLE seller_contracts ENABLE TRIGGER USER;
ALTER TABLE tenants ENABLE TRIGGER USER;
ALTER TABLE seller_ledger_entries ENABLE TRIGGER USER;

COMMIT;

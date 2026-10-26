-- SS-1099. SYNTHETIC ONLY: no real contract/signature/payment or physical stock.
-- Intentionally independent of the Sprint 3 seed's preloaded opening balances.
BEGIN;
DO $seed$
DECLARE
  seller uuid := '10990000-0000-4000-8000-000000000001';
  owner_id uuid := '10990000-0000-4000-8000-000000000002';
  warehouse uuid := '10990000-0000-4000-8000-000000000020';
  product uuid := '10990000-0000-4000-8000-000000000050';
  asn uuid := '10990000-0000-4000-8000-000000000060';
  fixture_date date;
  fixture_site text := coalesce(nullif(current_setting('orca.ss1099_site',true),''),'HN');
  local_password_hash text := '$argon2id$v=19$m=65536,p=4,t=3$tbxUp3fct6znYwqbZ4+4Yw$WsflekkVKKAuZgt3pzWy77ZQqOsVoC3gwE3YNSnh/9Q';
BEGIN
  IF current_database() <> 'orca_ss1099_test'
    OR shobj_description((SELECT oid FROM pg_database WHERE datname=current_database()), 'pg_database')
      IS DISTINCT FROM 'orca:ss1099:disposable' THEN
    RAISE EXCEPTION 'SS1099.UNSAFE_DATABASE';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ss1099-rice-demo',0));
  IF fixture_site NOT IN ('HN','DN') THEN RAISE EXCEPTION 'SS1099.INVALID_SITE'; END IF;
  IF EXISTS(SELECT 1 FROM warehouses WHERE id=warehouse AND code<>'SS1099-'||fixture_site) THEN
    RAISE EXCEPTION 'SS1099.SITE_CONFLICT';
  END IF;

  INSERT INTO tenants(id,name,slug,status,updated_at)
    VALUES(seller,'SYNTHETIC — Rice Screen 1','ss1099-rice-demo','ACTIVE',now())
    ON CONFLICT(id) DO NOTHING;
  IF NOT EXISTS(SELECT 1 FROM tenants WHERE id=seller AND slug='ss1099-rice-demo' AND deleted_at IS NULL) THEN
    RAISE EXCEPTION 'SS1099.FIXTURE_ID_CONFLICT';
  END IF;
  SELECT (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date INTO fixture_date FROM tenants WHERE id=seller;

  INSERT INTO roles(id,code,name,updated_at)
    SELECT gen_random_uuid(),code,code,now() FROM unnest(ARRAY[
      'SELLER_OWNER','SELLER_STAFF','ORCA_ADMIN','WAREHOUSE_MANAGER','WAREHOUSE_STAFF']) code
    ON CONFLICT(code) DO NOTHING;
  INSERT INTO users(id,tenant_id,email,password_hash,full_name,status,email_verified_at,updated_at)
    SELECT ('10990000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,seller,email,
      local_password_hash,'SYNTHETIC '||code,'ACTIVE',now(),now()
    FROM (VALUES(2,'rice-owner@ss1099.example.test','SELLER_OWNER'),
      (3,'rice-seller-staff@ss1099.example.test','SELLER_STAFF')) u(n,email,code)
    ON CONFLICT(id) DO NOTHING;
  INSERT INTO user_roles(user_id,tenant_id,role_id,updated_at)
    SELECT ('10990000-0000-4000-8000-'||lpad(u.n::text,12,'0'))::uuid,seller,r.id,now()
    FROM (VALUES(2,'SELLER_OWNER'),(3,'SELLER_STAFF')) u(n,code) JOIN roles r ON r.code=u.code
    ON CONFLICT DO NOTHING;
  INSERT INTO platform_users(id,email,password_hash,full_name,status,updated_at)
    SELECT ('10990000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,email,
      local_password_hash,'SYNTHETIC '||code,'ACTIVE',now()
    FROM (VALUES(10,'rice-admin@ss1099.example.test','ORCA_ADMIN'),
      (11,'rice-manager@ss1099.example.test','WAREHOUSE_MANAGER'),
      (12,'rice-whstaff@ss1099.example.test','WAREHOUSE_STAFF')) u(n,email,code)
    ON CONFLICT(id) DO NOTHING;
  INSERT INTO platform_user_roles(id,platform_user_id,role_id,updated_at)
    SELECT ('10990000-0000-4000-8000-'||lpad((100+u.n)::text,12,'0'))::uuid,
      ('10990000-0000-4000-8000-'||lpad(u.n::text,12,'0'))::uuid,r.id,now()
    FROM (VALUES(10,'ORCA_ADMIN'),(11,'WAREHOUSE_MANAGER'),(12,'WAREHOUSE_STAFF')) u(n,code)
      JOIN roles r ON r.code=u.code ON CONFLICT(id) DO NOTHING;

  -- Zero required fees keep the normal activation guard enabled without inventing payments.
  INSERT INTO subscription_plans(id,code,name,order_quota,api_call_quota,updated_at)
    VALUES('10990000-0000-4000-8000-000000000070','SS1099-LOCAL','SYNTHETIC zero-fee fixture',100,1000,now())
    ON CONFLICT(id) DO NOTHING;
  INSERT INTO service_plan_versions(id,plan_id,version_no,monthly_fee_vnd,sales_order_allowance,
    storage_allowance_m3,warehouse_allowance,included_services,effective_from,published_by_platform_user_id,updated_at)
    VALUES('10990000-0000-4000-8000-000000000071','10990000-0000-4000-8000-000000000070',1,
      0,100,10,1,'{}',fixture_date,'10990000-0000-4000-8000-000000000010',now())
    ON CONFLICT(id) DO NOTHING;
  INSERT INTO service_tariff_versions(id,code,version_no,effective_from,status,published_by_platform_user_id,updated_at)
    VALUES('10990000-0000-4000-8000-000000000072','SS1099-LOCAL',1,fixture_date,'PUBLISHED',
      '10990000-0000-4000-8000-000000000010',now()) ON CONFLICT(id) DO NOTHING;
  INSERT INTO seller_freight_tariff_versions(id,code,version_no,effective_from,status,reference_basis,updated_at)
    VALUES('10990000-0000-4000-8000-000000000073','SS1099-LOCAL',1,fixture_date,'PUBLISHED',
      '{"fixture":"SS-1099-SYNTHETIC-NOT-A-REAL-TARIFF"}',now()) ON CONFLICT(id) DO NOTHING;
  INSERT INTO seller_contracts(id,tenant_id,contract_kind,agreement_version_ref,plan_version_id,
    service_tariff_version_id,freight_tariff_version_id,status,confirmed_by_platform_user_id,
    confirmed_at,signed_evidence_key,effective_from,deposit_required_vnd,credit_limit_vnd,claim_cap_vnd,updated_at)
    VALUES('10990000-0000-4000-8000-000000000074',seller,'CUSTOM','SS1099-SYNTHETIC-NOT-A-REAL-AGREEMENT',
      '10990000-0000-4000-8000-000000000071','10990000-0000-4000-8000-000000000072',
      '10990000-0000-4000-8000-000000000073','CONFIRMED','10990000-0000-4000-8000-000000000010',
      fixture_date,'synthetic-only/ss1099/not-a-real-signature',fixture_date,0,0,0,now())
    ON CONFLICT(id) DO NOTHING;
  UPDATE tenants SET current_contract_id='10990000-0000-4000-8000-000000000074',
    service_status='ACTIVE',service_activated_at=now(),updated_at=now()
    WHERE id=seller AND current_contract_id IS NULL AND service_status='PENDING_ACTIVATION';

  INSERT INTO warehouses(id,tenant_id,ownership_scope,code,name,address,province_code,ward_code,
    latitude,longitude,daily_capacity,region,time_zone,operating_start_minute,operating_end_minute,cutoff_minute,updated_at)
    VALUES(warehouse,NULL,'PLATFORM','SS1099-'||fixture_site,'SYNTHETIC — Rice demo '||fixture_site,
      CASE WHEN fixture_site='DN' THEN 'Synthetic Da Nang warehouse' ELSE 'Synthetic Hanoi warehouse' END,
      CASE WHEN fixture_site='DN' THEN '48' ELSE '01' END,
      CASE WHEN fixture_site='DN' THEN '20194' ELSE '00004' END,
      CASE WHEN fixture_site='DN' THEN 16.0544 ELSE 21.0285 END,
      CASE WHEN fixture_site='DN' THEN 108.2022 ELSE 105.8542 END,
      1000,CASE WHEN fixture_site='DN' THEN 'CENTRAL' ELSE 'NORTH' END,'Asia/Ho_Chi_Minh',0,1440,1439,now())
    ON CONFLICT(id) DO NOTHING;
  INSERT INTO platform_user_warehouses(id,platform_user_id,warehouse_id,assigned_at,updated_at)
    SELECT ('10990000-0000-4000-8000-'||lpad((200+n)::text,12,'0'))::uuid,
      ('10990000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,warehouse,now(),now()
    FROM generate_series(11,12) n ON CONFLICT(id) DO NOTHING;
  INSERT INTO warehouse_zones(id,warehouse_id,code,zone_type,is_active,updated_at)
    SELECT ('10990000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,warehouse,
      'SS1099-'||kind,kind::"WarehouseZoneType",true,now()
    FROM (VALUES(30,'RECEIVING'),(31,'QUARANTINE'),(32,'STORAGE')) z(n,kind)
    ON CONFLICT(id) DO NOTHING;
  INSERT INTO bin_locations(id,warehouse_id,zone_id,code,barcode,max_weight_g,max_volume_m3,is_active,updated_at)
    SELECT ('10990000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,warehouse,
      ('10990000-0000-4000-8000-'||lpad(zone_n::text,12,'0'))::uuid,
      code,code,1500000,3,true,now()
    FROM (VALUES(40,30,'SS1099-RCV-01'),(41,31,'SS1099-QC-01'),
      (42,32,'SS1099-ST-01'),(43,32,'SS1099-ST-02')) b(n,zone_n,code)
    ON CONFLICT(id) DO NOTHING;
  INSERT INTO products(id,tenant_id,sku,barcode,name,weight_g,length_cm,width_cm,height_cm,declared_value,
    track_lot,manufacture_required,track_expiry,shelf_life_days,min_outbound_days,updated_at)
    VALUES(product,seller,'SS1099-RICE-5KG','SS1099-RICE-5KG','Gạo mẫu — bao 5 kg',5000,40,25,8,0,
      true,true,true,180,30,now()) ON CONFLICT(id) DO NOTHING;
  INSERT INTO inbound_shipments(id,tenant_id,warehouse_id,asn_code,external_reference,status,
    carton_label_refs,carton_count,created_by_user_id,updated_at)
    VALUES(asn,seller,warehouse,'SS1099-RICE-200','SS-1099-SYNTHETIC-200-BAGS','DRAFT','[]',20,owner_id,now())
    ON CONFLICT(id) DO NOTHING;
  INSERT INTO inbound_lines(id,tenant_id,inbound_shipment_id,warehouse_id,product_id,declared_qty,
    declared_lot_code,declared_expiry_on,line_no,updated_at)
    VALUES('10990000-0000-4000-8000-000000000061',seller,asn,warehouse,product,200,
      'SS1099-RICE-LOT',fixture_date+180,1,now()) ON CONFLICT(id) DO NOTHING;
END $seed$;
COMMIT;

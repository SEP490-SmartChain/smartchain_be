-- SS-1110: synthetic ORCA dataset, only on the marked disposable demo database.
-- Demo passwords are Demo@123456; never use these accounts in a deployed environment.
BEGIN;
CREATE FUNCTION pg_temp.orca_demo_uuid(seed text) RETURNS uuid
LANGUAGE sql IMMUTABLE STRICT AS $function$
  SELECT (substr(hash,1,8)||'-'||substr(hash,9,4)||'-4'||substr(hash,14,3)||'-8'||substr(hash,18,3)||'-'||substr(hash,21,12))::uuid
  FROM (SELECT md5(seed) AS hash) source;
$function$;
DO $$ BEGIN
  IF current_database() <> 'orca_demo_test'
    OR shobj_description((SELECT oid FROM pg_database WHERE datname=current_database()),'pg_database')
      IS DISTINCT FROM 'orca:sprint3:disposable' THEN
    RAISE EXCEPTION 'Refusing to seed an unmarked database';
  END IF;
END $$;

CREATE TEMP TABLE demo_warehouses AS
SELECT pg_temp.orca_demo_uuid('orca-demo-warehouse-' || code) AS id, code, province, ward, lat, lon
FROM (VALUES ('HN','01','00004',21.0285,105.8542),
 ('DN','48','20194',16.0544,108.2022),('HCM','79','26740',10.8231,106.6297))
 AS w(code,province,ward,lat,lon);
INSERT INTO warehouses(id,tenant_id,ownership_scope,code,name,address,province_code,ward_code,
 latitude,longitude,daily_capacity,cutoff_minute,time_zone,updated_at)
SELECT id,NULL,'PLATFORM','ORCA-'||code,'ORCA Demo '||code,'Synthetic demo warehouse',
 province,ward,lat,lon,1000,840,'Asia/Ho_Chi_Minh',now() FROM demo_warehouses
ON CONFLICT DO NOTHING;

INSERT INTO warehouse_zones(id,warehouse_id,code,zone_type,is_active,updated_at)
SELECT pg_temp.orca_demo_uuid('orca-demo-zone-'||w.code||'-'||z.kind),w.id,z.kind,
 z.kind::"WarehouseZoneType",true,now()
FROM demo_warehouses w CROSS JOIN (VALUES ('STORAGE'),('RECEIVING'),('PACKING'),('QUARANTINE')) z(kind)
ON CONFLICT DO NOTHING;
INSERT INTO bin_locations(id,warehouse_id,zone_id,code,barcode,max_weight_g,max_volume_m3,is_active,updated_at)
SELECT pg_temp.orca_demo_uuid('orca-demo-bin-'||w.code||'-'||n),w.id,
 pg_temp.orca_demo_uuid('orca-demo-zone-'||w.code||'-'||CASE WHEN n<=160 THEN 'STORAGE' WHEN n<=180 THEN 'RECEIVING'
 WHEN n<=190 THEN 'PACKING' ELSE 'QUARANTINE' END),
 w.code||'-'||lpad(n::text,3,'0'),'ORCA-'||w.code||'-'||lpad(n::text,3,'0'),500000,2,true,now()
FROM demo_warehouses w CROSS JOIN generate_series(1,200) n ON CONFLICT DO NOTHING;

INSERT INTO roles(id,code,name,updated_at)
SELECT pg_temp.orca_demo_uuid('orca-demo-role-'||code),code,code,now()
FROM unnest(ARRAY['SELLER_OWNER','SELLER_STAFF','ORCA_ADMIN','OPS_DISPATCHER',
 'WAREHOUSE_MANAGER','WAREHOUSE_STAFF','ORCA_ACCOUNTANT']) code ON CONFLICT(code) DO NOTHING;
INSERT INTO tenants(id,name,slug,status,updated_at)
SELECT pg_temp.orca_demo_uuid('orca-demo-seller-'||n),'ORCA Demo Seller '||n,'orca-demo-'||n,'ACTIVE',now()
FROM generate_series(1,3) n ON CONFLICT DO NOTHING;

DO $$ DECLARE seller integer; tenant uuid; BEGIN
FOR seller IN 1..3 LOOP
  tenant:=pg_temp.orca_demo_uuid('orca-demo-seller-'||seller);
  PERFORM set_config('app.current_tenant',tenant::text,true);
  INSERT INTO users(id,tenant_id,email,password_hash,full_name,status,email_verified_at,updated_at)
  SELECT pg_temp.orca_demo_uuid('orca-demo-user-'||seller||'-'||r.code),tenant,
    CASE WHEN r.code='SELLER_OWNER' THEN 'owner' ELSE 'staff' END||seller||'@orca.test',
    '$argon2id$v=19$m=65536,p=4,t=3$tbxUp3fct6znYwqbZ4+4Yw$WsflekkVKKAuZgt3pzWy77ZQqOsVoC3gwE3YNSnh/9Q',
    'Demo Seller '||seller||' '||r.code,'ACTIVE',now(),now()
  FROM roles r WHERE r.code IN ('SELLER_OWNER','SELLER_STAFF') ON CONFLICT DO NOTHING;
  INSERT INTO user_roles(user_id,role_id,tenant_id,updated_at)
  SELECT pg_temp.orca_demo_uuid('orca-demo-user-'||seller||'-'||r.code),r.id,tenant,now()
  FROM roles r WHERE r.code IN ('SELLER_OWNER','SELLER_STAFF') ON CONFLICT DO NOTHING;
END LOOP;
END $$;
INSERT INTO platform_users(id,email,password_hash,full_name,status,updated_at)
SELECT pg_temp.orca_demo_uuid('orca-demo-platform-'||code),
 CASE code WHEN 'ORCA_ADMIN' THEN 'admin' WHEN 'OPS_DISPATCHER' THEN 'ops'
 WHEN 'WAREHOUSE_MANAGER' THEN 'manager' WHEN 'WAREHOUSE_STAFF' THEN 'whstaff' ELSE 'accountant' END||'@orca.test',
 '$argon2id$v=19$m=65536,p=4,t=3$tbxUp3fct6znYwqbZ4+4Yw$WsflekkVKKAuZgt3pzWy77ZQqOsVoC3gwE3YNSnh/9Q',code,'ACTIVE',now()
FROM roles WHERE code IN ('ORCA_ADMIN','OPS_DISPATCHER','WAREHOUSE_MANAGER','WAREHOUSE_STAFF','ORCA_ACCOUNTANT')
ON CONFLICT DO NOTHING;
INSERT INTO platform_user_roles(id,platform_user_id,role_id,assigned_at,updated_at)
SELECT pg_temp.orca_demo_uuid('orca-demo-platform-grant-'||r.code),pg_temp.orca_demo_uuid('orca-demo-platform-'||r.code),r.id,now(),now()
FROM roles r WHERE r.code IN ('ORCA_ADMIN','OPS_DISPATCHER','WAREHOUSE_MANAGER','WAREHOUSE_STAFF','ORCA_ACCOUNTANT')
ON CONFLICT DO NOTHING;
INSERT INTO platform_user_warehouses(id,platform_user_id,warehouse_id,assigned_at,updated_at)
SELECT pg_temp.orca_demo_uuid('orca-demo-assignment-'||r.code||w.code),pg_temp.orca_demo_uuid('orca-demo-platform-'||r.code),w.id,now(),now()
FROM roles r CROSS JOIN demo_warehouses w
WHERE r.code IN ('OPS_DISPATCHER','WAREHOUSE_MANAGER','WAREHOUSE_STAFF') ON CONFLICT DO NOTHING;

CREATE TEMP TABLE demo_skus AS
SELECT pg_temp.orca_demo_uuid('orca-demo-sku-'||seller||'-'||sku) id,
 pg_temp.orca_demo_uuid('orca-demo-seller-'||seller) tenant_id,seller,sku,(seller-1)*10+sku ordinal
FROM generate_series(1,3) seller CROSS JOIN generate_series(1,10) sku;
INSERT INTO products(id,tenant_id,sku,name,weight_g,length_cm,width_cm,height_cm,declared_value,
 track_lot,track_expiry,shelf_life_days,min_outbound_days,declared_cost_vnd,updated_at)
SELECT id,tenant_id,'ORCA-S'||seller||'-'||lpad(sku::text,2,'0'),'Demo SKU '||ordinal,
 250,10,10,10,100000,true,sku%3<>0,CASE WHEN sku%3<>0 THEN 180 END,30,50000,now()
FROM demo_skus ON CONFLICT DO NOTHING;
CREATE TEMP TABLE demo_lots AS
SELECT pg_temp.orca_demo_uuid('orca-demo-lot-'||s.ordinal||'-'||n) id,s.tenant_id,s.seller,s.sku,s.ordinal,
 n lot_no,CASE WHEN s.sku%3=0 THEN 'SELLABLE' WHEN n=1 THEN 'SELLABLE'
 WHEN s.sku=1 THEN 'EXPIRED' WHEN s.sku=2 THEN 'NEAR_EXPIRY_LOCKED'
 WHEN s.sku=4 THEN 'QUARANTINE' WHEN s.sku=5 THEN 'RECALLED' ELSE 'NEAR_EXPIRY' END status,
 CASE WHEN s.sku%3=0 THEN NULL WHEN n=1 THEN current_date+120
 WHEN s.sku=1 THEN current_date-1 WHEN s.sku=2 THEN current_date+10 ELSE current_date+45 END expires_on
FROM demo_skus s CROSS JOIN generate_series(1,2) n;
INSERT INTO product_lots(id,tenant_id,product_id,lot_code,manufactured_on,expires_on,first_received_at,
 status,recall_reason,recalled_at,updated_at)
SELECT l.id,l.tenant_id,s.id,'LOT-'||l.ordinal||'-'||l.lot_no,
 CASE WHEN l.expires_on IS NOT NULL THEN l.expires_on-180 END,l.expires_on,
 now()-interval '20 days'+l.lot_no*interval '1 hour',l.status::"LotStatus",
 CASE WHEN l.status='RECALLED' THEN 'Synthetic recall fixture' END,
 CASE WHEN l.status='RECALLED' THEN now() END,now()
FROM demo_lots l JOIN demo_skus s ON s.ordinal=l.ordinal ON CONFLICT DO NOTHING;

INSERT INTO inventory_stocks(id,tenant_id,warehouse_id,product_id,lot_id,bin_id,position_kind,stock_state,
 unit_weight_g,unit_volume_m3,on_hand_qty,reserved_qty,updated_at)
SELECT pg_temp.orca_demo_uuid('orca-demo-stock-'||w.code||'-'||l.ordinal||'-'||l.lot_no),l.tenant_id,w.id,s.id,l.id,
 pg_temp.orca_demo_uuid('orca-demo-bin-'||w.code||'-'||((l.ordinal-1)*2+l.lot_no)),'LOT_BIN',
 CASE WHEN l.status IN ('SELLABLE','NEAR_EXPIRY') THEN 'SELLABLE'::"StockState" ELSE 'QUARANTINE'::"StockState" END,
 250,0.001,100,0,now()
FROM demo_lots l JOIN demo_skus s ON s.ordinal=l.ordinal CROSS JOIN demo_warehouses w ON CONFLICT DO NOTHING;
INSERT INTO inventory_transactions(id,tenant_id,warehouse_id,product_id,stock_id,lot_id,bin_id,type,
 on_hand_delta,reserved_delta,on_hand_after,reserved_after,ref_type,ref_id,operation_key,actor_scope,system_reference,updated_at)
SELECT pg_temp.orca_demo_uuid('orca-demo-opening-'||s.id),s.tenant_id,s.warehouse_id,s.product_id,s.id,s.lot_id,s.bin_id,'IN',
 s.on_hand_qty,0,s.on_hand_qty,0,'demo_opening_balance',s.id,'demo-opening:'||s.id,'SYSTEM','synthetic-demo-seed',now()
FROM inventory_stocks s JOIN demo_skus p ON p.id=s.product_id ON CONFLICT DO NOTHING;
COMMIT;

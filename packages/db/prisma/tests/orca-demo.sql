-- Seed acceptance checks on a disposable database, including safe repeat and real seller RLS.
CREATE FUNCTION pg_temp.orca_demo_uuid(seed text) RETURNS uuid
LANGUAGE sql IMMUTABLE STRICT AS $function$
  SELECT (substr(hash,1,8)||'-'||substr(hash,9,4)||'-4'||substr(hash,14,3)||'-8'||substr(hash,18,3)||'-'||substr(hash,21,12))::uuid
  FROM (SELECT md5(seed) AS hash) source;
$function$;
DO $$ BEGIN
  IF (SELECT count(*) FROM warehouses WHERE code IN ('ORCA-HN','ORCA-DN','ORCA-HCM')
      AND tenant_id IS NULL AND ownership_scope='PLATFORM') <> 3 THEN RAISE EXCEPTION 'Expected 3 platform warehouses'; END IF;
  IF (SELECT count(*) FROM bin_locations) <> 600 THEN RAISE EXCEPTION 'Expected 600 bins'; END IF;
  IF (SELECT count(*) FROM tenants WHERE slug LIKE 'orca-demo-%') <> 3 THEN RAISE EXCEPTION 'Expected 3 sellers'; END IF;
  IF (SELECT count(*) FROM products) <> 30 THEN RAISE EXCEPTION 'Expected 30 SKUs'; END IF;
  IF (SELECT count(*) FROM product_lots) <> 60 THEN RAISE EXCEPTION 'Expected 60 lots'; END IF;
  IF (SELECT count(*) FROM inventory_stocks) <> 180 THEN RAISE EXCEPTION 'Expected 180 positions'; END IF;
  IF (SELECT count(*) FROM inventory_transactions) <> 180 THEN RAISE EXCEPTION 'Expected 180 opening balances'; END IF;
  IF EXISTS(SELECT 1 FROM inventory_stocks s JOIN inventory_transactions t ON t.stock_id=s.id
    WHERE t.on_hand_after<>s.on_hand_qty OR t.lot_id<>s.lot_id OR t.bin_id<>s.bin_id) THEN
    RAISE EXCEPTION 'Opening balance/provenance mismatch'; END IF;
  IF NOT EXISTS(SELECT 1 FROM product_lots WHERE status='NEAR_EXPIRY') THEN RAISE EXCEPTION 'Missing near expiry lot'; END IF;
  IF NOT EXISTS(SELECT 1 FROM product_lots WHERE status='EXPIRED') THEN RAISE EXCEPTION 'Missing expired lot'; END IF;
END $$;
BEGIN;
SET LOCAL ROLE app_user;
SELECT set_config('app.actor_scope','TENANT',true),
 set_config('app.seller_user',pg_temp.orca_demo_uuid('orca-demo-user-1-SELLER_OWNER')::text,true),
 set_config('app.current_tenant',pg_temp.orca_demo_uuid('orca-demo-seller-1')::text,true),
 set_config('app.orca_action','inventory.read',true);
DO $$ BEGIN
  IF (SELECT count(*) FROM inventory_stocks) <> 60 THEN RAISE EXCEPTION 'Seller RLS row count mismatch'; END IF;
  IF EXISTS(SELECT 1 FROM inventory_stocks WHERE tenant_id<>pg_temp.orca_demo_uuid('orca-demo-seller-1')) THEN
    RAISE EXCEPTION 'Seller RLS leak'; END IF;
END $$;
ROLLBACK;
SELECT 'PASS: ORCA seed counts, provenance, statuses and seller RLS' AS result;

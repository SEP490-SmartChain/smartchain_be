-- Post-seed assertions. The runner owns the new database; no application bypass.
DO $$
DECLARE seller uuid:='10990000-0000-4000-8000-000000000001';
  site text:=coalesce(nullif(current_setting('orca.ss1099_site',true),''),'HN');
BEGIN
  IF current_database()<>'orca_ss1099_test' THEN RAISE EXCEPTION 'Wrong test database'; END IF;
  IF NOT EXISTS(SELECT 1 FROM warehouses WHERE id='10990000-0000-4000-8000-000000000020'
    AND code='SS1099-'||site
    AND region=CASE WHEN site='DN' THEN 'CENTRAL' ELSE 'NORTH' END
    AND province_code=CASE WHEN site='DN' THEN '48' ELSE '01' END) THEN
    RAISE EXCEPTION 'Rice receiving site incorrect';
  END IF;
  IF (SELECT count(*) FROM tenants WHERE slug='ss1099-rice-demo' AND service_status='ACTIVE')<>1
    OR (SELECT count(*) FROM users WHERE tenant_id=seller AND status='ACTIVE')<>2
    OR (SELECT count(*) FROM platform_users WHERE email LIKE '%@ss1099.example.test' AND status='ACTIVE')<>3
    OR (SELECT count(*) FROM platform_user_warehouses WHERE warehouse_id='10990000-0000-4000-8000-000000000020' AND revoked_at IS NULL)<>2 THEN
    RAISE EXCEPTION 'Rice principals/assignment missing or duplicate';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM products WHERE tenant_id=seller AND sku='SS1099-RICE-5KG'
    AND weight_g=5000 AND length_cm*width_cm*height_cm/1000000=0.008 AND track_lot AND track_expiry AND manufacture_required) THEN
    RAISE EXCEPTION 'Rice physical or date policy incorrect';
  END IF;
  IF (SELECT count(*) FROM bin_locations WHERE warehouse_id='10990000-0000-4000-8000-000000000020'
    AND is_active AND max_weight_g>=1000000 AND max_volume_m3>=1.6)<>4 THEN
    RAISE EXCEPTION 'Rice destination capacity insufficient';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM inbound_shipments a JOIN inbound_lines l ON l.inbound_shipment_id=a.id
    JOIN tenants t ON t.id=a.tenant_id WHERE a.tenant_id=seller AND a.asn_code='SS1099-RICE-200'
    AND a.status='DRAFT' AND a.carton_count=20 AND l.declared_qty=200
    AND l.declared_expiry_on=(t.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date+180) THEN
    RAISE EXCEPTION 'Rice draft/quantity/expiry missing';
  END IF;
  IF EXISTS(SELECT 1 FROM product_lots WHERE tenant_id=seller)
    OR EXISTS(SELECT 1 FROM inbound_receipts WHERE tenant_id=seller)
    OR EXISTS(SELECT 1 FROM inventory_stocks WHERE tenant_id=seller)
    OR EXISTS(SELECT 1 FROM inventory_transactions WHERE tenant_id=seller)
    OR EXISTS(SELECT 1 FROM billable_events WHERE tenant_id=seller)
    OR EXISTS(SELECT 1 FROM payment_transactions WHERE tenant_id=seller) THEN
    RAISE EXCEPTION 'Fixture fabricated physical/financial evidence';
  END IF;
END $$;
SELECT 'PASS: Rice declarations, dimensions, capacity, principals and zero physical/financial effects';

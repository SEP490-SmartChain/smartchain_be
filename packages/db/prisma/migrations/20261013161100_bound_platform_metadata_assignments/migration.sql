BEGIN;
SET LOCAL lock_timeout='3s';
-- Superuser-like warehouse roles must still have a live assignment to the selected
-- warehouse before product metadata is projected for inventory/ASN reads.
CREATE OR REPLACE FUNCTION orca_stock_product_reader(seller uuid,product uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE selected uuid:=nullif(current_setting('app.warehouse',true),'')::uuid;
BEGIN
 IF current_setting('app.actor_scope',true) IS DISTINCT FROM 'PLATFORM'
 OR current_setting('app.orca_action',true) IS DISTINCT FROM 'inventory.read'
 OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
 OR NOT coalesce(public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER','OPS_DISPATCHER']),false)
 OR NOT EXISTS(SELECT 1 FROM platform_user_warehouses a
   WHERE a.platform_user_id=nullif(current_setting('app.platform_user',true),'')::uuid
     AND a.warehouse_id=selected AND a.revoked_at IS NULL)
 THEN RETURN false;END IF;
 RETURN EXISTS(SELECT 1 FROM inventory_stocks s WHERE s.product_id=product AND s.tenant_id=seller AND s.warehouse_id=selected)
 OR EXISTS(SELECT 1 FROM inventory_transactions t WHERE t.product_id=product AND t.tenant_id=seller AND t.warehouse_id=selected);
END $$;

CREATE OR REPLACE FUNCTION orca_asn_product_reader(seller uuid,product uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE selected uuid:=nullif(current_setting('app.warehouse',true),'')::uuid;
BEGIN
 IF current_setting('app.actor_scope',true) IS DISTINCT FROM 'PLATFORM'
 OR current_setting('app.orca_action',true) IS DISTINCT FROM 'asn.read'
 OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
 OR NOT coalesce(public.orca_has_platform_role(ARRAY['ORCA_ADMIN','OPS_DISPATCHER','WAREHOUSE_MANAGER','WAREHOUSE_STAFF']),false)
 OR NOT EXISTS(SELECT 1 FROM platform_user_warehouses a
   WHERE a.platform_user_id=nullif(current_setting('app.platform_user',true),'')::uuid
     AND a.warehouse_id=selected AND a.revoked_at IS NULL)
 THEN RETURN false;END IF;
 RETURN EXISTS(SELECT 1 FROM inbound_lines l WHERE l.product_id=product AND l.tenant_id=seller AND l.warehouse_id=selected);
END $$;
COMMIT;

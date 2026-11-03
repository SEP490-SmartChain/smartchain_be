BEGIN;
SET LOCAL lock_timeout='3s';
-- A direct assignment subquery in a CASE still requires its table ACL while planning.
-- Resolve only this authorization boolean; the worker receives no assignment-table grant.
CREATE FUNCTION orca_stock_product_reader(seller uuid,product uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE selected uuid:=nullif(current_setting('app.warehouse',true),'')::uuid;
BEGIN
 IF current_setting('app.actor_scope',true) IS DISTINCT FROM 'PLATFORM'
 OR current_setting('app.orca_action',true) IS DISTINCT FROM 'inventory.read'
 OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
 OR NOT coalesce(public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER','OPS_DISPATCHER']) AND public.orca_warehouse_allowed(selected),false)
 THEN RETURN false;END IF;
 RETURN EXISTS(SELECT 1 FROM inventory_stocks s WHERE s.product_id=product AND s.tenant_id=seller AND s.warehouse_id=selected)
 OR EXISTS(SELECT 1 FROM inventory_transactions t WHERE t.product_id=product AND t.tenant_id=seller AND t.warehouse_id=selected);
END $$;
REVOKE ALL ON FUNCTION orca_stock_product_reader(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_stock_product_reader(uuid,uuid) TO PUBLIC;
ALTER POLICY orca_inventory_platform_projection ON products USING(
 CASE WHEN current_setting('app.system_job',true)='expiry_scan'
 THEN orca_expiry_scope(tenant_id,NULL) AND id IN (SELECT product_id FROM product_lots WHERE id::text=current_setting('app.job_id',true))
 ELSE orca_stock_product_reader(tenant_id,id) OR orca_asn_count_product_allowed(tenant_id,id)
 OR orca_asn_qc_product_allowed(tenant_id,id) OR orca_asn_review_product_allowed(tenant_id,id) OR orca_receipt_stock_product_allowed(tenant_id,id) END);
COMMIT;

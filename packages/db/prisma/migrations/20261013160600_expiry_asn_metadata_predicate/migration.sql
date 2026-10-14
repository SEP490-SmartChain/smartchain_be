BEGIN;
SET LOCAL lock_timeout='3s';
CREATE FUNCTION orca_asn_product_reader(seller uuid,product uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE selected uuid:=nullif(current_setting('app.warehouse',true),'')::uuid;
BEGIN
 IF current_setting('app.actor_scope',true) IS DISTINCT FROM 'PLATFORM'
 OR current_setting('app.orca_action',true) IS DISTINCT FROM 'asn.read'
 OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
 OR NOT coalesce(public.orca_has_platform_role(ARRAY['ORCA_ADMIN','OPS_DISPATCHER','WAREHOUSE_MANAGER','WAREHOUSE_STAFF']) AND public.orca_warehouse_allowed(selected),false)
 THEN RETURN false;END IF;
 RETURN EXISTS(SELECT 1 FROM inbound_lines l WHERE l.product_id=product AND l.tenant_id=seller AND l.warehouse_id=selected);
END $$;
REVOKE ALL ON FUNCTION orca_asn_product_reader(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_asn_product_reader(uuid,uuid) TO PUBLIC;
ALTER POLICY orca_asn_platform_projection ON products USING(
 CASE WHEN current_setting('app.system_job',true)='expiry_scan'
 THEN orca_expiry_scope(tenant_id,NULL) AND id IN (SELECT product_id FROM product_lots WHERE id::text=current_setting('app.job_id',true))
 ELSE orca_asn_product_reader(tenant_id,id) OR orca_asn_count_product_allowed(tenant_id,id)
 OR orca_asn_qc_product_allowed(tenant_id,id) OR orca_asn_review_product_allowed(tenant_id,id) OR orca_receipt_stock_product_allowed(tenant_id,id) END);
COMMIT;

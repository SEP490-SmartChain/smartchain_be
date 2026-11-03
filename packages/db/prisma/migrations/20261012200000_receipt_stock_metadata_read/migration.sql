-- SS-1072: assigned Staff needs SKU metadata for P3 receive weight/volume and shelf-life checks.
-- Read only SKUs linked to a counted, Manager-approved receipt in this selected warehouse.
BEGIN;
SET LOCAL lock_timeout='3s';
CREATE FUNCTION orca_receipt_stock_product_allowed(seller uuid,product uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE selected uuid:=nullif(current_setting('app.warehouse',true),'')::uuid;
BEGIN
 IF current_setting('app.actor_scope',true) IS DISTINCT FROM 'PLATFORM'
  OR current_setting('app.orca_action',true) IS DISTINCT FROM 'inventory.update'
  OR nullif(current_setting('app.current_tenant',true),'') IS NOT NULL
  OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
  OR NOT coalesce(public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF']) AND public.orca_warehouse_allowed(selected),false)
 THEN RETURN false; END IF;
 RETURN EXISTS(SELECT 1 FROM public.receiving_records r
  JOIN public.product_lots l ON l.id=r.lot_id AND l.tenant_id=r.tenant_id
  JOIN public.inbound_receipts h ON h.id=r.receipt_id AND h.tenant_id=r.tenant_id AND h.warehouse_id=r.warehouse_id
  WHERE r.tenant_id=seller AND l.product_id=product AND r.warehouse_id=selected
    AND r.count_id IS NOT NULL AND r.qc_state='APPROVED' AND r.approved_by_platform_user_id IS NOT NULL
    AND r.evidence_key LIKE 'receipt-review:%' AND h.status IN ('APPROVED','COMPLETED'));
END $$;
DO $$ DECLARE p record; BEGIN
 FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) AS expression FROM pg_policy
 WHERE polrelid='products'::regclass AND polcmd='r' LOOP
  EXECUTE format('ALTER POLICY %I ON products USING ((%s) OR public.orca_receipt_stock_product_allowed(tenant_id,id))',p.polname,p.expression);
 END LOOP;
 CREATE POLICY orca_receipt_stock_metadata ON products FOR SELECT USING(orca_receipt_stock_product_allowed(tenant_id,id));
END $$;
-- Existing inventory metadata triggers still forbid changing the SKU; no write grant added.
COMMIT;

BEGIN;
SET LOCAL lock_timeout='3s';

-- These helpers also occur in policies read by unrelated, least-privilege workers.
-- A SQL boolean expression can plan its subquery before checking the action.
-- Keep protected lookups behind an invoker-rights procedural gate instead of
-- granting workers access to Staff assignments or receipt source rows.
CREATE OR REPLACE FUNCTION orca_receipt_ai_allowed(warehouse uuid, operation text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
 IF (current_setting('app.actor_scope',true)='PLATFORM'
 AND nullif(current_setting('app.seller_user',true),'') IS NULL
 AND nullif(current_setting('app.current_tenant',true),'') IS NULL
 AND current_setting('app.orca_action',true)='receipt_ai.'||operation
 AND operation IN ('read','create','update')
 AND warehouse=nullif(current_setting('app.warehouse',true),'')::uuid) IS NOT TRUE THEN
   RETURN false;
 END IF;
 IF public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF']) IS NOT TRUE THEN
   RETURN false;
 END IF;
 RETURN EXISTS(SELECT 1 FROM public.platform_user_warehouses a
   WHERE a.platform_user_id=nullif(current_setting('app.platform_user',true),'')::uuid
   AND a.warehouse_id=warehouse AND a.revoked_at IS NULL);
END $$;

CREATE OR REPLACE FUNCTION orca_receipt_ai_product(seller uuid, product uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
 IF public.orca_receipt_ai_context(nullif(current_setting('app.warehouse',true),'')::uuid) IS NOT TRUE THEN
   RETURN false;
 END IF;
 RETURN EXISTS(SELECT 1 FROM public.inbound_lines l JOIN public.inbound_receipts r
 ON r.inbound_shipment_id=l.inbound_shipment_id AND r.tenant_id=l.tenant_id AND r.warehouse_id=l.warehouse_id
 WHERE l.tenant_id=seller AND l.product_id=product AND l.warehouse_id=nullif(current_setting('app.warehouse',true),'')::uuid);
END $$;
COMMIT;

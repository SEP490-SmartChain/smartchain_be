-- SS-1118: UC-46/47 platform readers have no seller identity. Only expose SKU
-- dependencies actually referenced by visible stock/ledger in the selected assigned
-- warehouse. SELECT-only: the existing tenant write policy is unchanged.
BEGIN;
SET LOCAL lock_timeout='3s';
CREATE POLICY orca_inventory_platform_projection ON products FOR SELECT USING (
 current_setting('app.actor_scope',true)='PLATFORM'
 AND current_setting('app.orca_action',true)='inventory.read'
 AND nullif(current_setting('app.seller_user',true),'') IS NULL
 AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER','OPS_DISPATCHER'])
 AND EXISTS (
  SELECT 1 FROM platform_user_warehouses a
  WHERE a.platform_user_id=nullif(current_setting('app.platform_user',true),'')::uuid
   AND a.warehouse_id=nullif(current_setting('app.warehouse',true),'')::uuid
   AND a.revoked_at IS NULL
 )
 AND (
  EXISTS (SELECT 1 FROM inventory_stocks s WHERE s.product_id=products.id
   AND s.tenant_id=products.tenant_id
   AND s.warehouse_id=nullif(current_setting('app.warehouse',true),'')::uuid)
  OR EXISTS (SELECT 1 FROM inventory_transactions t WHERE t.product_id=products.id
   AND t.tenant_id=products.tenant_id
   AND t.warehouse_id=nullif(current_setting('app.warehouse',true),'')::uuid)
 )
);
COMMIT;

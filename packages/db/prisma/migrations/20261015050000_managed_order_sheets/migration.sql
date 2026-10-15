-- Additive protection for the existing integration table; credentials are encrypted by the application.
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE UNIQUE INDEX managed_order_sheet_per_seller ON integration_connections(tenant_id,provider)
 WHERE provider='ORCA_MANAGED_ORDER_SHEETS' AND deleted_at IS NULL;
ALTER TABLE integration_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration_connections FORCE ROW LEVEL SECURITY;
CREATE POLICY orca_managed_sheet_access ON integration_connections FOR ALL USING (
 provider='ORCA_MANAGED_ORDER_SHEETS'
 AND current_setting('app.actor_scope',true)='TENANT'
 AND tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid
 AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
 AND current_setting('app.orca_action',true) IN ('orders.read','orders.create'))
 WITH CHECK (provider='ORCA_MANAGED_ORDER_SHEETS'
 AND current_setting('app.actor_scope',true)='TENANT'
 AND tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid
 AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
 AND current_setting('app.orca_action',true)='orders.create');
CREATE POLICY orca_managed_sheet_read_guard ON integration_connections AS RESTRICTIVE FOR SELECT USING (
 provider <> 'ORCA_MANAGED_ORDER_SHEETS' OR (
 current_setting('app.actor_scope',true)='TENANT'
 AND tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid
 AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
 AND current_setting('app.orca_action',true) IN ('orders.read','orders.create')));
CREATE POLICY orca_managed_sheet_insert_guard ON integration_connections AS RESTRICTIVE FOR INSERT WITH CHECK (
 provider <> 'ORCA_MANAGED_ORDER_SHEETS' OR (
 current_setting('app.actor_scope',true)='TENANT'
 AND tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid
 AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
 AND current_setting('app.orca_action',true)='orders.create'));
CREATE POLICY orca_managed_sheet_update_guard ON integration_connections AS RESTRICTIVE FOR UPDATE USING (
 provider <> 'ORCA_MANAGED_ORDER_SHEETS' OR (
 current_setting('app.actor_scope',true)='TENANT'
 AND tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid
 AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
 AND current_setting('app.orca_action',true)='orders.create'))
 WITH CHECK (provider <> 'ORCA_MANAGED_ORDER_SHEETS' OR (
 current_setting('app.actor_scope',true)='TENANT'
 AND tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid
 AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
 AND current_setting('app.orca_action',true)='orders.create'));
CREATE POLICY orca_managed_sheet_delete_guard ON integration_connections AS RESTRICTIVE FOR DELETE USING (provider <> 'ORCA_MANAGED_ORDER_SHEETS');
COMMIT;

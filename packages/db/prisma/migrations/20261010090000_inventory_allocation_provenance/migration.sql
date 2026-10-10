-- SS-1122: inventory owns source allocation counters, not fulfillment order orchestration.
BEGIN;
SET LOCAL lock_timeout='3s';
DO $$ DECLARE op text; expr text; BEGIN
 FOREACH op IN ARRAY ARRAY['create','update'] LOOP
  expr=format('public.orca_resource_allowed(''execution'',tenant_id,warehouse_id,%L) OR (current_setting(''app.orca_action'',true)=''inventory.update'' AND public.orca_resource_allowed(''inventory'',tenant_id,warehouse_id,''update''))',op);
  EXECUTE format('DROP POLICY orca_%s ON fulfillment_item_lots',op);
  EXECUTE format('DROP POLICY orca_%s_guard ON fulfillment_item_lots',op);
  IF op='create' THEN
   EXECUTE format('CREATE POLICY orca_create ON fulfillment_item_lots FOR INSERT WITH CHECK (%s)',expr);
   EXECUTE format('CREATE POLICY orca_create_guard ON fulfillment_item_lots AS RESTRICTIVE FOR INSERT WITH CHECK (%s)',expr);
  ELSE
   EXECUTE format('CREATE POLICY orca_update ON fulfillment_item_lots FOR UPDATE USING (%s) WITH CHECK (%s)',expr,expr);
   EXECUTE format('CREATE POLICY orca_update_guard ON fulfillment_item_lots AS RESTRICTIVE FOR UPDATE USING (%s) WITH CHECK (%s)',expr,expr);
  END IF;
 END LOOP;
END $$;

-- SELECT FOR SHARE needs the UPDATE policy as well as SELECT. Permit metadata locks,
-- but reject actual metadata changes under inventory.update (catalog/lot owners retain them).
CREATE FUNCTION orca_inventory_metadata_lock_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF current_setting('app.orca_action',true)='inventory.update' AND NEW IS DISTINCT FROM OLD THEN
  RAISE EXCEPTION 'Inventory may lock but cannot change SKU/lot metadata' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;
DO $$ DECLARE t text; p record; expr text; BEGIN
 FOREACH t IN ARRAY ARRAY['products','product_lots'] LOOP
  FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) AS expression,polpermissive
    FROM pg_policy WHERE polrelid=t::regclass AND polcmd='w' LOOP
   expr='('||p.expression||') OR (current_setting(''app.orca_action'',true)=''inventory.update'' AND public.orca_resource_allowed(''inventory'',tenant_id,nullif(current_setting(''app.warehouse'',true),'''')::uuid,''update''))';
   EXECUTE format('ALTER POLICY %I ON %I USING (%s) WITH CHECK (%s)',p.polname,t,expr,expr);
  END LOOP;
  EXECUTE format('CREATE TRIGGER orca_inventory_metadata_lock_guard BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION orca_inventory_metadata_lock_guard()',t);
 END LOOP;
END $$;
COMMIT;

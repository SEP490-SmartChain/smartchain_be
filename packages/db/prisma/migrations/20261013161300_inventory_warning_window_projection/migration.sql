BEGIN;
SET LOCAL lock_timeout='3s';

-- Inventory readers need the effective warning window for a lot list, while
-- notification recipients and channel settings remain private to their owner.
CREATE FUNCTION orca_inventory_warning_days(seller uuid, warehouse uuid, fallback integer)
RETURNS integer
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public
SET row_security=off AS $$
DECLARE selected integer;
BEGIN
 IF current_setting('app.orca_action',true) IS DISTINCT FROM 'inventory.read'
   OR NOT public.orca_resource_allowed('inventory',seller,warehouse,'read')
 THEN RETURN fallback; END IF;
 IF current_setting('app.actor_scope',true)='PLATFORM'
   AND NOT EXISTS (
     SELECT 1 FROM public.platform_user_warehouses a
     WHERE a.platform_user_id=nullif(current_setting('app.platform_user',true),'')::uuid
       AND a.warehouse_id=warehouse AND a.revoked_at IS NULL
   )
 THEN RETURN fallback; END IF;
 SELECT COALESCE(ws.warning_days,ss.warning_days) INTO selected
 FROM (SELECT 1) seed
 LEFT JOIN public.inventory_notification_settings ws
   ON ws.tenant_id=seller AND ws.scope_key=warehouse::text
 LEFT JOIN public.inventory_notification_settings ss
   ON ss.tenant_id=seller AND ss.scope_key='seller';
 RETURN COALESCE(selected,fallback);
END $$;
REVOKE ALL ON FUNCTION orca_inventory_warning_days(uuid,uuid,integer) FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN
   GRANT EXECUTE ON FUNCTION orca_inventory_warning_days(uuid,uuid,integer) TO app_user;
 END IF;
END $$;
COMMIT;

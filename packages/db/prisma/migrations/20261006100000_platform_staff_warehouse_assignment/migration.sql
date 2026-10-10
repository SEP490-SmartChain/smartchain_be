BEGIN;
SET LOCAL lock_timeout = '5s';

-- Owner reads stay unchanged. Only a current ORCA_ADMIN may manage assignments,
-- under the explicit staff action; no blanket app.is_platform_admin context.
DROP POLICY platform_user_warehouse_admin ON platform_user_warehouses;
CREATE POLICY platform_user_warehouse_admin_read ON platform_user_warehouses
  FOR SELECT USING (
    current_setting('app.actor_scope', true) = 'PLATFORM'
    AND current_setting('app.orca_action', true) IN ('staff.read', 'staff.update')
    AND public.orca_has_platform_role(ARRAY['ORCA_ADMIN'])
  );
CREATE POLICY platform_user_warehouse_admin_insert ON platform_user_warehouses
  FOR INSERT WITH CHECK (
    current_setting('app.actor_scope', true) = 'PLATFORM'
    AND current_setting('app.orca_action', true) = 'staff.update'
    AND public.orca_has_platform_role(ARRAY['ORCA_ADMIN'])
    AND assigned_by = nullif(current_setting('app.platform_user', true), '')::uuid
  );
CREATE POLICY platform_user_warehouse_admin_update ON platform_user_warehouses
  FOR UPDATE USING (
    current_setting('app.actor_scope', true) = 'PLATFORM'
    AND current_setting('app.orca_action', true) = 'staff.update'
    AND public.orca_has_platform_role(ARRAY['ORCA_ADMIN'])
  ) WITH CHECK (
    current_setting('app.actor_scope', true) = 'PLATFORM'
    AND current_setting('app.orca_action', true) = 'staff.update'
    AND public.orca_has_platform_role(ARRAY['ORCA_ADMIN'])
  );
COMMIT;

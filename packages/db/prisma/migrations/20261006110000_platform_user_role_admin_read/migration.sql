BEGIN;
SET LOCAL lock_timeout = '5s';

-- Allow ORCA_ADMIN under staff.read or staff.update action to read platform_user_roles,
-- required for listing platform staff with operational roles and validating warehouse assignees.
CREATE POLICY platform_user_role_admin_read ON platform_user_roles
  FOR SELECT USING (
    current_setting('app.actor_scope', true) = 'PLATFORM'
    AND current_setting('app.orca_action', true) IN ('staff.read', 'staff.update')
    AND public.orca_has_platform_role(ARRAY['ORCA_ADMIN'])
  );

COMMIT;

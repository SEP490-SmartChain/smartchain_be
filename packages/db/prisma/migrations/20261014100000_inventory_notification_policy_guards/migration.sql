BEGIN;
SET LOCAL lock_timeout='3s';

-- Bootstrap may run after migrations and must not add its legacy tenant-only
-- policy to these resource-managed tables. Preserve each existing command's
-- allowlist as a restrictive guard, including deny for unsupported commands.
DO $$
DECLARE
  target text;
  operation record;
  relation regclass;
  using_expression text;
  check_expression text;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'inventory_alerts',
    'inventory_notification_settings',
    'inventory_notification_digests'
  ] LOOP
    relation := format('public.%I', target)::regclass;
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %s', relation);
    FOR operation IN
      SELECT * FROM (VALUES
        ('r', 'SELECT', 'orca_read_guard'),
        ('a', 'INSERT', 'orca_insert_guard'),
        ('w', 'UPDATE', 'orca_update_guard'),
        ('d', 'DELETE', 'orca_delete_guard')
      ) AS commands(command, sql_command, policy_name)
    LOOP
      SELECT
        COALESCE(string_agg(format('(%s)', COALESCE(pg_get_expr(p.polqual, p.polrelid), 'true')), ' OR '), 'false'),
        COALESCE(string_agg(format('(%s)', COALESCE(pg_get_expr(p.polwithcheck, p.polrelid), pg_get_expr(p.polqual, p.polrelid), 'true')), ' OR '), 'false')
      INTO using_expression, check_expression
      FROM pg_policy p
      WHERE p.polrelid=relation AND p.polpermissive
        AND p.polcmd::text=operation.command;

      IF operation.command='a' THEN
        EXECUTE format('CREATE POLICY %I ON %s AS RESTRICTIVE FOR INSERT WITH CHECK (%s)',
          operation.policy_name, relation, check_expression);
      ELSIF operation.command='w' THEN
        EXECUTE format('CREATE POLICY %I ON %s AS RESTRICTIVE FOR UPDATE USING (%s) WITH CHECK (%s)',
          operation.policy_name, relation, using_expression, check_expression);
      ELSE
        EXECUTE format('CREATE POLICY %I ON %s AS RESTRICTIVE FOR %s USING (%s)',
          operation.policy_name, relation, operation.sql_command, using_expression);
      END IF;
    END LOOP;
  END LOOP;
END $$;

COMMIT;

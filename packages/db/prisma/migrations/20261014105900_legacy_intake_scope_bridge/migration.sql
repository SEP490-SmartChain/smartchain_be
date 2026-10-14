-- Compatibility only for the unmerged October 8 prototype, archived under prisma/retired.
-- Shared develop migrations remain byte-for-byte unchanged. The October 14 migration
-- restores these exact scopes after this bridge, while preserving SS-990's wrapper.
BEGIN;
SET LOCAL lock_timeout='3s';
DO $$
DECLARE
  definition text;
  legacy_scopes text := $legacy$
  IF actor_scope='CHANNEL' THEN
    RETURN current_user='app_user'
      AND warehouse IS NULL AND seller IS NOT NULL
      AND seller=nullif(current_setting('app.current_tenant',true),'')::uuid
      AND action='orders.create'
      AND nullif(current_setting('app.seller_user',true),'') IS NULL
      AND nullif(current_setting('app.platform_user',true),'') IS NULL
      AND public.orca_order_channel_active()
      AND ((resource='orders' AND operation IN ('read','create')) OR (resource='outbox' AND operation='create'));
  END IF;
  IF actor_scope='SYSTEM' AND current_setting('app.system_job',true)='order_normalize' THEN
    RETURN current_user='orca_worker_app'
      AND nullif(current_setting('app.seller_user',true),'') IS NULL
      AND nullif(current_setting('app.platform_user',true),'') IS NULL
      AND warehouse IS NULL
      AND (
        (resource='outbox' AND operation IN ('read','update') AND action IN ('outbox.read','outbox.update'))
        OR (seller IS NOT NULL AND seller=nullif(current_setting('app.current_tenant',true),'')::uuid
          AND action='orders.update'
          AND ((resource='orders' AND operation IN ('read','update','create')) OR (resource='outbox' AND operation='create')))
      );
  END IF;
$legacy$;
BEGIN
  IF to_regclass('public._prisma_migrations') IS NULL THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM public._prisma_migrations
    WHERE migration_name='20261008010000_restore_order_intake_scopes'
      AND finished_at IS NOT NULL AND rolled_back_at IS NULL)
    OR EXISTS (SELECT 1 FROM public._prisma_migrations
      WHERE migration_name='20261014110000_restore_order_intake_resource_scopes'
        AND finished_at IS NOT NULL AND rolled_back_at IS NULL)
  THEN RETURN; END IF;
  -- Windows prototype files may have CRLF bodies; normalize only this legacy definition.
  definition := replace(pg_get_functiondef('public.orca_resource_allowed_before_ss990(text,uuid,uuid,text)'::regprocedure), E'\r\n', E'\n');
  -- The dollar literal starts with a newline; match only the exact archived block.
  legacy_scopes := ltrim(replace(legacy_scopes, E'\r\n', E'\n'), E'\n');
  IF strpos(definition, legacy_scopes)=0 THEN
    RAISE EXCEPTION 'Unexpected legacy intake policy; review prototype history before upgrade';
  END IF;
  EXECUTE replace(definition, legacy_scopes, '');
END $$;
COMMIT;

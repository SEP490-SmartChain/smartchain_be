BEGIN;
SET LOCAL lock_timeout='3s';

-- The SKU/warehouse migrations replaced this function after SS-1159 and
-- accidentally dropped its CHANNEL and order_normalize branches. SS-990 later
-- wrapped the policy and delegates to orca_resource_allowed_before_ss990, so
-- restore the branches in that preserved base function while retaining its
-- OID and all warehouse/action rules.
DO $$
DECLARE
  definition text;
  anchor text := 'actor_scope=current_setting(''app.actor_scope'',true);';
  scopes text := $scopes$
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
  $scopes$;
BEGIN
  definition := pg_get_functiondef('public.orca_resource_allowed_before_ss990(text,uuid,uuid,text)'::regprocedure);
  IF strpos(definition, anchor)=0 OR strpos(definition, 'actor_scope=''CHANNEL''')<>0 THEN
    RAISE EXCEPTION 'Unexpected resource policy definition; review before restoring intake scopes';
  END IF;
  EXECUTE replace(definition, anchor, anchor || scopes);
END $$;

COMMIT;

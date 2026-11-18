-- Disposable database only. Reuse the sellers and users from orca-invariants.sql.
BEGIN;

INSERT INTO public.tenant_api_keys (id, tenant_id, name, key_prefix, key_hash, scopes, updated_at)
VALUES
  ('00001900-0000-0000-0000-000000000001', '00000100-0000-0000-0000-000000000001',
   'Order RLS writer fixture', 'rls-order-writer', 'synthetic-fixture-hash', ARRAY['orders:write'], now()),
  ('00001900-0000-0000-0000-000000000002', '00000100-0000-0000-0000-000000000001',
   'Order RLS reader fixture', 'rls-order-reader', 'synthetic-fixture-hash', ARRAY['orders:read'], now());

INSERT INTO public.idempotency_keys (id, tenant_id, scope, key, response_status, response_body, expires_at, updated_at)
VALUES (gen_random_uuid(), '00000100-0000-0000-0000-000000000002',
  'orders:ingest:v1', 'rls-foreign', 202, '{}', now() + interval '1 day', now());

SET LOCAL ROLE app_user;
SELECT orca_test_assert((
  SELECT relrowsecurity AND relforcerowsecurity AND relowner <> (
    SELECT oid FROM pg_roles WHERE rolname = current_user
  )
  FROM pg_class WHERE oid = 'public.idempotency_keys'::regclass
), 'Order idempotency forces RLS for a non-owner API role');

DO $$
DECLARE
  seller uuid := '00000100-0000-0000-0000-000000000001';
  saved_id uuid;
BEGIN
  PERFORM set_config('app.actor_scope', 'TENANT', true),
    set_config('app.current_tenant', seller::text, true),
    set_config('app.seller_user', '00000200-0000-0000-0000-000000000001', true),
    set_config('app.platform_user', '', true),
    set_config('app.api_key_id', '', true),
    set_config('app.orca_action', 'orders.create', true);
  INSERT INTO public.idempotency_keys (id, tenant_id, scope, key, response_status, response_body, expires_at, updated_at)
  VALUES (gen_random_uuid(), seller, 'orders:ingest:v1', 'rls-bootstrapped',
    202, '{}', now() + interval '1 day', now())
  RETURNING id INTO saved_id;
  PERFORM orca_test_assert(saved_id IS NOT NULL, 'Seller Owner can write with the legacy policy present');
END $$;

RESET ROLE;
-- ROLLBACK restores the original policies after this regression check.
DROP POLICY tenant_isolation ON public.idempotency_keys;
SET LOCAL ROLE app_user;

DO $$
DECLARE
  seller uuid := '00000100-0000-0000-0000-000000000001';
  foreign_seller uuid := '00000100-0000-0000-0000-000000000002';
  seller_owner text := '00000200-0000-0000-0000-000000000001';
  seller_staff text := '00000200-0000-0000-0000-000000000002';
  writer_key text := '00001900-0000-0000-0000-000000000001';
  reader_key text := '00001900-0000-0000-0000-000000000002';
  intake_scope text := 'orders:ingest:v1';
  withdrawal_scope text := 'orders:withdrawal:v1';
  scenario record;
  saved_id uuid;
  replay_id uuid;
BEGIN
  FOR scenario IN SELECT * FROM (VALUES
    ('manual', 'TENANT', seller_owner, '', 'orders.create', intake_scope),
    ('channel', 'CHANNEL', '', writer_key, 'orders.create', intake_scope),
    ('withdrawal', 'TENANT', seller_owner, '', 'withdrawal.create', withdrawal_scope)
  ) AS cases(key, actor_scope, seller_user, api_key, action, row_scope)
  LOOP
    PERFORM set_config('app.current_tenant', seller::text, true),
      set_config('app.actor_scope', scenario.actor_scope, true),
      set_config('app.seller_user', scenario.seller_user, true),
      set_config('app.api_key_id', scenario.api_key, true),
      set_config('app.orca_action', scenario.action, true);
    INSERT INTO public.idempotency_keys (id, tenant_id, scope, key, response_status, response_body, expires_at, updated_at)
    VALUES (gen_random_uuid(), seller, scenario.row_scope, scenario.key,
      202, '{}', now() + interval '1 day', now())
    RETURNING id INTO saved_id;
    SELECT id INTO replay_id FROM public.idempotency_keys
      WHERE tenant_id = seller AND scope = scenario.row_scope AND key = scenario.key;
    PERFORM orca_test_assert(saved_id IS NOT NULL AND replay_id IS NOT DISTINCT FROM saved_id,
      'Order idempotency INSERT RETURNING and replay without bootstrap policy: ' || scenario.key);
  END LOOP;

  FOR scenario IN SELECT * FROM (VALUES
    ('foreign row', 'TENANT', seller_owner, '', 'orders.create', seller::text, foreign_seller, intake_scope, 'rls-foreign'),
    ('foreign tenant context', 'TENANT', seller_owner, '', 'orders.create', foreign_seller::text, foreign_seller, intake_scope, 'rls-foreign'),
    ('missing tenant context', 'TENANT', seller_owner, '', 'orders.create', '', seller, intake_scope, 'manual'),
    ('wrong action', 'TENANT', seller_owner, '', 'orders.read', seller::text, seller, intake_scope, 'manual'),
    ('wrong row scope', 'TENANT', seller_owner, '', 'orders.create', seller::text, seller, withdrawal_scope, 'withdrawal'),
    ('Seller Staff', 'TENANT', seller_staff, '', 'orders.create', seller::text, seller, intake_scope, 'manual'),
    ('channel lacks orders:write', 'CHANNEL', '', reader_key, 'orders.create', seller::text, seller, intake_scope, 'channel'),
    ('channel accesses withdrawal scope', 'CHANNEL', '', writer_key, 'orders.create', seller::text, seller, withdrawal_scope, 'withdrawal')
  ) AS cases(label, actor_scope, seller_user, api_key, action, current_tenant, row_tenant, row_scope, key)
  LOOP
    PERFORM set_config('app.current_tenant', scenario.current_tenant, true),
      set_config('app.actor_scope', scenario.actor_scope, true),
      set_config('app.seller_user', scenario.seller_user, true),
      set_config('app.api_key_id', scenario.api_key, true),
      set_config('app.orca_action', scenario.action, true);
    PERFORM orca_test_assert(NOT EXISTS (
      SELECT 1 FROM public.idempotency_keys
      WHERE tenant_id = scenario.row_tenant AND scope = scenario.row_scope AND key = scenario.key
    ), 'Order idempotency SELECT denied: ' || scenario.label);
    BEGIN
      INSERT INTO public.idempotency_keys (id, tenant_id, scope, key, response_status, response_body, expires_at, updated_at)
      VALUES (gen_random_uuid(), scenario.row_tenant, scenario.row_scope, 'rls-denied',
        202, '{}', now() + interval '1 day', now());
      RAISE EXCEPTION 'Order idempotency unexpectedly writable: %', scenario.label;
    EXCEPTION WHEN insufficient_privilege THEN
      IF position('row-level security' IN SQLERRM) = 0 THEN
        RAISE;
      END IF;
      RAISE NOTICE 'PASS: Order idempotency INSERT denied: %', scenario.label;
    END;
  END LOOP;
END $$;

ROLLBACK;

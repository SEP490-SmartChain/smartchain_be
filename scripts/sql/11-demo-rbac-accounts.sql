-- SmartChain RBAC demo accounts (development/test only).
-- Password for every account: Demo@123456
--
-- Workspace accounts in smartchain-demo:
--   demo@smartchain.test       TENANT_ADMIN (created by 10-demo-account.sql)
--   dispatcher@smartchain.test DISPATCHER
--   accountant@smartchain.test ACCOUNTANT
-- Platform account:
--   superadmin@smartchain.test SUPER_ADMIN
--
-- Run after Prisma migrations and 10-demo-account.sql using the database owner:
--   psql "$DIRECT_DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/11-demo-rbac-accounts.sql
--
-- This script is idempotent. It creates missing demo records and never resets an
-- existing user's password, status, tenant, or role assignments.

BEGIN;

DO $seed$
DECLARE
  demo_tenant_id uuid;
  dispatcher_user_id uuid;
  accountant_user_id uuid;
  dispatcher_role_id uuid;
  accountant_role_id uuid;
  demo_password_hash text := '$argon2id$v=19$m=65536,p=4,t=3$tbxUp3fct6znYwqbZ4+4Yw$WsflekkVKKAuZgt3pzWy77ZQqOsVoC3gwE3YNSnh/9Q';
BEGIN
  SELECT id INTO demo_tenant_id
  FROM public.tenants
  WHERE slug = 'smartchain-demo' AND deleted_at IS NULL;

  IF demo_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Workspace smartchain-demo does not exist; run 10-demo-account.sql first.';
  END IF;

  -- Required for users/user_roles writes when FORCE ROW LEVEL SECURITY is enabled.
  PERFORM set_config('app.current_tenant', demo_tenant_id::text, true);

  INSERT INTO public.roles (id, code, name, description, created_at, updated_at)
  VALUES
    (
      gen_random_uuid(),
      'DISPATCHER',
      'Logistics Dispatcher',
      'Operates order routing, dispatch, tracking, and integration exception workflows',
      now(),
      now()
    ),
    (
      gen_random_uuid(),
      'ACCOUNTANT',
      'Finance Accountant',
      'Operates reconciliation, dispute, and financial reporting workflows',
      now(),
      now()
    )
  ON CONFLICT (code) DO NOTHING;

  SELECT id INTO dispatcher_role_id
  FROM public.roles
  WHERE code = 'DISPATCHER' AND deleted_at IS NULL;

  SELECT id INTO accountant_role_id
  FROM public.roles
  WHERE code = 'ACCOUNTANT' AND deleted_at IS NULL;

  IF dispatcher_role_id IS NULL OR accountant_role_id IS NULL THEN
    RAISE EXCEPTION 'A required demo role is soft-deleted; restore it before seeding.';
  END IF;

  INSERT INTO public.users (
    id, tenant_id, email, password_hash, full_name, status,
    email_verified_at, created_at, updated_at
  )
  VALUES
    (
      gen_random_uuid(), demo_tenant_id, 'dispatcher@smartchain.test',
      demo_password_hash, 'SmartChain Demo Dispatcher', 'ACTIVE', now(), now(), now()
    ),
    (
      gen_random_uuid(), demo_tenant_id, 'accountant@smartchain.test',
      demo_password_hash, 'SmartChain Demo Accountant', 'ACTIVE', now(), now(), now()
    )
  ON CONFLICT (tenant_id, email) DO NOTHING;

  SELECT id INTO dispatcher_user_id
  FROM public.users
  WHERE tenant_id = demo_tenant_id
    AND email = 'dispatcher@smartchain.test'
    AND deleted_at IS NULL;

  SELECT id INTO accountant_user_id
  FROM public.users
  WHERE tenant_id = demo_tenant_id
    AND email = 'accountant@smartchain.test'
    AND deleted_at IS NULL;

  IF dispatcher_user_id IS NULL OR accountant_user_id IS NULL THEN
    RAISE EXCEPTION 'A required demo user is soft-deleted; restore it before seeding.';
  END IF;

  INSERT INTO public.user_roles (user_id, role_id, tenant_id, created_at, updated_at)
  VALUES
    (dispatcher_user_id, dispatcher_role_id, demo_tenant_id, now(), now()),
    (accountant_user_id, accountant_role_id, demo_tenant_id, now(), now())
  ON CONFLICT (user_id, role_id) DO NOTHING;

  INSERT INTO public.platform_users (
    id, email, password_hash, full_name, status, created_at, updated_at
  )
  VALUES (
    gen_random_uuid(), 'superadmin@smartchain.test', demo_password_hash,
    'SmartChain Demo Super Admin', 'ACTIVE', now(), now()
  )
  ON CONFLICT (email) DO NOTHING;
END
$seed$;

-- The result deliberately excludes password hashes.
SELECT t.slug AS workspace_slug, u.email, u.full_name, r.code AS role
FROM public.users u
JOIN public.tenants t ON t.id = u.tenant_id
JOIN public.user_roles ur ON ur.user_id = u.id AND ur.tenant_id = t.id
JOIN public.roles r ON r.id = ur.role_id
WHERE t.slug = 'smartchain-demo'
  AND u.email IN (
    'demo@smartchain.test',
    'dispatcher@smartchain.test',
    'accountant@smartchain.test'
  )
UNION ALL
SELECT NULL, email, full_name, 'SUPER_ADMIN'
FROM public.platform_users
WHERE email = 'superadmin@smartchain.test'
ORDER BY role;

COMMIT;

-- SmartChain demo login account (development/test only).
-- Email: demo@smartchain.test
-- Password: Demo@123456
-- Workspace: smartchain-demo
-- Role: TENANT_ADMIN (uses the existing role permission configuration).
--
-- Run the entire file after Prisma migrations using the database owner:
--   psql "$DIRECT_DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/10-demo-account.sql
-- Or execute the entire script in your SQL client.
-- Creates one new workspace/account atomically. If smartchain-demo already exists,
-- the transaction fails without replacing its users or resetting any passwords.

BEGIN;

DO $seed$
DECLARE
  demo_tenant_id uuid := gen_random_uuid();
  demo_user_id uuid := gen_random_uuid();
  admin_role_id uuid;
BEGIN
  INSERT INTO public.tenants (id, name, slug, status, created_at, updated_at)
  VALUES (
    demo_tenant_id, 'SmartChain Demo', 'smartchain-demo', 'ACTIVE', now(), now()
  );

  -- Required for users/user_roles writes when FORCE ROW LEVEL SECURITY is enabled.
  PERFORM set_config('app.current_tenant', demo_tenant_id::text, true);

  INSERT INTO public.roles (id, code, name, description, created_at, updated_at)
  VALUES (
    gen_random_uuid(), 'TENANT_ADMIN', 'Tenant Admin',
    'The business owner or operations manager of a specific tenant', now(), now()
  )
  ON CONFLICT (code) DO NOTHING;

  SELECT id INTO admin_role_id
  FROM public.roles
  WHERE code = 'TENANT_ADMIN' AND deleted_at IS NULL;

  IF admin_role_id IS NULL THEN
    RAISE EXCEPTION 'TENANT_ADMIN is soft-deleted; restore the role before seeding.';
  END IF;

  INSERT INTO public.users (
    id, tenant_id, email, password_hash, full_name, status,
    email_verified_at, created_at, updated_at
  )
  VALUES (
    demo_user_id, demo_tenant_id, 'demo@smartchain.test',
    '$argon2id$v=19$m=65536,p=4,t=3$tbxUp3fct6znYwqbZ4+4Yw$WsflekkVKKAuZgt3pzWy77ZQqOsVoC3gwE3YNSnh/9Q',
    'SmartChain Demo Admin', 'ACTIVE', now(), now(), now()
  );

  INSERT INTO public.user_roles (user_id, role_id, tenant_id, created_at, updated_at)
  VALUES (demo_user_id, admin_role_id, demo_tenant_id, now(), now());
END
$seed$;

-- The result deliberately excludes the password hash.
SELECT u.id AS user_id, u.email, u.full_name, t.slug AS workspace_slug, r.code AS role
FROM public.users u
JOIN public.tenants t ON t.id = u.tenant_id
JOIN public.user_roles ur ON ur.user_id = u.id AND ur.tenant_id = t.id
JOIN public.roles r ON r.id = ur.role_id
WHERE t.slug = 'smartchain-demo' AND u.email = 'demo@smartchain.test';

COMMIT;

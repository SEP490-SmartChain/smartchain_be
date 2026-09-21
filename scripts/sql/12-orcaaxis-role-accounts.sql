-- OrcaAxis tenant role accounts (development/test only).
-- Password for every account: Demo@123456
--
--   admin@orcaaxis.tech      TENANT_ADMIN
--   dispatcher@orcaaxis.tech DISPATCHER
--   accountant@orcaaxis.tech ACCOUNTANT
--   superadmin@orcaaxis.tech SUPER_ADMIN (platform account)
--
-- Run the entire file after Prisma migrations using the database owner:
--   psql "$DIRECT_DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/12-orcaaxis-role-accounts.sql
--
-- This script is idempotent. It creates missing records without resetting an
-- existing user's password, status, tenant, or role assignments.

BEGIN;

INSERT INTO public.tenants (id, name, slug, status, created_at, updated_at)
VALUES (gen_random_uuid(), 'OrcaAxis', 'orcaaxis', 'ACTIVE', now(), now())
ON CONFLICT DO NOTHING;

INSERT INTO public.roles (id, code, name, description, created_at, updated_at)
VALUES
  (
    gen_random_uuid(),
    'TENANT_ADMIN',
    'Tenant Admin',
    'The business owner or operations manager of a specific tenant',
    now(),
    now()
  ),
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
ON CONFLICT DO NOTHING;

-- Required for users/user_roles writes when FORCE ROW LEVEL SECURITY is enabled.
SELECT set_config('app.current_tenant', id::text, true)
FROM public.tenants
WHERE slug = 'orcaaxis' AND deleted_at IS NULL;

INSERT INTO public.users (
  id, tenant_id, email, password_hash, full_name, status,
  email_verified_at, created_at, updated_at
)
SELECT
  gen_random_uuid(),
  tenant.id,
  seed.email,
  '$argon2id$v=19$m=65536,p=4,t=3$tbxUp3fct6znYwqbZ4+4Yw$WsflekkVKKAuZgt3pzWy77ZQqOsVoC3gwE3YNSnh/9Q',
  seed.full_name,
  'ACTIVE',
  now(),
  now(),
  now()
FROM public.tenants AS tenant
CROSS JOIN (
  VALUES
    ('admin@orcaaxis.tech', 'OrcaAxis Admin'),
    ('dispatcher@orcaaxis.tech', 'OrcaAxis Dispatcher'),
    ('accountant@orcaaxis.tech', 'OrcaAxis Accountant')
) AS seed(email, full_name)
WHERE tenant.slug = 'orcaaxis' AND tenant.deleted_at IS NULL
ON CONFLICT DO NOTHING;

INSERT INTO public.platform_users (
  id, email, password_hash, full_name, status, created_at, updated_at
)
VALUES (
  gen_random_uuid(),
  'superadmin@orcaaxis.tech',
  '$argon2id$v=19$m=65536,p=4,t=3$tbxUp3fct6znYwqbZ4+4Yw$WsflekkVKKAuZgt3pzWy77ZQqOsVoC3gwE3YNSnh/9Q',
  'OrcaAxis System Admin',
  'ACTIVE',
  now(),
  now()
)
ON CONFLICT DO NOTHING;

INSERT INTO public.user_roles (user_id, role_id, tenant_id, created_at, updated_at)
SELECT app_user.id, role.id, tenant.id, now(), now()
FROM public.tenants AS tenant
CROSS JOIN (
  VALUES
    ('admin@orcaaxis.tech', 'TENANT_ADMIN'),
    ('dispatcher@orcaaxis.tech', 'DISPATCHER'),
    ('accountant@orcaaxis.tech', 'ACCOUNTANT')
) AS seed(email, role_code)
JOIN public.users AS app_user
  ON app_user.tenant_id = tenant.id
  AND app_user.email = seed.email
  AND app_user.deleted_at IS NULL
JOIN public.roles AS role
  ON role.code = seed.role_code
  AND role.deleted_at IS NULL
WHERE tenant.slug = 'orcaaxis' AND tenant.deleted_at IS NULL
ON CONFLICT DO NOTHING;

-- The result deliberately excludes password hashes.
SELECT t.slug AS workspace_slug, u.email, u.full_name, r.code AS role
FROM public.users u
JOIN public.tenants t ON t.id = u.tenant_id
JOIN public.user_roles ur ON ur.user_id = u.id AND ur.tenant_id = t.id
JOIN public.roles r ON r.id = ur.role_id
WHERE t.slug = 'orcaaxis'
  AND u.email IN (
    'admin@orcaaxis.tech',
    'dispatcher@orcaaxis.tech',
    'accountant@orcaaxis.tech'
  )
UNION ALL
SELECT NULL, email, full_name, 'SUPER_ADMIN'
FROM public.platform_users
WHERE email = 'superadmin@orcaaxis.tech' AND deleted_at IS NULL
ORDER BY role;

COMMIT;

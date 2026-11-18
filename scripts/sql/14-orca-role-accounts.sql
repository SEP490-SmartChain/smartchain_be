-- ORCA role accounts for local development and integration tests.
-- Password for every account: Demo@123456
--
-- TENANT scope (workspace: orca-demo):
--   owner@orca.test       SELLER_OWNER
--   staff@orca.test       SELLER_STAFF
--
-- PLATFORM scope (workspace: NULL):
--   admin@orca.test       ORCA_ADMIN
--   ops@orca.test         OPS_DISPATCHER      (warehouse DEMO-RSV-HN assigned)
--   manager@orca.test     WAREHOUSE_MANAGER   (warehouse DEMO-RSV-HN assigned)
--   whstaff@orca.test     WAREHOUSE_STAFF     (warehouse DEMO-RSV-HN assigned)
--   kho@orca.test         WAREHOUSE_MANAGER + WAREHOUSE_STAFF (DEMO-RSV-HN; one operator runs the whole outbound flow)
--   accountant@orca.test  ORCA_ACCOUNTANT
--
-- Run with:
--   psql "$DIRECT_DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/14-orca-role-accounts.sql
--
-- This script is strictly IDEMPOTENT. It will not reset passwords of existing
-- accounts (e.g. existing admin@orca.test or demo@orca.test) nor duplicate roles.

BEGIN;

-- 1. Ensure orca-demo workspace exists
INSERT INTO public.tenants (id, name, slug, status, created_at, updated_at)
VALUES (gen_random_uuid(), 'orca Demo', 'orca-demo', 'ACTIVE', now(), now())
ON CONFLICT (slug) DO NOTHING;

DO $seed$
DECLARE
  demo_tenant_id uuid;
  demo_warehouse_id uuid;
BEGIN
  SELECT id INTO demo_tenant_id
  FROM public.tenants
  WHERE slug = 'orca-demo' AND deleted_at IS NULL;

  IF demo_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Workspace orca-demo not found.';
  END IF;

  -- 2. Required RLS session variable for inserting tenant-isolated records
  PERFORM set_config('app.current_tenant', demo_tenant_id::text, true);

  -- 3. Seed TENANT users (password: Demo@123456)
  INSERT INTO public.users (
    id, tenant_id, email, password_hash, full_name, status,
    email_verified_at, created_at, updated_at
  )
  SELECT
    gen_random_uuid(),
    demo_tenant_id,
    seed.email,
    '$argon2id$v=19$m=65536,p=4,t=3$tbxUp3fct6znYwqbZ4+4Yw$WsflekkVKKAuZgt3pzWy77ZQqOsVoC3gwE3YNSnh/9Q',
    seed.full_name,
    'ACTIVE',
    now(),
    now(),
    now()
  FROM (
    VALUES
      ('owner@orca.test', 'ORCA Seller Owner'),
      ('staff@orca.test', 'ORCA Seller Staff')
  ) AS seed(email, full_name)
  WHERE NOT EXISTS (
    SELECT 1 FROM public.users u
    WHERE u.tenant_id = demo_tenant_id AND u.email = seed.email AND u.deleted_at IS NULL
  );

  -- 4. Assign TENANT roles (user_roles)
  INSERT INTO public.user_roles (user_id, role_id, tenant_id, created_at, updated_at)
  SELECT u.id, r.id, demo_tenant_id, now(), now()
  FROM (
    VALUES
      ('owner@orca.test', 'SELLER_OWNER'),
      ('staff@orca.test', 'SELLER_STAFF')
  ) AS seed(email, role_code)
  JOIN public.users u
    ON u.tenant_id = demo_tenant_id AND u.email = seed.email AND u.deleted_at IS NULL
  JOIN public.roles r
    ON r.code = seed.role_code AND r.deleted_at IS NULL
  ON CONFLICT (user_id, role_id) DO NOTHING;

  -- 5. Seed PLATFORM users (password: Demo@123456)
  INSERT INTO public.platform_users (
    id, email, password_hash, full_name, status, created_at, updated_at
  )
  SELECT
    gen_random_uuid(),
    seed.email,
    '$argon2id$v=19$m=65536,p=4,t=3$tbxUp3fct6znYwqbZ4+4Yw$WsflekkVKKAuZgt3pzWy77ZQqOsVoC3gwE3YNSnh/9Q',
    seed.full_name,
    'ACTIVE',
    now(),
    now()
  FROM (
    VALUES
      ('admin@orca.test', 'ORCA Platform Admin'),
      ('ops@orca.test', 'ORCA Operations Dispatcher'),
      ('manager@orca.test', 'ORCA Warehouse Manager'),
      ('whstaff@orca.test', 'ORCA Warehouse Staff'),
      ('kho@orca.test', 'ORCA Warehouse Operator'),
      ('accountant@orca.test', 'ORCA Platform Accountant')
  ) AS seed(email, full_name)
  WHERE NOT EXISTS (
    SELECT 1 FROM public.platform_users pu
    WHERE pu.email = seed.email AND pu.deleted_at IS NULL
  );

  -- 6. Assign PLATFORM roles (platform_user_roles)
  INSERT INTO public.platform_user_roles (id, platform_user_id, role_id, assigned_at, created_at, updated_at)
  SELECT gen_random_uuid(), pu.id, r.id, now(), now(), now()
  FROM (
    VALUES
      ('admin@orca.test', 'ORCA_ADMIN'),
      ('ops@orca.test', 'OPS_DISPATCHER'),
      ('manager@orca.test', 'WAREHOUSE_MANAGER'),
      ('whstaff@orca.test', 'WAREHOUSE_STAFF'),
      ('kho@orca.test', 'WAREHOUSE_MANAGER'),
      ('kho@orca.test', 'WAREHOUSE_STAFF'),
      ('accountant@orca.test', 'ORCA_ACCOUNTANT')
  ) AS seed(email, role_code)
  JOIN public.platform_users pu
    ON pu.email = seed.email AND pu.deleted_at IS NULL
  JOIN public.roles r
    ON r.code = seed.role_code AND r.deleted_at IS NULL
  WHERE NOT EXISTS (
    SELECT 1 FROM public.platform_user_roles pur
    WHERE pur.platform_user_id = pu.id AND pur.role_id = r.id AND pur.revoked_at IS NULL
  );

  -- 7. Ensure warehouse DEMO-RSV-HN exists (seed 13) and assign to Manager, Ops, WhStaff
  SELECT id INTO demo_warehouse_id
  FROM public.warehouses
  WHERE code = 'DEMO-RSV-HN' AND deleted_at IS NULL
  LIMIT 1;

  IF demo_warehouse_id IS NULL THEN
    demo_warehouse_id := gen_random_uuid();
    INSERT INTO public.warehouses (
      id, tenant_id, code, name, address, province_code, district_code, ward_code,
      latitude, longitude, daily_capacity, status, ownership_scope, created_at, updated_at
    )
    VALUES (
      demo_warehouse_id, NULL, 'DEMO-RSV-HN', 'Demo Reservation Hub',
      '1 Demo Street, Ha Noi', '01', NULL, '00004', 21.0285, 105.8542, 500, 'ACTIVE', 'PLATFORM', now(), now()
    )
    ON CONFLICT DO NOTHING;

    SELECT id INTO demo_warehouse_id
    FROM public.warehouses
    WHERE code = 'DEMO-RSV-HN' AND deleted_at IS NULL
    LIMIT 1;
  END IF;

  IF demo_warehouse_id IS NOT NULL THEN
    INSERT INTO public.platform_user_warehouses (
      id, platform_user_id, warehouse_id, assigned_at, created_at, updated_at
    )
    SELECT gen_random_uuid(), pu.id, demo_warehouse_id, now(), now(), now()
    FROM public.platform_users pu
    WHERE pu.email IN ('ops@orca.test', 'manager@orca.test', 'whstaff@orca.test', 'kho@orca.test')
      AND pu.deleted_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM public.platform_user_warehouses puw
        WHERE puw.platform_user_id = pu.id
          AND puw.warehouse_id = demo_warehouse_id
          AND puw.revoked_at IS NULL
      );
  END IF;
END
$seed$;

-- Output report of active ORCA role accounts
SELECT
  'TENANT' AS scope,
  t.slug AS workspace,
  u.email,
  u.full_name,
  r.code AS role
FROM public.users u
JOIN public.tenants t ON t.id = u.tenant_id
JOIN public.user_roles ur ON ur.user_id = u.id AND ur.tenant_id = t.id
JOIN public.roles r ON r.id = ur.role_id
WHERE u.email IN ('owner@orca.test', 'staff@orca.test')
UNION ALL
SELECT
  'PLATFORM' AS scope,
  NULL AS workspace,
  pu.email,
  pu.full_name,
  r.code AS role
FROM public.platform_users pu
JOIN public.platform_user_roles pur ON pur.platform_user_id = pu.id AND pur.revoked_at IS NULL
JOIN public.roles r ON r.id = pur.role_id
WHERE pu.email IN (
  'admin@orca.test',
  'ops@orca.test',
  'manager@orca.test',
  'whstaff@orca.test',
  'kho@orca.test',
  'accountant@orca.test'
)
ORDER BY scope, role;

COMMIT;

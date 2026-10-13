-- SS-985 / BR-01, BR-41 / NFR-12. Synthetic orca-invariants fixtures only.
-- Owner is used for fixtures; every resource assertion runs as non-owner app_user.
BEGIN;
UPDATE platform_user_warehouses SET revoked_at=NULL
WHERE platform_user_id='00000300-0000-0000-0000-000000000003';
SELECT orca_test_assert(NOT EXISTS (
  SELECT 1 FROM pg_policy legacy JOIN pg_policy guard ON guard.polrelid=legacy.polrelid
  WHERE guard.polname='orca_read_guard' AND NOT guard.polpermissive
    AND legacy.polname IN ('tenant_isolation','tenant_or_global_read',
      'tenant_owned_insert','tenant_owned_update','tenant_owned_delete',
      'outbox_worker_access','platform_admin_credential_read')
), 'SS-985 bootstrap preserves ORCA policies without legacy permissive policies');
SELECT orca_test_assert(NOT EXISTS (
  SELECT 1 FROM pg_policy p JOIN pg_class t ON t.oid=p.polrelid
  WHERE p.polname='orca_read_guard' AND (NOT t.relrowsecurity OR NOT t.relforcerowsecurity)
), 'SS-985 ORCA resource tables retain ENABLE and FORCE RLS');
SET LOCAL ROLE app_user;
SELECT orca_test_assert(NOT EXISTS (
  SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
), 'SS-985 assertions use a restricted application role');
SELECT orca_test_assert((SELECT relowner<>(SELECT oid FROM pg_roles WHERE rolname=current_user)
  FROM pg_class WHERE oid='inventory_stocks'::regclass), 'SS-985 application is not table owner');
SELECT orca_test_assert((SELECT count(*)=0 FROM inventory_stocks), 'SS-985 absent context denies rows');

DO $$ DECLARE scenario record; BEGIN
  FOR scenario IN SELECT * FROM (VALUES
    ('TENANT','00000200-0000-0000-0000-000000000001','00000100-0000-0000-0000-000000000001',2,'SELLER_OWNER'),
    ('TENANT','00000200-0000-0000-0000-000000000002','00000100-0000-0000-0000-000000000001',2,'SELLER_STAFF'),
    ('PLATFORM','00000300-0000-0000-0000-000000000001','',3,'ORCA_ADMIN'),
    ('PLATFORM','00000300-0000-0000-0000-000000000002','',2,'OPS_DISPATCHER'),
    ('PLATFORM','00000300-0000-0000-0000-000000000003','',2,'WAREHOUSE_MANAGER'),
    ('PLATFORM','00000300-0000-0000-0000-000000000004','',2,'WAREHOUSE_STAFF'),
    ('PLATFORM','00000300-0000-0000-0000-000000000005','',3,'ORCA_ACCOUNTANT')
  ) AS cases(scope, actor, seller, expected, role_name) LOOP
    PERFORM set_config('app.actor_scope',scenario.scope,true),
      set_config('app.seller_user',CASE WHEN scenario.scope='TENANT' THEN scenario.actor ELSE '' END,true),
      set_config('app.platform_user',CASE WHEN scenario.scope='PLATFORM' THEN scenario.actor ELSE '' END,true),
      set_config('app.current_tenant',scenario.seller,true),
      set_config('app.warehouse','',true),set_config('app.orca_action','inventory.read',true);
    PERFORM orca_test_assert((SELECT count(*)=scenario.expected FROM inventory_stocks),
      'SS-985 stock row matrix '||scenario.role_name);
  END LOOP;
END $$;

SELECT set_config('app.actor_scope','TENANT',true),
  set_config('app.seller_user','00000200-0000-0000-0000-000000000001',true),
  set_config('app.platform_user','',true),
  set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM inventory_stocks
  WHERE id='00000700-0000-0000-0000-000000000002'), 'SS-985 foreign seller direct ID denies');
SELECT set_config('app.current_tenant','00000100-0000-0000-0000-000000000002',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM inventory_stocks), 'SS-985 forged seller does not change identity');
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.seller_user','',true),
  set_config('app.platform_user','00000300-0000-0000-0000-000000000003',true),
  set_config('app.current_tenant','',true),
  set_config('app.warehouse','00000400-0000-0000-0000-000000000002',true),
  set_config('app.warehouse_ids','["00000400-0000-0000-0000-000000000002"]',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM inventory_stocks
  WHERE warehouse_id='00000400-0000-0000-0000-000000000002'), 'SS-985 forged warehouse filters do not grant access');
SELECT set_config('app.orca_action','inventory.update',true);
WITH changed AS (UPDATE inventory_stocks SET reserved_qty=reserved_qty
  WHERE id='00000700-0000-0000-0000-000000000003' RETURNING id)
SELECT orca_test_assert((SELECT count(*)=0 FROM changed), 'SS-985 unassigned warehouse write denies');
SELECT set_config('app.warehouse','00000400-0000-0000-0000-000000000001',true);
WITH changed AS (UPDATE inventory_stocks SET reserved_qty=reserved_qty
  WHERE id='00000700-0000-0000-0000-000000000001' RETURNING id)
SELECT orca_test_assert((SELECT count(*)=1 FROM changed), 'SS-985 assigned warehouse write succeeds');

RESET ROLE;
UPDATE platform_user_warehouses SET revoked_at=now()
WHERE platform_user_id='00000300-0000-0000-0000-000000000003';
SET LOCAL ROLE app_user;
SELECT set_config('app.orca_action','inventory.read',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM inventory_stocks), 'SS-985 assignment revoke applies without new token');
RESET ROLE;
UPDATE platform_user_warehouses SET revoked_at=NULL
WHERE platform_user_id='00000300-0000-0000-0000-000000000003';
UPDATE platform_user_roles SET revoked_at=now()
WHERE platform_user_id='00000300-0000-0000-0000-000000000003';
SET LOCAL ROLE app_user;
SELECT orca_test_assert((SELECT count(*)=0 FROM inventory_stocks), 'SS-985 role revoke applies without new token');
SELECT set_config('app.actor_scope','PLATFORM_ALL',true),set_config('app.is_platform_admin','true',true),
  set_config('app.is_worker','true',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM inventory_stocks), 'SS-985 unknown scope and legacy flags cannot bypass RLS');
SELECT set_config('app.actor_scope','PLATFORM',true),
  set_config('app.platform_user','00000300-0000-0000-0000-000000000001',true),
  set_config('app.seller_user','00000200-0000-0000-0000-000000000001',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM inventory_stocks), 'SS-985 mixed actor identities deny');
ROLLBACK;

-- Same backend connection, next request: transaction-local scope must be empty.
BEGIN;
SET LOCAL ROLE app_user;
SELECT orca_test_assert((SELECT count(*)=0 FROM inventory_stocks), 'SS-985 rollback does not leak pool context');
SELECT set_config('app.actor_scope','TENANT',true),
  set_config('app.seller_user','00000200-0000-0000-0000-000000000003',true),
  set_config('app.platform_user','',true),
  set_config('app.current_tenant','00000100-0000-0000-0000-000000000002',true),
  set_config('app.orca_action','inventory.read',true);
SELECT orca_test_assert((SELECT count(*)=1 FROM inventory_stocks), 'SS-985 reused connection sees only second seller');
COMMIT;
BEGIN;
SET LOCAL ROLE app_user;
SELECT orca_test_assert((SELECT count(*)=0 FROM inventory_stocks), 'SS-985 commit does not leak pool context');
ROLLBACK;

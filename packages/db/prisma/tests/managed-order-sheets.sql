-- Synthetic fixtures from orca-invariants.sql; never run against a project database.
BEGIN;
INSERT INTO integration_connections(id,tenant_id,provider,name,environment,auth_type,encrypted_credentials,updated_at)
VALUES ('00000990-0000-0000-0000-000000000001','00000100-0000-0000-0000-000000000001','ORCA_MANAGED_ORDER_SHEETS','Private A','SANDBOX','API_KEY','{}',now()),
('00000990-0000-0000-0000-000000000002','00000100-0000-0000-0000-000000000002','ORCA_MANAGED_ORDER_SHEETS','Private B','SANDBOX','API_KEY','{}',now());
SET LOCAL ROLE app_user;
SELECT orca_test_assert((SELECT count(*)=0 FROM integration_connections WHERE provider='ORCA_MANAGED_ORDER_SHEETS'),'managed sheets absent context denies');
SELECT set_config('app.actor_scope','TENANT',true),set_config('app.seller_user','00000200-0000-0000-0000-000000000001',true),
set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),set_config('app.orca_action','orders.read',true);
SELECT orca_test_assert((SELECT count(*)=1 FROM integration_connections WHERE provider='ORCA_MANAGED_ORDER_SHEETS'),'managed sheets owner reads only own connection');
WITH changed AS (UPDATE integration_connections SET name='Invalid' WHERE provider='ORCA_MANAGED_ORDER_SHEETS' RETURNING id)
SELECT orca_test_assert((SELECT count(*)=0 FROM changed),'managed sheets read action cannot write');
SELECT set_config('app.orca_action','orders.create',true);
WITH changed AS (UPDATE integration_connections SET name='Owner updated' WHERE provider='ORCA_MANAGED_ORDER_SHEETS' RETURNING id)
SELECT orca_test_assert((SELECT count(*)=1 FROM changed),'managed sheets owner can update own connection');
WITH removed AS (DELETE FROM integration_connections WHERE provider='ORCA_MANAGED_ORDER_SHEETS' RETURNING id)
SELECT orca_test_assert((SELECT count(*)=0 FROM removed),'managed sheets cannot be deleted by request');
SELECT set_config('app.current_tenant','00000100-0000-0000-0000-000000000002',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM integration_connections WHERE provider='ORCA_MANAGED_ORDER_SHEETS'),'managed sheets forged seller denies');
SELECT set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),set_config('app.seller_user','00000200-0000-0000-0000-000000000002',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM integration_connections WHERE provider='ORCA_MANAGED_ORDER_SHEETS'),'managed sheets staff cannot read credentials');
RESET ROLE;
DELETE FROM user_roles WHERE user_id='00000200-0000-0000-0000-000000000001';
SET LOCAL ROLE app_user;
SELECT set_config('app.seller_user','00000200-0000-0000-0000-000000000001',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM integration_connections WHERE provider='ORCA_MANAGED_ORDER_SHEETS'),'managed sheets revoked owner denies immediately');
RESET ROLE;
DO $$ BEGIN
  BEGIN
    INSERT INTO integration_connections(id,tenant_id,provider,name,environment,auth_type,encrypted_credentials,updated_at)
    VALUES (gen_random_uuid(),'00000100-0000-0000-0000-000000000001','ORCA_MANAGED_ORDER_SHEETS','Duplicate','SANDBOX','API_KEY','{}',now());
    RAISE EXCEPTION 'FAIL: duplicate sheet connection accepted';
  EXCEPTION WHEN unique_violation THEN RAISE NOTICE 'PASS: managed sheets unique per seller'; END;
END $$;
ROLLBACK;

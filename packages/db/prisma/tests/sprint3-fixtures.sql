-- Synthetic principal dedicated to Sprint 3 contract tests. Original revoked
-- Manager and warehouse-assignment revocation assertions remain untouched.
BEGIN;
INSERT INTO platform_users (id,email,password_hash,full_name,updated_at)
VALUES ('00000300-0000-4000-8000-000000000099','receipt-manager@example.test','synthetic-fixture-hash','Receipt test Manager',now());
INSERT INTO platform_user_roles (id,platform_user_id,role_id,updated_at)
SELECT gen_random_uuid(),'00000300-0000-4000-8000-000000000099',id,now() FROM roles WHERE code='WAREHOUSE_MANAGER' AND deleted_at IS NULL;
INSERT INTO platform_user_warehouses (id,platform_user_id,warehouse_id,updated_at)
VALUES (gen_random_uuid(),'00000300-0000-4000-8000-000000000099','00000400-0000-0000-0000-000000000001',now());
-- Three regional demonstration warehouses, synthetic and created only in the disposable runner.
INSERT INTO warehouses(id,code,name,address,province_code,ward_code,latitude,longitude,daily_capacity,region,updated_at) VALUES
 ('00000400-0000-4000-8000-000000000091','DEMO-HN','North demo warehouse','Synthetic North address','01','TEST',21.0285,105.8542,100,'NORTH',now()),
 ('00000400-0000-4000-8000-000000000092','DEMO-DN','Central demo warehouse','Synthetic Central address','48','TEST',16.0544,108.2022,100,'CENTRAL',now()),
 ('00000400-0000-4000-8000-000000000093','DEMO-HCM','South demo warehouse','Synthetic South address','79','TEST',10.7626,106.6602,100,'SOUTH',now());
COMMIT;

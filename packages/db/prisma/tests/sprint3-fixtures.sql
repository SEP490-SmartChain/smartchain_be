-- Synthetic principal dedicated to Sprint 3 contract tests. Original revoked
-- Manager and warehouse-assignment revocation assertions remain untouched.
BEGIN;
INSERT INTO platform_users (id,email,password_hash,full_name,updated_at)
VALUES ('00000300-0000-4000-8000-000000000099','receipt-manager@example.test','synthetic-fixture-hash','Receipt test Manager',now());
INSERT INTO platform_user_roles (id,platform_user_id,role_id,updated_at)
SELECT gen_random_uuid(),'00000300-0000-4000-8000-000000000099',id,now() FROM roles WHERE code='WAREHOUSE_MANAGER' AND deleted_at IS NULL;
INSERT INTO platform_user_warehouses (id,platform_user_id,warehouse_id,updated_at)
VALUES (gen_random_uuid(),'00000300-0000-4000-8000-000000000099','00000400-0000-0000-0000-000000000001',now());
COMMIT;

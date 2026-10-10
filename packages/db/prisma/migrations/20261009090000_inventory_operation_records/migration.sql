-- SS-1117: append-only durable idempotency, under the same inventory action and RLS.
BEGIN;
SET LOCAL lock_timeout = '3s';
CREATE TABLE inventory_operation_records (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id),
 warehouse_id uuid NOT NULL REFERENCES warehouses(id), operation_key text NOT NULL,
 request_hash text NOT NULL CHECK (length(request_hash)=64), result jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(tenant_id, operation_key)
);
CREATE INDEX inventory_operation_records_warehouse_id_created_at_idx ON inventory_operation_records(warehouse_id,created_at);
ALTER TABLE inventory_operation_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_operation_records FORCE ROW LEVEL SECURITY;
CREATE POLICY orca_select ON inventory_operation_records FOR SELECT USING (orca_resource_allowed('inventory',tenant_id,warehouse_id,'read'));
CREATE POLICY orca_select_guard ON inventory_operation_records AS RESTRICTIVE FOR SELECT USING (orca_resource_allowed('inventory',tenant_id,warehouse_id,'read'));
CREATE POLICY orca_insert ON inventory_operation_records FOR INSERT WITH CHECK (orca_resource_allowed('inventory',tenant_id,warehouse_id,'update'));
CREATE POLICY orca_insert_guard ON inventory_operation_records AS RESTRICTIVE FOR INSERT WITH CHECK (orca_resource_allowed('inventory',tenant_id,warehouse_id,'update'));
CREATE TRIGGER orca_append_only BEFORE UPDATE OR DELETE ON inventory_operation_records FOR EACH ROW EXECUTE FUNCTION orca_append_only();
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN
 GRANT SELECT, INSERT ON inventory_operation_records TO app_user;
END IF; END $$;
COMMIT;

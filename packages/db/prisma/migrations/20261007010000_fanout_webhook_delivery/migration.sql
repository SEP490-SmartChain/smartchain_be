BEGIN;
SET LOCAL lock_timeout = '5s';

-- FORCE RLS below must not lock the tenant API out when this migration runs before
-- scripts/sql/00-rls-bootstrap.sql. Same definition as the bootstrap, which later
-- drops and recreates it, so either order ends in the same state.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['webhook_endpoints', 'webhook_deliveries'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_policies p
      WHERE p.schemaname = 'public' AND p.tablename = t AND p.policyname = 'tenant_isolation') THEN
      EXECUTE format($f$
        CREATE POLICY tenant_isolation ON public.%I
          USING (tenant_id = nullif(current_setting('app.current_tenant', true), '')::uuid)
          WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant', true), '')::uuid)
      $f$, t);
    END IF;
  END LOOP;
END $$;

-- Fail preflight rather than discard historical evidence.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM webhook_deliveries GROUP BY tenant_id, endpoint_id, event_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Duplicate webhook deliveries require reviewed cleanup before this migration';
  END IF;
END $$;
CREATE UNIQUE INDEX webhook_deliveries_tenant_endpoint_event_key
  ON webhook_deliveries(tenant_id, endpoint_id, event_id);

CREATE OR REPLACE FUNCTION orca_system_job_allowed(job text, resource text, operation text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT CASE job
    WHEN 'iam_outbox_audit' THEN resource = 'outbox' AND operation IN ('read', 'update')
    WHEN 'fanout_webhook' THEN
      (resource = 'outbox' AND operation IN ('read', 'update')) OR
      (resource = 'webhook' AND operation IN ('read', 'update')) OR
      (resource = 'webhook_delivery' AND operation IN ('read', 'create', 'update'))
    ELSE false
  END;
$$;

-- Outbox has ORCA policies already. Restrict the fanout job to its own topics.
CREATE POLICY fanout_outbox_topic_guard ON outbox_events AS RESTRICTIVE TO orca_worker_app
USING (current_setting('app.system_job', true) IS DISTINCT FROM 'fanout_webhook' OR
  (type IN ('shipment.status_changed', 'shipment.returned') AND owner_scope='TENANT'
   AND tenant_id IS NOT NULL AND
   (nullif(current_setting('app.current_tenant',true),'') IS NULL OR
    tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid)))
WITH CHECK (current_setting('app.system_job', true) IS DISTINCT FROM 'fanout_webhook' OR
  (type IN ('shipment.status_changed', 'shipment.returned') AND owner_scope='TENANT'
   AND tenant_id IS NOT NULL AND
   (nullif(current_setting('app.current_tenant',true),'') IS NULL OR
    tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid)));

-- Preserve the tenant API policies; the new worker policies require a scoped job.
CREATE FUNCTION orca_fanout_allowed(resource text, tenant uuid, operation text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT current_user='orca_worker_app'
    AND current_setting('app.actor_scope',true)='SYSTEM'
    AND current_setting('app.system_job',true)='fanout_webhook'
    AND nullif(current_setting('app.seller_user',true),'') IS NULL
    AND nullif(current_setting('app.platform_user',true),'') IS NULL
    AND tenant=nullif(current_setting('app.current_tenant',true),'')::uuid
    AND (current_setting('app.orca_action',true)=resource||'.'||operation OR
         (operation='read' AND current_setting('app.orca_action',true)=resource||'.update'))
    AND public.orca_system_job_allowed('fanout_webhook',resource,operation);
$$;
ALTER TABLE webhook_endpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_endpoints FORCE ROW LEVEL SECURITY;
ALTER TABLE webhook_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_deliveries FORCE ROW LEVEL SECURITY;
CREATE POLICY fanout_endpoint_access ON webhook_endpoints TO orca_worker_app
USING (orca_fanout_allowed('webhook',tenant_id,'read'))
WITH CHECK (orca_fanout_allowed('webhook',tenant_id,'update'));
CREATE POLICY fanout_endpoint_guard ON webhook_endpoints AS RESTRICTIVE TO orca_worker_app
USING (orca_fanout_allowed('webhook',tenant_id,'read'))
WITH CHECK (orca_fanout_allowed('webhook',tenant_id,'update'));
CREATE POLICY fanout_delivery_access ON webhook_deliveries TO orca_worker_app
USING (orca_fanout_allowed('webhook_delivery',tenant_id,'read'))
WITH CHECK (orca_fanout_allowed('webhook_delivery',tenant_id,
  CASE WHEN current_setting('app.orca_action',true)='webhook_delivery.create' THEN 'create' ELSE 'update' END));
CREATE POLICY fanout_delivery_guard ON webhook_deliveries AS RESTRICTIVE TO orca_worker_app
USING (orca_fanout_allowed('webhook_delivery',tenant_id,'read'))
WITH CHECK (orca_fanout_allowed('webhook_delivery',tenant_id,
  CASE WHEN current_setting('app.orca_action',true)='webhook_delivery.create' THEN 'create' ELSE 'update' END));

GRANT SELECT ON webhook_endpoints, webhook_deliveries TO orca_worker_app;
GRANT SELECT ON standard_shipment_statuses TO orca_worker_app;
GRANT UPDATE (status) ON webhook_endpoints TO orca_worker_app;
GRANT INSERT ON webhook_deliveries TO orca_worker_app;
GRANT UPDATE (status, attempts, response_code, last_error, next_attempt_at, updated_at)
  ON webhook_deliveries TO orca_worker_app;
COMMIT;

-- Mobile inbound Standard V2: quantity discrepancy notification to the seller.
-- The existing review event is `asn.received`; the mobile flow additionally
-- emits `inbound.discrepancy.seller_notified` after an open discrepancy report.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION public.orca_mobile_inbound_discrepancy_outbox_allowed(
  event_type text,
  aggregate_type text,
  aggregate uuid,
  seller uuid,
  warehouse uuid,
  owner_scope text
) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
  SELECT current_setting('app.actor_scope',true)='PLATFORM'
    AND nullif(current_setting('app.seller_user',true),'') IS NULL
    AND current_setting('app.orca_action',true)='asn_discrepancy.create'
    AND event_type='inbound.discrepancy.seller_notified'
    AND aggregate_type='inbound_discrepancy'
    AND owner_scope='TENANT'
    AND warehouse=nullif(current_setting('app.warehouse',true),'')::uuid
    AND public.orca_warehouse_allowed(warehouse)
    AND EXISTS(
      SELECT 1 FROM public.inbound_discrepancies d
      WHERE d.id=aggregate
        AND d.tenant_id=seller
        AND d.warehouse_id=warehouse
        AND d.status='OPEN'
        AND d.seller_acknowledged_at IS NULL
        AND d.reported_by_platform_user_id=nullif(current_setting('app.platform_user',true),'')::uuid
    )
$$;

REVOKE ALL ON FUNCTION public.orca_mobile_inbound_discrepancy_outbox_allowed(text,text,uuid,uuid,uuid,text) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN
    GRANT EXECUTE ON FUNCTION public.orca_mobile_inbound_discrepancy_outbox_allowed(text,text,uuid,uuid,uuid,text) TO app_user;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='orca_app') THEN
    GRANT EXECUTE ON FUNCTION public.orca_mobile_inbound_discrepancy_outbox_allowed(text,text,uuid,uuid,uuid,text) TO orca_app;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='orca_worker_app') THEN
    GRANT EXECUTE ON FUNCTION public.orca_mobile_inbound_discrepancy_outbox_allowed(text,text,uuid,uuid,uuid,text) TO orca_worker_app;
  END IF;
END $$;

-- Every restrictive INSERT policy keeps its original predicate and gains this
-- narrow discrepancy-notification branch.
DO $$ DECLARE p record; BEGIN
  FOR p IN
    SELECT polname, pg_get_expr(polwithcheck, polrelid) AS checked
    FROM pg_policy
    WHERE polrelid='public.outbox_events'::regclass AND polcmd='a'
  LOOP
    EXECUTE format(
      'ALTER POLICY %I ON public.outbox_events WITH CHECK ((%s) OR public.orca_mobile_inbound_discrepancy_outbox_allowed(type,aggregate_type,aggregate_id,tenant_id,warehouse_id,owner_scope::text))',
      p.polname,
      p.checked
    );
  END LOOP;
END $$;

COMMIT;

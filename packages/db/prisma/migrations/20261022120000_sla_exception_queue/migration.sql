-- SS-1319 / UC-104: the Ops exception queue for SLA breaches. Platform operators read breaches of the
-- warehouses they may access (Admin: all; Ops/Manager: active assignment) and an Ops Dispatcher or
-- Admin takes ownership. Resolution stays automatic in orca_sla_scan once handover/progress happens,
-- so an acknowledged breach is never reopened as a duplicate while it is still true.
-- The projection carries operational facts only: no seller money, recipient PII or carrier payloads.
BEGIN;

CREATE FUNCTION orca_sla_exceptions(p_open_only boolean, p_limit integer, p_before timestamptz)
RETURNS TABLE(id uuid, reason_code text, status text, aggregate_type text, aggregate_id uuid, warehouse_id uuid,
 warehouse_code text, tracking_number text, ready_at text, deadline text, last_progress_at text, stall_hours integer,
 assigned_to_me boolean, is_assigned boolean, resolution_ref text, created_at timestamptz, updated_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid:=nullif(current_setting('app.platform_user',true),'')::uuid;
BEGIN
 IF current_setting('app.actor_scope',true) IS DISTINCT FROM 'PLATFORM' OR actor IS NULL
  OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
  OR current_setting('app.orca_action',true) IS DISTINCT FROM 'shipment.read'
  OR NOT public.orca_has_platform_role(ARRAY['ORCA_ADMIN','OPS_DISPATCHER','WAREHOUSE_MANAGER'])
  OR p_limit NOT BETWEEN 1 AND 101 THEN
  RAISE EXCEPTION 'Invalid SLA queue context' USING ERRCODE='42501';
 END IF;
 RETURN QUERY
  SELECT e.id,e.reason_code,e.status::text,e.aggregate_type,e.aggregate_id,e.warehouse_id,w.code,
   (SELECT s.tracking_number FROM public.shipments s WHERE e.aggregate_type='shipment' AND s.id=e.aggregate_id),
   e.evidence_refs->>'readyAt',e.evidence_refs->>'deadline',e.evidence_refs->>'lastProgressAt',
   (e.evidence_refs->>'stallHours')::integer,
   e.assigned_to_platform_user_id IS NOT DISTINCT FROM actor,e.assigned_to_platform_user_id IS NOT NULL,
   e.resolution_ref,e.created_at,e.updated_at
  FROM public.operational_exceptions e JOIN public.warehouses w ON w.id=e.warehouse_id
  WHERE e.reason_code IN ('SLA.HANDOVER_OVERDUE','SLA.TRACKING_STALLED')
   AND public.orca_warehouse_allowed(e.warehouse_id)
   AND (NOT p_open_only OR e.status IN ('OPEN','ASSIGNED'))
   AND (p_before IS NULL OR e.created_at<p_before)
  ORDER BY e.created_at DESC,e.id DESC LIMIT p_limit;
END $$;

-- Ownership is idempotent for the same operator; another operator's claim is a conflict.
CREATE FUNCTION orca_sla_assign_exception(p_exception_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE e public.operational_exceptions%ROWTYPE; actor uuid:=nullif(current_setting('app.platform_user',true),'')::uuid;
BEGIN
 IF current_setting('app.actor_scope',true) IS DISTINCT FROM 'PLATFORM' OR actor IS NULL
  OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
  OR current_setting('app.orca_action',true) IS DISTINCT FROM 'shipment.update'
  OR NOT public.orca_has_platform_role(ARRAY['ORCA_ADMIN','OPS_DISPATCHER']) THEN
  RAISE EXCEPTION 'Invalid SLA queue context' USING ERRCODE='42501';
 END IF;
 SELECT * INTO e FROM public.operational_exceptions x
  WHERE x.id=p_exception_id AND x.reason_code IN ('SLA.HANDOVER_OVERDUE','SLA.TRACKING_STALLED') FOR UPDATE;
 IF NOT FOUND OR NOT public.orca_warehouse_allowed(e.warehouse_id) THEN
  RAISE EXCEPTION 'SLA_EXCEPTION_NOT_FOUND' USING ERRCODE='P0002';
 END IF;
 IF e.status='RESOLVED' THEN RAISE EXCEPTION 'SLA_EXCEPTION_RESOLVED' USING ERRCODE='23514'; END IF;
 IF e.assigned_to_platform_user_id IS NOT NULL AND e.assigned_to_platform_user_id<>actor THEN
  RAISE EXCEPTION 'SLA_EXCEPTION_ASSIGNED' USING ERRCODE='23505';
 END IF;
 IF e.assigned_to_platform_user_id IS NULL THEN
  UPDATE public.operational_exceptions SET status='ASSIGNED',assigned_to_platform_user_id=actor,updated_at=now(),
    evidence_refs=evidence_refs||jsonb_build_object('assignedAt',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
   WHERE id=e.id;
 END IF;
 RETURN jsonb_build_object('id',e.id,'status','ASSIGNED');
END $$;

DO $$ DECLARE f text; r text; BEGIN
 FOREACH f IN ARRAY ARRAY['orca_sla_exceptions(boolean,integer,timestamptz)','orca_sla_assign_exception(uuid)'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
  FOREACH r IN ARRAY ARRAY['app_user','orca_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I',f,r); END IF;
  END LOOP;
 END LOOP;
END $$;

COMMIT;

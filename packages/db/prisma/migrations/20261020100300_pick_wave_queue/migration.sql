BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE pick_wave_requests(id uuid PRIMARY KEY,warehouse_id uuid NOT NULL REFERENCES warehouses(id),actor_id uuid NOT NULL REFERENCES platform_users(id),assignee_id uuid NOT NULL REFERENCES platform_users(id),cutoff_at timestamptz NOT NULL,request_hash text NOT NULL CHECK(request_hash~'^[a-f0-9]{64}$'),status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','COMPLETED','FAILED')),wave_id uuid REFERENCES pick_waves(id),error_code text,created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE pick_wave_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE pick_wave_requests FORCE ROW LEVEL SECURITY;
CREATE FUNCTION orca_pick_wave_request_create(request_id uuid,warehouse uuid,actor uuid,assignee uuid,cutoff timestamptz,hash text)
RETURNS TABLE("requestId" uuid,status text,"waveId" uuid,"errorCode" text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE previous public.pick_wave_requests;
BEGIN
 IF NOT public.orca_pick_actor(warehouse) OR current_setting('app.orca_action',true)<>'execution.create'
 OR NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) OR actor::text<>current_setting('app.platform_user',true)
 OR NOT public.orca_putaway_staff(assignee,warehouse) THEN RAISE EXCEPTION 'Live Manager and Staff assignment required' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('pick-wave-request:'||request_id::text,0));
 SELECT * INTO previous FROM public.pick_wave_requests r WHERE r.id=request_id;
 IF previous.id IS NOT NULL AND (previous.warehouse_id,previous.actor_id,previous.request_hash) IS DISTINCT FROM (warehouse,actor,hash)
 THEN RAISE EXCEPTION 'Wave request content conflict' USING ERRCODE='23505'; END IF;
 IF previous.id IS NULL THEN
 IF cutoff>clock_timestamp() OR cutoff<clock_timestamp()-interval '7 days' OR hash!~'^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'Invalid wave cut-off' USING ERRCODE='22023'; END IF;
 INSERT INTO public.pick_wave_requests(id,warehouse_id,actor_id,assignee_id,cutoff_at,request_hash) VALUES(request_id,warehouse,actor,assignee,cutoff,hash); END IF;
 RETURN QUERY SELECT r.id,CASE r.status WHEN 'PENDING' THEN 'PROCESSING' ELSE r.status END,r.wave_id,r.error_code FROM public.pick_wave_requests r WHERE r.id=request_id;
END $$;
CREATE FUNCTION orca_pick_wave_request_status(request_id uuid) RETURNS TABLE("requestId" uuid,status text,"waveId" uuid,"errorCode" text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT r.id,CASE r.status WHEN 'PENDING' THEN 'PROCESSING' ELSE r.status END,r.wave_id,r.error_code FROM public.pick_wave_requests r
 WHERE r.id=request_id AND public.orca_pick_actor(r.warehouse_id) AND current_setting('app.orca_action',true)='execution.read'
 AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER'])
$$;
CREATE FUNCTION orca_pick_wave_worker_scope(warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT session_user='orca_worker_app' AND current_setting('app.actor_scope',true)='SYSTEM'
 AND current_setting('app.system_job',true)='pick_wave' AND current_setting('app.orca_action',true)='execution.create'
 AND nullif(current_setting('app.seller_user',true),'') IS NULL AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND nullif(current_setting('app.current_tenant',true),'') IS NULL
 AND EXISTS(SELECT 1 FROM public.pick_wave_requests r JOIN public.platform_users u ON u.id=r.actor_id
 JOIN public.platform_user_roles g ON g.platform_user_id=u.id JOIN public.roles role ON role.id=g.role_id
 JOIN public.platform_user_warehouses a ON a.platform_user_id=u.id AND a.warehouse_id=r.warehouse_id
 WHERE r.id::text=current_setting('app.job_id',true) AND (warehouse IS NULL OR warehouse=r.warehouse_id)
 AND r.status IN ('PENDING','COMPLETED') AND u.status='ACTIVE' AND u.deleted_at IS NULL AND g.revoked_at IS NULL AND role.deleted_at IS NULL AND role.code='WAREHOUSE_MANAGER' AND a.revoked_at IS NULL
 AND public.orca_putaway_staff(r.assignee_id,r.warehouse_id))
$$;
CREATE FUNCTION orca_pick_wave_worker_actor(actor uuid,warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT public.orca_pick_wave_worker_scope(warehouse) AND EXISTS(SELECT 1 FROM public.pick_wave_requests r WHERE r.id::text=current_setting('app.job_id',true) AND r.actor_id=actor AND r.warehouse_id=warehouse)
$$;
-- Preserve the human policy and add only a committed request-bound worker identity.
DO $$ DECLARE definition text; BEGIN
 definition=pg_get_functiondef('public.orca_pick_actor(uuid)'::regprocedure);
 EXECUTE replace(definition,'CREATE OR REPLACE FUNCTION public.orca_pick_actor(','CREATE FUNCTION public.orca_pick_actor_before_wave_queue(');
END $$;
CREATE OR REPLACE FUNCTION orca_pick_actor(warehouse uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT public.orca_pick_actor_before_wave_queue(warehouse) OR public.orca_pick_wave_worker_scope(warehouse)
$$;
ALTER POLICY orca_create_guard ON pick_operations WITH CHECK(
 (public.orca_pick_actor_before_wave_queue(warehouse_id) AND actor_id=nullif(current_setting('app.platform_user',true),'')::uuid)
 OR (kind='WAVE' AND operation_key::text=current_setting('app.job_id',true) AND public.orca_pick_wave_worker_actor(actor_id,warehouse_id)));
CREATE POLICY pick_wave_worker_operation ON pick_operations FOR INSERT WITH CHECK(kind='WAVE' AND operation_key::text=current_setting('app.job_id',true) AND public.orca_pick_wave_worker_actor(actor_id,warehouse_id));

DO $$ DECLARE definition text; BEGIN
 definition=pg_get_functiondef('public.orca_resource_allowed(text,uuid,uuid,text)'::regprocedure);
 EXECUTE replace(definition,'CREATE OR REPLACE FUNCTION public.orca_resource_allowed(','CREATE FUNCTION public.orca_resource_allowed_before_wave_queue(');
END $$;
CREATE OR REPLACE FUNCTION orca_resource_allowed(resource text,seller uuid,warehouse uuid,operation text) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
BEGIN
 IF current_setting('app.system_job',true)='pick_wave' THEN
  RETURN public.orca_pick_wave_worker_scope(warehouse) AND ((resource IN ('execution','execution_internal') AND operation IN ('read','create','update'))
  OR (resource='inventory' AND operation IN ('read','update')) OR (resource IN ('warehouse','lot') AND operation='read'));
 END IF;
 RETURN public.orca_resource_allowed_before_wave_queue(resource,seller,warehouse,operation);
END $$;
CREATE FUNCTION orca_pick_wave_pending() RETURNS TABLE(id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT r.id FROM public.pick_wave_requests r WHERE session_user='orca_worker_app'
 AND current_setting('app.actor_scope',true)='SYSTEM' AND current_setting('app.system_job',true)='pick_wave_relay'
 AND current_setting('app.orca_action',true)='outbox.read' AND r.status='PENDING' ORDER BY r.created_at,r.id LIMIT 50
$$;
CREATE FUNCTION orca_pick_wave_job(request_id uuid) RETURNS TABLE(id uuid,"warehouseId" uuid,"actorId" uuid,"assigneeId" uuid,"cutoffAt" timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r public.pick_wave_requests;
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'SYSTEM' OR current_setting('app.system_job',true) IS DISTINCT FROM 'pick_wave' OR request_id::text IS DISTINCT FROM current_setting('app.job_id',true) THEN RAISE EXCEPTION 'Invalid wave job' USING ERRCODE='42501'; END IF;
 SELECT * INTO r FROM public.pick_wave_requests x WHERE x.id=request_id FOR UPDATE;
 IF r.id IS NULL OR r.status<>'PENDING' THEN RETURN; END IF;
 IF NOT public.orca_pick_wave_worker_scope(r.warehouse_id) THEN UPDATE public.pick_wave_requests x SET status='FAILED',error_code='PICK.ASSIGNMENT_REVOKED' WHERE x.id=r.id;RETURN; END IF;
 RETURN QUERY SELECT r.id,r.warehouse_id,r.actor_id,r.assignee_id,r.cutoff_at;
END $$;
CREATE FUNCTION orca_pick_wave_finish(request_id uuid,wave uuid,error text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'SYSTEM' OR current_setting('app.system_job',true) IS DISTINCT FROM 'pick_wave' OR request_id::text IS DISTINCT FROM current_setting('app.job_id',true) THEN RAISE EXCEPTION 'Invalid wave result' USING ERRCODE='42501'; END IF;
 IF wave IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.pick_waves w JOIN public.pick_wave_requests r ON w.warehouse_id=r.warehouse_id AND w.created_by_platform_user_id=r.actor_id WHERE r.id=request_id AND w.id=wave AND w.wave_code='PICK-'||r.id::text) THEN RAISE EXCEPTION 'Unmatched wave result' USING ERRCODE='23514'; END IF;
 IF wave IS NULL AND (error IS NULL OR error!~'^[A-Z0-9_.]{1,100}$') THEN RAISE EXCEPTION 'Invalid wave error' USING ERRCODE='22023'; END IF;
 UPDATE public.pick_wave_requests SET status=CASE WHEN wave IS NULL THEN 'FAILED' ELSE 'COMPLETED' END,wave_id=wave,error_code=error WHERE id=request_id AND status='PENDING';
END $$;
GRANT SELECT,INSERT ON pick_waves TO orca_worker_app;
GRANT UPDATE(status,version,updated_at) ON pick_waves TO orca_worker_app;
REVOKE ALL ON FUNCTION orca_pick_wave_request_create(uuid,uuid,uuid,uuid,timestamptz,text),orca_pick_wave_request_status(uuid),orca_pick_wave_pending(),orca_pick_wave_job(uuid),orca_pick_wave_finish(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_pick_wave_pending(),orca_pick_wave_job(uuid),orca_pick_wave_finish(uuid,uuid,text) TO orca_worker_app;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN GRANT EXECUTE ON FUNCTION orca_pick_wave_request_create(uuid,uuid,uuid,uuid,timestamptz,text),orca_pick_wave_request_status(uuid) TO app_user; END IF; END $$;
COMMIT;

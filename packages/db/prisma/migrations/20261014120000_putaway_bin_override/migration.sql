BEGIN;
SET LOCAL lock_timeout='3s';
CREATE TABLE putaway_bin_overrides (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, warehouse_id uuid NOT NULL,
 task_id uuid NOT NULL, actor_id uuid NOT NULL REFERENCES platform_users(id),
 from_bin_id uuid NOT NULL, to_bin_id uuid NOT NULL CHECK(to_bin_id<>from_bin_id),
 from_bin_code text NOT NULL, to_bin_code text NOT NULL,
 expected_version integer NOT NULL CHECK(expected_version BETWEEN 1 AND 2147483646),
 operation_key text NOT NULL CHECK(length(operation_key)<=160),
 request_hash text NOT NULL CHECK(request_hash~'^[a-f0-9]{64}$'),
 reason text NOT NULL CHECK(reason=trim(reason) AND length(reason) BETWEEN 3 AND 500),
 created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(tenant_id,task_id,warehouse_id) REFERENCES putaway_tasks(tenant_id,id,warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 FOREIGN KEY(from_bin_id,warehouse_id) REFERENCES bin_locations(id,warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 FOREIGN KEY(to_bin_id,warehouse_id) REFERENCES bin_locations(id,warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 UNIQUE(tenant_id,operation_key), UNIQUE(task_id,expected_version)
);
CREATE INDEX putaway_bin_overrides_warehouse_id_task_id_idx ON putaway_bin_overrides(warehouse_id,task_id);
ALTER TABLE putaway_bin_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE putaway_bin_overrides FORCE ROW LEVEL SECURITY;
CREATE POLICY orca_read ON putaway_bin_overrides FOR SELECT USING(public.orca_putaway_allowed(warehouse_id) AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']));
CREATE POLICY orca_read_guard ON putaway_bin_overrides AS RESTRICTIVE FOR SELECT USING(public.orca_putaway_allowed(warehouse_id) AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']));
CREATE POLICY orca_create ON putaway_bin_overrides FOR INSERT WITH CHECK(public.orca_putaway_allowed(warehouse_id) AND current_setting('app.orca_action',true)='putaway.update' AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']));
CREATE POLICY orca_create_guard ON putaway_bin_overrides AS RESTRICTIVE FOR INSERT WITH CHECK(public.orca_putaway_allowed(warehouse_id) AND current_setting('app.orca_action',true)='putaway.update' AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']));
CREATE POLICY orca_update_guard ON putaway_bin_overrides AS RESTRICTIVE FOR UPDATE USING(false);
CREATE POLICY orca_delete_guard ON putaway_bin_overrides AS RESTRICTIVE FOR DELETE USING(false);

CREATE FUNCTION orca_putaway_override_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE t public.putaway_tasks; f public.bin_locations; b public.bin_locations;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Manager bin decision is immutable' USING ERRCODE='23514'; END IF;
 SELECT * INTO t FROM public.putaway_tasks WHERE id=NEW.task_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id FOR UPDATE;
 IF t.id IS NULL OR t.operation_key NOT LIKE 'putaway-plan:%' OR t.task_kind<>'INBOUND'
 OR t.status NOT IN ('OPEN','ASSIGNED') OR t.confirmed_qty<>0 OR t.version<>NEW.expected_version
 OR t.to_bin_id IS DISTINCT FROM NEW.from_bin_id OR NEW.to_bin_id=t.from_bin_id
 OR NOT public.orca_putaway_allowed(NEW.warehouse_id) OR current_setting('app.orca_action',true)<>'putaway.update'
 OR NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER'])
 OR NEW.actor_id IS DISTINCT FROM nullif(current_setting('app.platform_user',true),'')::uuid
 OR NOT public.orca_putaway_task_ready(t.id)
 OR NEW.operation_key NOT LIKE 'putaway-override:'||t.id::text||':'||NEW.actor_id::text||':%' THEN
  RAISE EXCEPTION 'Live Manager and current unconfirmed task are required' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public.bin_locations WHERE id IN(t.from_bin_id,NEW.from_bin_id,NEW.to_bin_id) ORDER BY id FOR UPDATE;
 SELECT * INTO f FROM public.bin_locations WHERE id=NEW.from_bin_id AND warehouse_id=NEW.warehouse_id;
 SELECT * INTO b FROM public.bin_locations WHERE id=NEW.to_bin_id AND warehouse_id=NEW.warehouse_id;
 IF f.id IS NULL OR b.id IS NULL OR NOT b.is_active OR NEW.from_bin_code IS DISTINCT FROM f.code
 OR NEW.to_bin_code IS DISTINCT FROM b.code OR NOT EXISTS(SELECT 1 FROM public.warehouse_zones WHERE id=b.zone_id AND warehouse_id=NEW.warehouse_id AND is_active AND zone_type='STORAGE') THEN
  RAISE EXCEPTION 'Override destination must be active storage in the same warehouse' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_putaway_override_guard BEFORE INSERT OR UPDATE OR DELETE ON putaway_bin_overrides FOR EACH ROW EXECUTE FUNCTION orca_putaway_override_guard();

-- Preserve all existing capacity, source and QC checks. Only the destination field can
-- additionally advance; the transition guard below requires same-transaction Manager proof.
DO $$ DECLARE definition text;BEGIN
 SELECT pg_get_functiondef('orca_putaway_planning_guard()'::regprocedure) INTO definition;
 IF strpos(definition,'''status'',''confirmed_qty'',''assigned_to_platform_user_id'',''updated_at'',''version''')=0 THEN RAISE EXCEPTION 'Expected planning revision guard'; END IF;
 EXECUTE replace(definition,'''status'',''confirmed_qty'',''assigned_to_platform_user_id'',''updated_at'',''version''',
 '''status'',''confirmed_qty'',''assigned_to_platform_user_id'',''updated_at'',''version'',''to_bin_id''');
END $$;
-- Keep the previous ASSIGN/CONFIRM guard intact as the fallback for every other update.
ALTER FUNCTION orca_putaway_transition_guard() RENAME TO orca_putaway_assignment_transition_guard;
CREATE FUNCTION orca_putaway_transition_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE proof public.putaway_bin_overrides;
BEGIN
 IF OLD.operation_key NOT LIKE 'putaway-plan:%' THEN RETURN NEW; END IF;
 IF NEW IS NOT DISTINCT FROM OLD OR NEW.to_bin_id IS NOT DISTINCT FROM OLD.to_bin_id THEN
  RETURN NEW;
 END IF;
 SELECT * INTO proof FROM public.putaway_bin_overrides WHERE task_id=OLD.id AND expected_version=OLD.version AND xmin::text=pg_current_xact_id()::text;
 IF proof.id IS NULL OR OLD.status NOT IN ('OPEN','ASSIGNED') OR OLD.confirmed_qty<>0
 OR NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) OR NOT public.orca_putaway_allowed(OLD.warehouse_id)
 OR current_setting('app.orca_action',true)<>'putaway.update' OR proof.actor_id IS DISTINCT FROM nullif(current_setting('app.platform_user',true),'')::uuid
 OR proof.from_bin_id IS DISTINCT FROM OLD.to_bin_id OR proof.to_bin_id IS DISTINCT FROM NEW.to_bin_id OR NEW.version<>OLD.version+1
 OR (to_jsonb(NEW)-ARRAY['to_bin_id','version','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['to_bin_id','version','updated_at']) THEN
  RAISE EXCEPTION 'Destination change requires immutable Manager proof and preserves source/assignment/state' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
-- A dispatcher trigger keeps the pre-existing guard for non-override transitions;
-- the original function body is unchanged apart from its new name.
DO $$ DECLARE definition text;BEGIN
 SELECT pg_get_functiondef('orca_putaway_assignment_transition_guard()'::regprocedure) INTO definition;
 IF strpos(definition,'IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;')=0 THEN RAISE EXCEPTION 'Expected assignment transition guard'; END IF;
 EXECUTE replace(definition,'IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;',
 'IF NEW IS NOT DISTINCT FROM OLD OR (OLD.operation_key LIKE ''putaway-plan:%'' AND NEW.to_bin_id IS DISTINCT FROM OLD.to_bin_id) THEN RETURN NEW; END IF;');
END $$;
CREATE TRIGGER orca_putaway_override_transition_guard BEFORE UPDATE ON putaway_tasks FOR EACH ROW EXECUTE FUNCTION orca_putaway_transition_guard();

-- A boolean-only, transaction-bound permission for claiming/releasing occupancy.
-- It never permits arbitrary bin ownership writes or exposes other seller records.
CREATE FUNCTION orca_putaway_override_occupancy(bin uuid,seller uuid,warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT current_setting('app.orca_action',true)='putaway.update' AND public.orca_putaway_allowed(warehouse)
 AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) AND EXISTS(
 SELECT 1 FROM public.putaway_bin_overrides p JOIN public.putaway_tasks t ON t.id=p.task_id AND t.tenant_id=p.tenant_id AND t.warehouse_id=p.warehouse_id
 WHERE p.xmin::text=pg_current_xact_id()::text AND p.actor_id=nullif(current_setting('app.platform_user',true),'')::uuid
 AND p.tenant_id=seller AND p.warehouse_id=warehouse AND bin IN(p.from_bin_id,p.to_bin_id)
 AND t.to_bin_id=p.to_bin_id AND t.version=p.expected_version+1)
$$;
DO $$ DECLARE p record;expr text;BEGIN
 FOR p IN SELECT polname,polcmd,pg_get_expr(polqual,polrelid) qual,pg_get_expr(polwithcheck,polrelid) checks FROM pg_policy WHERE polrelid='bin_occupancies'::regclass AND polcmd IN('a','d') LOOP
  expr=format('(%s) OR public.orca_putaway_override_occupancy(bin_id,tenant_id,warehouse_id)',coalesce(CASE WHEN p.polcmd='a' THEN p.checks ELSE p.qual END,'false'));
  IF p.polcmd='a' THEN EXECUTE format('ALTER POLICY %I ON bin_occupancies WITH CHECK(%s)',p.polname,expr);
  ELSE EXECUTE format('ALTER POLICY %I ON bin_occupancies USING(%s)',p.polname,expr); END IF;
 END LOOP;
END $$;
CREATE POLICY orca_override_claim ON bin_occupancies FOR INSERT WITH CHECK(public.orca_putaway_override_occupancy(bin_id,tenant_id,warehouse_id));
CREATE POLICY orca_override_release ON bin_occupancies FOR DELETE USING(public.orca_putaway_override_occupancy(bin_id,tenant_id,warehouse_id));

CREATE FUNCTION orca_putaway_override_commit_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.putaway_tasks WHERE id=NEW.task_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id
 AND to_bin_id=NEW.to_bin_id AND version=NEW.expected_version+1 AND status IN ('OPEN','ASSIGNED') AND confirmed_qty=0)
 OR NOT EXISTS(SELECT 1 FROM public.bin_occupancies WHERE bin_id=NEW.to_bin_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id) THEN
  RAISE EXCEPTION 'Manager proof must commit with its task destination and seller capacity claim' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER orca_putaway_override_commit_guard AFTER INSERT ON putaway_bin_overrides DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION orca_putaway_override_commit_guard();
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN
 GRANT SELECT,INSERT ON putaway_bin_overrides TO app_user;
 GRANT INSERT,DELETE ON bin_occupancies TO app_user;
END IF; END $$;
REVOKE ALL ON FUNCTION orca_putaway_override_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION orca_putaway_override_commit_guard() FROM PUBLIC;
COMMIT;

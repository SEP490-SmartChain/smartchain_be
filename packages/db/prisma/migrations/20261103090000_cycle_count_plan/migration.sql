BEGIN;
SET LOCAL lock_timeout='5s';
-- SS-1144/1145/1146/1147: periodic cycle-count plans, a platform/warehouse-owned command journal and
-- the narrow Manager authority that UC-59 requires for posting COUNT_ADJUST movements.
ALTER TABLE cycle_counts ADD COLUMN count_window_start timestamptz, ADD COLUMN count_window_end timestamptz,
 ADD COLUMN create_reason text, ADD COLUMN round integer NOT NULL DEFAULT 1 CHECK(round>0),
 ADD CONSTRAINT cycle_count_window_order CHECK(count_window_start IS NULL OR count_window_end IS NULL OR count_window_start<count_window_end);
-- Historical spot counts keep working; they carry no planned window.
COMMENT ON COLUMN cycle_counts.round IS 'Recount round of one plan; observations of earlier rounds stay immutable in cycle_count_operations.';

-- A1. Command journal owned by the warehouse, never by the tenant of the first line.
CREATE TABLE cycle_count_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  warehouse_id uuid NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  operation_id uuid NOT NULL,
  kind text NOT NULL CHECK(kind IN ('CREATE','ASSIGN','OBSERVE','REVIEW','RESNAPSHOT','POST')),
  cycle_count_id uuid,
  actor_platform_user_id uuid NOT NULL REFERENCES platform_users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  request_hash text NOT NULL CHECK(request_hash ~ '^[a-f0-9]{64}$'),
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(warehouse_id,operation_id),
  FOREIGN KEY(cycle_count_id,warehouse_id) REFERENCES cycle_counts(id,warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX cycle_count_operations_plan ON cycle_count_operations(cycle_count_id,created_at);

-- A2. One active claim per stock position; the primary key is the serialisation point.
CREATE TABLE cycle_count_stock_claims (
  stock_id uuid PRIMARY KEY REFERENCES inventory_stocks(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id uuid NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  cycle_count_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(cycle_count_id,warehouse_id) REFERENCES cycle_counts(id,warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX cycle_count_stock_claims_plan ON cycle_count_stock_claims(cycle_count_id);

-- A3. Upgrade safety (CR-05): an active count that already existed before this migration must
-- own its claim, otherwise a new plan could take the same stock position alongside it.
DO $$ DECLARE dup record; conflicts text; BEGIN
 SELECT string_agg(format('%s (%s lines)', stock_id, n), ', ') INTO conflicts FROM (
  SELECT l.stock_id, count(DISTINCT l.cycle_count_id) AS n FROM cycle_count_lines l
   JOIN cycle_counts c ON c.id=l.cycle_count_id AND c.warehouse_id=l.warehouse_id
   WHERE c.status <> 'POSTED' GROUP BY l.stock_id HAVING count(DISTINCT l.cycle_count_id) > 1
 ) dup;
 IF conflicts IS NOT NULL THEN
  RAISE EXCEPTION 'Overlapping active count lines must be resolved before upgrade: %', conflicts
   USING ERRCODE='23514',
     HINT='Close or post the duplicate cycle counts (cycle_counts) whose stock positions are listed, then re-run the migration. No count, observation or evidence is deleted automatically.';
 END IF;
 FOR dup IN SELECT l.stock_id, l.warehouse_id, l.cycle_count_id FROM cycle_count_lines l
   JOIN cycle_counts c ON c.id=l.cycle_count_id AND c.warehouse_id=l.warehouse_id
   WHERE c.status <> 'POSTED'
    AND NOT EXISTS(SELECT 1 FROM public.cycle_count_stock_claims x WHERE x.stock_id=l.stock_id) LOOP
  INSERT INTO public.cycle_count_stock_claims(stock_id,warehouse_id,cycle_count_id)
   VALUES(dup.stock_id,dup.warehouse_id,dup.cycle_count_id);
 END LOOP;
END $$;

-- A4. Claims are taken when a line enters a plan and released when that plan is posted.
CREATE FUNCTION orca_cycle_count_claim() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 INSERT INTO public.cycle_count_stock_claims(stock_id,warehouse_id,cycle_count_id)
 VALUES(NEW.stock_id,NEW.warehouse_id,NEW.cycle_count_id);
 RETURN NEW;
END $$;
CREATE TRIGGER cycle_count_line_claim BEFORE INSERT ON cycle_count_lines FOR EACH ROW EXECUTE FUNCTION orca_cycle_count_claim();
CREATE FUNCTION orca_cycle_count_release() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.status='POSTED' AND OLD.status<>'POSTED' THEN
  DELETE FROM public.cycle_count_stock_claims WHERE cycle_count_id=NEW.id;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER cycle_count_release AFTER UPDATE ON cycle_counts FOR EACH ROW EXECUTE FUNCTION orca_cycle_count_release();

-- B0. CR-03: a bounded, Manager-only Staff directory for plan assignment. Identity tables are not
-- opened to count actions; this SECURITY DEFINER projection returns id/name of ACTIVE Staff with a
-- live assignment to the counted warehouse only.
CREATE FUNCTION orca_count_warehouse_staff(wh uuid) RETURNS TABLE(id uuid, "fullName" text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT u.id, coalesce(u.full_name, u.email)
 FROM public.platform_users u
 JOIN public.platform_user_roles g ON g.platform_user_id=u.id AND g.revoked_at IS NULL
 JOIN public.roles r ON r.id=g.role_id AND r.deleted_at IS NULL AND r.code='WAREHOUSE_STAFF'
 JOIN public.platform_user_warehouses a ON a.platform_user_id=u.id AND a.warehouse_id=wh AND a.revoked_at IS NULL
 WHERE u.status='ACTIVE' AND u.deleted_at IS NULL
  AND current_setting('app.actor_scope',true)='PLATFORM'
  AND current_setting('app.orca_action',true) IN ('count_internal.create','count_internal.update')
  AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER'])
  AND wh=nullif(current_setting('app.warehouse',true),'')::uuid
  AND public.orca_warehouse_allowed(wh)
 ORDER BY 2, 1 LIMIT 100
$$;
REVOKE ALL ON FUNCTION orca_count_warehouse_staff(uuid) FROM PUBLIC;
DO $$ DECLARE principal text; BEGIN
 FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION orca_count_warehouse_staff(uuid) TO %I',principal);
  END IF;
 END LOOP;
END $$;

-- B2a. RR-01: one business effect per count line, independent of the operation key.
DO $$ DECLARE dup text; BEGIN
 SELECT string_agg(format('%s (%s movements)', ref_id, n), ', ') INTO dup FROM (
  SELECT ref_id, count(*) AS n FROM inventory_transactions
   WHERE type='COUNT_ADJUST' AND ref_type='cycle_count_line'
   GROUP BY ref_id HAVING count(*) > 1) d;
 IF dup IS NOT NULL THEN
  RAISE EXCEPTION 'Duplicate COUNT_ADJUST movements must be reconciled before upgrade: %', dup
   USING ERRCODE='23505',
     HINT='Keep exactly one COUNT_ADJUST per cycle_count_line (the one matching the approved observed delta) and move the rest to an explicit correction before re-running this migration.';
 END IF;
END $$;
CREATE UNIQUE INDEX inventory_count_adjust_single_effect ON inventory_transactions(ref_id)
 WHERE type='COUNT_ADJUST' AND ref_type='cycle_count_line';

-- B2b. RR-01: a posted movement must be accompanied by the stock effect in the *same* transaction.
CREATE FUNCTION orca_count_movement_effect() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.type='COUNT_ADJUST' AND NEW.ref_type='cycle_count_line'
  AND current_setting('app.actor_scope',true)='PLATFORM' AND current_setting('app.orca_action',true)='count_adjustment.create' THEN
  IF NOT EXISTS(SELECT 1 FROM public.inventory_stocks s
    WHERE s.id=NEW.stock_id AND s.warehouse_id=NEW.warehouse_id AND s.tenant_id=NEW.tenant_id
      AND s.xmin::text=pg_current_xact_id()::text AND s.on_hand_qty=NEW.on_hand_after
      AND s.reserved_qty=NEW.reserved_after)
  THEN RAISE EXCEPTION 'Count movement requires its own committed stock effect' USING ERRCODE='42501'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER inventory_count_movement_effect BEFORE INSERT ON inventory_transactions
 FOR EACH ROW EXECUTE FUNCTION orca_count_movement_effect();

-- B1. Count commands belong to the platform/warehouse actor, not to a seller.
CREATE OR REPLACE FUNCTION orca_workflow_actor(seller uuid,warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT CASE WHEN current_setting('app.actor_scope',true)='TENANT' THEN
  seller=nullif(current_setting('app.current_tenant',true),'')::uuid
  AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
  AND current_setting('app.orca_action',true) IN ('disposition.read','disposition.create','disposition.update')
 ELSE current_setting('app.actor_scope',true)='PLATFORM'
  AND warehouse=nullif(current_setting('app.warehouse',true),'')::uuid
  AND public.orca_warehouse_allowed(warehouse)
  AND ((current_setting('app.orca_action',true) IN ('count_internal.read','count_internal.update','disposition.read','execution.read') AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER','WAREHOUSE_STAFF']))
   OR (current_setting('app.orca_action',true)='count_internal.create' AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']))
   OR (current_setting('app.orca_action',true)='count_adjustment.create' AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']))
   OR (current_setting('app.orca_action',true) IN ('execution.read','execution.create','execution.update','disposition.update') AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']))
   OR (current_setting('app.orca_action',true)='inventory.update' AND public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF']))) END
$$;

-- B2. The new tables carry their own warehouse-scoped policy; the journal is append-only evidence.
ALTER TABLE cycle_count_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE cycle_count_operations FORCE ROW LEVEL SECURITY;
CREATE POLICY count_operation_read ON cycle_count_operations FOR SELECT
 USING (public.orca_workflow_actor(NULL,warehouse_id) AND current_setting('app.actor_scope',true)='PLATFORM'
  AND current_setting('app.orca_action',true) IN ('count_internal.read','count_internal.create','count_internal.update','count_adjustment.create')
  AND (public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER'])
   OR (public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF']) AND EXISTS(SELECT 1 FROM public.cycle_counts c WHERE c.id=cycle_count_id AND c.assigned_to_platform_user_id=nullif(current_setting('app.platform_user',true),'')::uuid))));
CREATE POLICY count_operation_append ON cycle_count_operations FOR INSERT
 WITH CHECK (public.orca_workflow_actor(NULL,warehouse_id) AND current_setting('app.actor_scope',true)='PLATFORM'
  AND current_setting('app.orca_action',true) IN ('count_internal.create','count_internal.update','count_adjustment.create')
  AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER','WAREHOUSE_STAFF'])
  AND actor_platform_user_id=nullif(current_setting('app.platform_user',true),'')::uuid);

ALTER TABLE cycle_count_stock_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE cycle_count_stock_claims FORCE ROW LEVEL SECURITY;
CREATE POLICY count_claim_read ON cycle_count_stock_claims FOR SELECT
 USING (public.orca_workflow_actor(NULL,warehouse_id) AND current_setting('app.actor_scope',true)='PLATFORM'
  AND current_setting('app.orca_action',true) IN ('count_internal.read','count_internal.create','count_internal.update','count_adjustment.create'));
CREATE POLICY count_claim_append ON cycle_count_stock_claims FOR INSERT
 WITH CHECK (public.orca_workflow_actor(NULL,warehouse_id) AND current_setting('app.actor_scope',true)='PLATFORM'
  AND current_setting('app.orca_action',true) IN ('count_internal.create','inventory.update','count_internal.update'));
CREATE POLICY count_claim_release ON cycle_count_stock_claims FOR DELETE
 USING (public.orca_workflow_actor(NULL,warehouse_id) AND current_setting('app.actor_scope',true)='PLATFORM'
  AND current_setting('app.orca_action',true) IN ('count_internal.create','count_internal.update','count_adjustment.create'));

-- B2. CR-01: a count movement is only valid when it belongs to one approved line of the counted
-- warehouse/seller, has no reservation effect and moves exactly the reviewed delta. Snapshot/review
-- authorities never append movements.
CREATE FUNCTION orca_count_movement_valid(
 stock uuid, wh uuid, seller uuid, ref uuid, kind text, refkind text, delta integer, resdelta integer
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT kind='COUNT_ADJUST' AND refkind='cycle_count_line' AND resdelta=0 AND EXISTS(
  SELECT 1 FROM public.cycle_count_lines l
   JOIN public.cycle_counts c ON c.id=l.cycle_count_id AND c.warehouse_id=l.warehouse_id
  WHERE l.id=ref AND l.stock_id=stock AND l.warehouse_id=wh AND l.tenant_id=seller
   AND l.review_status='APPROVED' AND l.observed_qty IS NOT NULL AND l.evidence_key IS NOT NULL
   AND c.status IN ('APPROVED','POSTED') AND c.approved_by_platform_user_id IS NOT NULL
   AND delta=l.observed_qty-l.expected_qty)
$$;
REVOKE ALL ON FUNCTION orca_count_movement_valid(uuid,uuid,uuid,uuid,text,text,integer,integer) FROM PUBLIC;
DO $$ DECLARE principal text; BEGIN
 FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION orca_count_movement_valid(uuid,uuid,uuid,uuid,text,text,integer,integer) TO %I',principal);
  END IF;
 END LOOP;
END $$;

DO $$ DECLARE r record;p record;expr text;cmdexpr text;q text;c text; BEGIN
 FOR r IN SELECT * FROM (VALUES
 ('cycle_counts','NULL','warehouse_id','rwa'),('cycle_count_lines','tenant_id','warehouse_id','rw'),
 ('inventory_stocks','tenant_id','warehouse_id','rw'),('inventory_transactions','tenant_id','warehouse_id','ra'),
 ('inventory_operation_records','tenant_id','warehouse_id','ra'),
 ('outbox_events','tenant_id','warehouse_id','a'),
 ('bin_locations','NULL','warehouse_id','rw'),('warehouse_zones','NULL','warehouse_id','r'),
 ('bin_occupancies','tenant_id','warehouse_id','rwa'),
 ('warehouses','NULL','id','r')
 ) AS t(tab,seller,wh,commands) LOOP
  expr=format('public.orca_workflow_actor(%s,%s)',r.seller,r.wh);
  IF r.tab IN ('cycle_counts','cycle_count_lines') THEN
   expr=expr||' AND current_setting(''app.actor_scope'',true)=''PLATFORM'' AND current_setting(''app.orca_action'',true) IN (''count_internal.read'',''count_internal.create'',''count_internal.update'',''count_adjustment.create'')';
  ELSIF r.tab='inventory_operation_records' THEN
   -- Count-post keeps its own durable movement key in addition to the workflow namespaces.
   expr=expr||' AND (operation_key LIKE ''workflow:%'' OR (current_setting(''app.orca_action'',true)=''count_adjustment.create'' AND operation_key LIKE ''count-post:%''))';
  ELSIF r.tab='outbox_events' THEN
   expr='public.orca_workflow_actor(tenant_id,warehouse_id) AND current_setting(''app.actor_scope'',true)=''PLATFORM'' AND current_setting(''app.orca_action'',true)=''count_adjustment.create'' AND public.orca_has_platform_role(ARRAY[''WAREHOUSE_MANAGER''])';
  ELSIF r.tab IN ('bin_locations','warehouse_zones') THEN
   -- Layout reads (and bin locks) for counting never mutate the warehouse layout itself.
   expr=format('(current_setting(''app.actor_scope'',true)=''PLATFORM'' AND current_setting(''app.orca_action'',true) IN (''count_internal.read'',''count_internal.create'',''count_internal.update'',''count_adjustment.create'') AND public.orca_warehouse_allowed(%s) AND public.orca_has_platform_role(ARRAY[''WAREHOUSE_MANAGER'',''WAREHOUSE_STAFF'']))',r.wh);
  ELSIF r.tab='bin_occupancies' THEN
   -- The bin guard re-asserts its existing occupancy row; it can never release or reassign it.
   expr='public.orca_workflow_actor(tenant_id,warehouse_id) AND current_setting(''app.orca_action'',true)=''count_adjustment.create'' AND public.orca_has_platform_role(ARRAY[''WAREHOUSE_MANAGER''])';
  ELSIF r.tab='warehouses' THEN
   expr=format('(current_setting(''app.actor_scope'',true)=''PLATFORM'' AND current_setting(''app.orca_action'',true) IN (''count_internal.read'',''count_internal.create'',''count_internal.update'',''count_adjustment.create'') AND public.orca_warehouse_allowed(id) AND public.orca_has_platform_role(ARRAY[''WAREHOUSE_MANAGER'',''WAREHOUSE_STAFF'']))');
  END IF;
  FOR p IN SELECT polname,polcmd,pg_get_expr(polqual,polrelid) qual,pg_get_expr(polwithcheck,polrelid) checks FROM pg_policy WHERE polrelid=r.tab::regclass LOOP
   IF strpos(r.commands,p.polcmd::text)=0 AND p.polcmd<>'*' THEN CONTINUE; END IF;
   cmdexpr=expr;
   IF r.tab IN ('cycle_counts','cycle_count_lines') AND p.polcmd IN ('w','a','*') THEN
    -- RR-07: the read authority may look, never persist. Row locks keep working through SELECT.
    expr=format('public.orca_workflow_actor(%s,%s)',r.seller,r.wh)
      ||' AND current_setting(''app.actor_scope'',true)=''PLATFORM'' AND current_setting(''app.orca_action'',true) IN (''count_internal.create'',''count_internal.update'',''count_adjustment.create'')'
      ||CASE WHEN r.tab='cycle_count_lines' THEN ' AND tenant_id IS NOT NULL' ELSE '' END;
    cmdexpr=expr;
   ELSIF r.tab='inventory_stocks' AND p.polcmd IN ('w','*') THEN
    -- Snapshot work may only lock stock; the reviewed post writes through the deferred proof below.
    cmdexpr='public.orca_workflow_actor(tenant_id,warehouse_id) AND current_setting(''app.actor_scope'',true)=''PLATFORM'' AND ((current_setting(''app.orca_action'',true) IN (''count_internal.update'',''count_internal.create'') AND public.orca_has_platform_role(ARRAY[''WAREHOUSE_MANAGER''])) OR (current_setting(''app.orca_action'',true)=''count_adjustment.create'' AND public.orca_has_platform_role(ARRAY[''WAREHOUSE_MANAGER''])))';
   ELSIF r.tab='inventory_transactions' AND p.polcmd='r' THEN
    -- Count actors may read the movement history they are allowed to see; nothing more.
    cmdexpr=expr||' AND current_setting(''app.orca_action'',true) IN (''count_internal.read'',''count_internal.create'',''count_internal.update'',''count_adjustment.create'')';
   ELSIF r.tab='inventory_transactions' THEN
    -- Only the reviewed Manager post may append, and only its own line's exact delta (CR-01).
    cmdexpr='public.orca_workflow_actor(tenant_id,warehouse_id) AND current_setting(''app.actor_scope'',true)=''PLATFORM'''
      ||' AND current_setting(''app.orca_action'',true)=''count_adjustment.create'' AND public.orca_has_platform_role(ARRAY[''WAREHOUSE_MANAGER''])'
      ||' AND actor_scope=''PLATFORM'' AND actor_user_id IS NULL AND actor_platform_user_id=nullif(current_setting(''app.platform_user'',true),'''')::uuid'
      ||' AND public.orca_count_movement_valid(stock_id,warehouse_id,tenant_id,ref_id,type::text,ref_type,on_hand_delta,reserved_delta)';
   END IF;
   q=format('(%s) OR (%s)',coalesce(p.qual,'false'),cmdexpr); c=format('(%s) OR (%s)',coalesce(p.checks,p.qual,'false'),cmdexpr);
   IF p.polcmd='r' THEN EXECUTE format('ALTER POLICY %I ON %I USING (%s)',p.polname,r.tab,q);
   ELSIF p.polcmd='a' THEN EXECUTE format('ALTER POLICY %I ON %I WITH CHECK (%s)',p.polname,r.tab,c);
   ELSE EXECUTE format('ALTER POLICY %I ON %I USING (%s) WITH CHECK (%s)',p.polname,r.tab,q,c); END IF;
  END LOOP;
 END LOOP;
END $$;

-- C1. A plan header is created once, by a Manager, inside the assigned warehouse.
CREATE OR REPLACE FUNCTION orca_workflow_count_insert_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF coalesce(current_setting('app.actor_scope',true),'')='' THEN RETURN NEW; END IF;
 IF current_setting('app.orca_action',true) NOT IN ('count_internal.create','inventory.update') OR NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER','WAREHOUSE_STAFF'])
 OR NEW.status<>'PLANNED' OR NEW.approved_by_platform_user_id IS NOT NULL OR NEW.posted_at IS NOT NULL OR NEW.round<>1
 OR (current_setting('app.orca_action',true)='inventory.update' AND NEW.movement_cutoff_ref NOT LIKE 'pick-short:%')
 OR NEW.assigned_to_platform_user_id IS NULL
 OR NOT EXISTS(SELECT 1 FROM platform_user_warehouses a WHERE a.platform_user_id=NEW.assigned_to_platform_user_id AND a.warehouse_id=NEW.warehouse_id AND a.revoked_at IS NULL)
 THEN RAISE EXCEPTION 'New count plan requires an assigned warehouse Manager' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER workflow_count_insert_guard BEFORE INSERT ON cycle_counts FOR EACH ROW EXECUTE FUNCTION orca_workflow_count_insert_guard();

-- C2. Snapshot lines derive their expected quantity from current stock, never from client input.
CREATE OR REPLACE FUNCTION orca_cycle_count_line_insert_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF coalesce(current_setting('app.actor_scope',true),'')='' THEN RETURN NEW; END IF;
 IF current_setting('app.orca_action',true) NOT IN ('count_internal.create','inventory.update') OR NEW.expected_qty<0 OR NEW.observed_qty IS NOT NULL
 OR NEW.variance_qty IS NOT NULL OR NEW.evidence_key IS NOT NULL OR NEW.evidence_metadata IS NOT NULL OR NEW.review_status<>'PENDING'
 OR NOT EXISTS(SELECT 1 FROM cycle_counts c WHERE c.id=NEW.cycle_count_id AND c.warehouse_id=NEW.warehouse_id AND c.status='PLANNED' AND c.assigned_to_platform_user_id IS NOT NULL)
 OR NOT EXISTS(SELECT 1 FROM inventory_stocks s WHERE s.id=NEW.stock_id AND s.tenant_id=NEW.tenant_id AND s.warehouse_id=NEW.warehouse_id AND s.on_hand_qty=NEW.expected_qty)
 THEN RAISE EXCEPTION 'Plan snapshot must derive expected quantity from current stock' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER workflow_cycle_count_line_insert_guard BEFORE INSERT ON cycle_count_lines FOR EACH ROW EXECUTE FUNCTION orca_cycle_count_line_insert_guard();

-- C3. Count lifecycle: Staff submit blind observations, only the Manager reviews and posts (UC-58/UC-59).
CREATE OR REPLACE FUNCTION orca_workflow_lifecycle_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE action text:=current_setting('app.orca_action',true); actor uuid:=nullif(current_setting('app.platform_user',true),'')::uuid;
BEGIN
 IF coalesce(current_setting('app.actor_scope',true),'')='' THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='inventory_stocks' AND action IN ('count_internal.update','count_internal.create') THEN RAISE EXCEPTION 'Count snapshot permits stock locks only' USING ERRCODE='42501';
 ELSIF TG_TABLE_NAME='inventory_stocks' AND action='count_adjustment.create' THEN
  -- RR-09: a counted adjustment may only change on_hand_qty (and its version bookkeeping).
  -- Reservations and every other stock field need their own business command.
  IF NEW.reserved_qty IS DISTINCT FROM OLD.reserved_qty
   OR NEW.tenant_id<>OLD.tenant_id OR NEW.warehouse_id<>OLD.warehouse_id OR NEW.product_id<>OLD.product_id
   OR NEW.lot_id IS DISTINCT FROM OLD.lot_id OR NEW.bin_id IS DISTINCT FROM OLD.bin_id
   OR NEW.stock_state<>OLD.stock_state OR NEW.position_kind<>OLD.position_kind
   OR NEW.unit_weight_g<>OLD.unit_weight_g OR NEW.unit_volume_m3<>OLD.unit_volume_m3 THEN
   RAISE EXCEPTION 'Count adjustment may only move on-hand quantity' USING ERRCODE='42501'; END IF;
 ELSIF TG_TABLE_NAME='stock_disposition_requests' THEN
  IF TG_OP='INSERT' THEN
   IF current_setting('app.actor_scope',true)<>'TENANT' OR action<>'disposition.create' OR NEW.status<>'REQUESTED' OR NEW.executed_qty<>0 OR NEW.approved_by_platform_user_id IS NOT NULL OR NEW.evidence_key IS NOT NULL OR NEW.execution_metadata IS NOT NULL
   OR NEW.consented_by_user_id IS DISTINCT FROM nullif(current_setting('app.seller_user',true),'')::uuid OR NEW.reason IS NULL OR length(trim(NEW.reason))<3 THEN
    RAISE EXCEPTION 'Explicit bounded Owner authorization required' USING ERRCODE='42501'; END IF;
  ELSE
   IF (to_jsonb(NEW)-ARRAY['status','version','review_reason','approved_by_platform_user_id','executed_qty','evidence_key','execution_metadata','updated_at']) IS DISTINCT FROM
      (to_jsonb(OLD)-ARRAY['status','version','review_reason','approved_by_platform_user_id','executed_qty','evidence_key','execution_metadata','updated_at']) OR NEW.version<>OLD.version+1 THEN
    RAISE EXCEPTION 'Disposition authorization is immutable' USING ERRCODE='23514'; END IF;
   IF current_setting('app.actor_scope',true)='TENANT' THEN
    IF OLD.status NOT IN ('REQUESTED','APPROVED') OR NEW.status<>'REVOKED' OR (to_jsonb(NEW)-ARRAY['status','version','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version','updated_at']) THEN
     RAISE EXCEPTION 'Owner may only revoke unexecuted authorization' USING ERRCODE='42501'; END IF;
   ELSIF action='disposition.update' AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) THEN
    IF OLD.status<>'REQUESTED' OR NEW.status NOT IN ('APPROVED','REJECTED') OR NEW.executed_qty<>0 OR NEW.evidence_key IS NOT NULL OR NEW.execution_metadata IS NOT NULL OR length(trim(NEW.review_reason))<3
    OR (NEW.status='APPROVED' AND NEW.approved_by_platform_user_id IS DISTINCT FROM actor) THEN RAISE EXCEPTION 'Manager review only' USING ERRCODE='42501'; END IF;
   ELSIF action='inventory.update' AND public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF']) THEN
    IF OLD.status<>'APPROVED' OR NEW.status<>'EXECUTED' OR NEW.executed_qty<>NEW.requested_qty OR NEW.evidence_key IS NULL OR NEW.execution_metadata IS NULL
    OR NEW.approved_by_platform_user_id IS DISTINCT FROM OLD.approved_by_platform_user_id OR NEW.review_reason IS DISTINCT FROM OLD.review_reason
    OR NOT EXISTS(SELECT 1 FROM inventory_transactions t WHERE t.ref_type='stock_disposition' AND t.ref_id=NEW.id AND t.type='DISPOSE' AND t.on_hand_delta=-NEW.requested_qty)
    THEN RAISE EXCEPTION 'Staff execution requires reviewed physical effect' USING ERRCODE='42501'; END IF;
   ELSE RAISE EXCEPTION 'Disposition lifecycle denied' USING ERRCODE='42501'; END IF;
  END IF;
 ELSIF TG_TABLE_NAME='cycle_count_lines' THEN
  -- RR-06: a posted count freezes its lines (source of the immutable COUNT_ADJUST).
  IF EXISTS(SELECT 1 FROM cycle_counts c WHERE c.id=OLD.cycle_count_id AND c.status='POSTED') THEN
   RAISE EXCEPTION 'Posted count lines are immutable' USING ERRCODE='23514'; END IF;
  IF NEW.cycle_count_id<>OLD.cycle_count_id OR NEW.stock_id<>OLD.stock_id OR NEW.tenant_id<>OLD.tenant_id
   OR NEW.warehouse_id<>OLD.warehouse_id THEN
   RAISE EXCEPTION 'Count line identity is immutable' USING ERRCODE='23514'; END IF;
  IF public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) THEN
   IF NEW.observed_qty IS DISTINCT FROM OLD.observed_qty AND NEW.observed_qty IS NOT NULL THEN RAISE EXCEPTION 'Manager cannot edit physical observations' USING ERRCODE='42501'; END IF;
   -- Manager may only reset a line back to an unobserved snapshot (resnapshot), never rewrite history.
   IF NEW.expected_qty<>OLD.expected_qty AND NOT (NEW.observed_qty IS NULL AND NEW.evidence_key IS NULL AND NEW.review_status='PENDING')
   THEN RAISE EXCEPTION 'Manager cannot rewrite the snapshot of a recorded observation' USING ERRCODE='42501'; END IF;
   IF NEW.evidence_key IS DISTINCT FROM OLD.evidence_key AND NEW.evidence_key IS NOT NULL THEN
    RAISE EXCEPTION 'Manager cannot sign observation evidence' USING ERRCODE='42501'; END IF;
  ELSE
   IF action<>'count_internal.update' OR OLD.observed_qty IS NOT NULL OR NEW.expected_qty<>OLD.expected_qty OR NEW.review_status<>OLD.review_status OR NEW.observed_qty IS NULL OR NEW.evidence_key IS NULL
   OR NEW.variance_qty<>NEW.observed_qty-NEW.expected_qty
   OR NEW.evidence_metadata IS NULL
   OR NOT EXISTS(SELECT 1 FROM cycle_counts c WHERE c.id=NEW.cycle_count_id AND c.assigned_to_platform_user_id=actor AND c.status IN ('PLANNED','COUNTING')) THEN
    RAISE EXCEPTION 'Assigned blind observation only' USING ERRCODE='42501'; END IF;
  END IF;
 ELSIF TG_TABLE_NAME='cycle_counts' AND action IN ('count_internal.update','count_internal.create') THEN
  -- CR-02: review/snapshot authority can never reach POSTED, set posted_at or rewrite identity.
  IF OLD.status='POSTED' THEN RAISE EXCEPTION 'Posted count immutable' USING ERRCODE='23514'; END IF;
  IF NEW.status='POSTED' OR NEW.posted_at IS NOT NULL THEN
   RAISE EXCEPTION 'Posting requires the count_adjustment authority' USING ERRCODE='42501'; END IF;
  IF NEW.warehouse_id<>OLD.warehouse_id OR NEW.movement_cutoff_ref<>OLD.movement_cutoff_ref THEN
   RAISE EXCEPTION 'Count header identity is immutable' USING ERRCODE='23514'; END IF;
  IF NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) THEN
   IF NEW.approved_by_platform_user_id IS DISTINCT FROM OLD.approved_by_platform_user_id OR NEW.snapshot_at<>OLD.snapshot_at OR NEW.assigned_to_platform_user_id<>OLD.assigned_to_platform_user_id
   OR NEW.count_window_start IS DISTINCT FROM OLD.count_window_start OR NEW.count_window_end IS DISTINCT FROM OLD.count_window_end OR NEW.round<>OLD.round
   OR OLD.status NOT IN ('PLANNED','COUNTING') OR NEW.status NOT IN ('COUNTING','REVIEW')
   THEN RAISE EXCEPTION 'Assigned Staff count transition only' USING ERRCODE='42501'; END IF;
  ELSE
   -- Manager allowlist: assignment, review outcome, resnapshot round. Nothing else.
   IF NEW.approved_by_platform_user_id IS NOT NULL AND NEW.approved_by_platform_user_id IS DISTINCT FROM actor THEN RAISE EXCEPTION 'Manager must sign own review' USING ERRCODE='42501'; END IF;
   IF NEW.assigned_to_platform_user_id IS DISTINCT FROM OLD.assigned_to_platform_user_id
    AND NOT (NEW.status=OLD.status AND OLD.status IN ('PLANNED','COUNTING'))
    THEN RAISE EXCEPTION 'Assignment changes before observations only' USING ERRCODE='42501'; END IF;
   IF NEW.round<>OLD.round AND NOT (NEW.status='PLANNED' AND NEW.round=OLD.round+1) THEN
    RAISE EXCEPTION 'Round advances only through a new snapshot' USING ERRCODE='42501'; END IF;
   IF NEW.snapshot_at<>OLD.snapshot_at AND NOT (NEW.status='PLANNED' AND NEW.round=OLD.round+1) THEN
    RAISE EXCEPTION 'Snapshot timestamp changes only through a resnapshot' USING ERRCODE='42501'; END IF;
   IF NEW.status<>OLD.status
    AND NOT ((OLD.status='PLANNED' AND NEW.status='COUNTING')
     OR (OLD.status='COUNTING' AND NEW.status='REVIEW')
     OR (OLD.status='REVIEW' AND NEW.status IN ('APPROVED','REVIEW'))
     OR (NEW.status='PLANNED' AND OLD.status IN ('COUNTING','REVIEW','APPROVED')))
    THEN RAISE EXCEPTION 'Manager count transition % -> % is not allowed', OLD.status, NEW.status USING ERRCODE='42501'; END IF;
   IF NEW.status<>'APPROVED' AND NEW.approved_by_platform_user_id IS NOT NULL
    AND NEW.approved_by_platform_user_id IS DISTINCT FROM OLD.approved_by_platform_user_id
    THEN RAISE EXCEPTION 'Approval signature requires the approved state' USING ERRCODE='42501'; END IF;
  END IF;
 ELSIF TG_TABLE_NAME='cycle_counts' AND action NOT IN ('count_internal.update','count_internal.create','count_adjustment.create') THEN
  -- Inventory posting authority never rewrites a count header; posting has its own action.
  RAISE EXCEPTION 'Count lifecycle requires count authority' USING ERRCODE='42501';
 ELSIF TG_TABLE_NAME='cycle_counts' AND action='count_adjustment.create' THEN
  -- UC-59: only the reviewing Manager posts, only from APPROVED, and only with one physical movement per line.
  IF NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) OR OLD.status<>'APPROVED' OR NEW.status<>'POSTED' OR NEW.posted_at IS NULL
  OR (to_jsonb(NEW)-ARRAY['status','version','posted_at','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version','posted_at','updated_at'])
  OR NOT EXISTS(SELECT 1 FROM cycle_count_lines l WHERE l.cycle_count_id=NEW.id)
  OR EXISTS(SELECT 1 FROM cycle_count_lines l WHERE l.cycle_count_id=NEW.id AND (l.review_status<>'APPROVED' OR l.observed_qty IS NULL OR l.evidence_key IS NULL))
  THEN RAISE EXCEPTION 'Manager post of an approved count only' USING ERRCODE='42501'; END IF;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS workflow_count_guard ON cycle_counts;
CREATE TRIGGER workflow_count_guard BEFORE UPDATE ON cycle_counts FOR EACH ROW EXECUTE FUNCTION orca_workflow_lifecycle_guard();
DROP TRIGGER IF EXISTS workflow_observation_guard ON cycle_count_lines;
CREATE TRIGGER workflow_observation_guard BEFORE UPDATE ON cycle_count_lines FOR EACH ROW EXECUTE FUNCTION orca_workflow_lifecycle_guard();

-- C4. Deferred proof: a posted count stock delta must be backed by its own COUNT_ADJUST movement.
CREATE FUNCTION orca_count_adjustment_evidence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF current_setting('app.actor_scope',true)='PLATFORM' AND current_setting('app.orca_action',true)='count_adjustment.create' THEN
  IF NOT EXISTS(SELECT 1 FROM public.inventory_transactions t JOIN public.cycle_count_lines l ON l.id=t.ref_id AND t.ref_type='cycle_count_line'
    WHERE t.type='COUNT_ADJUST' AND t.stock_id=NEW.id AND t.warehouse_id=NEW.warehouse_id AND t.on_hand_delta=NEW.on_hand_qty-OLD.on_hand_qty
      AND t.actor_platform_user_id=nullif(current_setting('app.platform_user',true),'')::uuid AND t.xmin::text=pg_current_xact_id()::text
      AND EXISTS(SELECT 1 FROM public.cycle_counts c WHERE c.id=l.cycle_count_id AND c.status='POSTED' AND c.warehouse_id=NEW.warehouse_id))
  THEN RAISE EXCEPTION 'Count adjustment requires its own reviewed COUNT_ADJUST movement' USING ERRCODE='42501'; END IF;
 END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER workflow_count_adjustment_proof AFTER UPDATE ON inventory_stocks DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION orca_count_adjustment_evidence();

-- C4b. RR-02: the POSTED header must carry a real, complete and unilateral stock effect.
CREATE FUNCTION orca_count_posted_proof() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE action text:=current_setting('app.orca_action',true); actor uuid:=nullif(current_setting('app.platform_user',true),'')::uuid;
BEGIN
 IF NEW.status='POSTED' AND OLD.status IS DISTINCT FROM 'POSTED' THEN
  IF action<>'count_adjustment.create' THEN
   RAISE EXCEPTION 'Posting requires the count_adjustment authority' USING ERRCODE='42501'; END IF;
  IF EXISTS(SELECT 1 FROM public.cycle_count_lines l WHERE l.cycle_count_id=NEW.id AND (
      l.review_status<>'APPROVED' OR l.observed_qty IS NULL OR l.evidence_key IS NULL
      OR (SELECT count(*) FROM public.inventory_transactions t
           WHERE t.ref_type='cycle_count_line' AND t.ref_id=l.id AND t.type='COUNT_ADJUST'
             AND t.actor_platform_user_id=actor AND t.warehouse_id=NEW.warehouse_id
             AND t.on_hand_delta=l.observed_qty-l.expected_qty)<>1
      OR NOT EXISTS(SELECT 1 FROM public.inventory_stocks s WHERE s.id=l.stock_id
           AND s.on_hand_qty=l.observed_qty AND s.xmin::text=pg_current_xact_id()::text)))
  THEN RAISE EXCEPTION 'Posting requires one committed movement and stock effect per line' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.cycle_count_lines l WHERE l.cycle_count_id=NEW.id) THEN
   RAISE EXCEPTION 'Posting requires at least one reviewed line' USING ERRCODE='42501'; END IF;
 END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER cycle_count_posted_proof AFTER UPDATE ON cycle_counts
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION orca_count_posted_proof();

-- C5. Wiring sanity: the claim and release triggers must exist after this migration.
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='cycle_count_line_claim') THEN RAISE EXCEPTION 'Claim trigger missing'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='cycle_count_release') THEN RAISE EXCEPTION 'Release trigger missing'; END IF;
END $$;
COMMIT;

BEGIN;
SET LOCAL lock_timeout='3s';
ALTER TABLE putaway_tasks ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK(version>0);
CREATE TABLE putaway_actions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL,warehouse_id uuid NOT NULL,task_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('ASSIGN','CONFIRM')),actor_id uuid NOT NULL REFERENCES platform_users(id),
 assignee_id uuid NOT NULL REFERENCES platform_users(id),expected_version integer NOT NULL CHECK(expected_version>0),
 operation_key text NOT NULL CHECK(length(operation_key)<=160),request_hash text NOT NULL CHECK(request_hash~'^[a-f0-9]{64}$'),
 from_bin_scan text,to_bin_scan text,sku_scan text,lot_scan text,qty integer,
 created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(tenant_id,task_id,warehouse_id) REFERENCES putaway_tasks(tenant_id,id,warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 UNIQUE(tenant_id,operation_key),UNIQUE(task_id,expected_version),
 CHECK((kind='ASSIGN' AND qty IS NULL AND from_bin_scan IS NULL AND to_bin_scan IS NULL AND sku_scan IS NULL AND lot_scan IS NULL)
 OR (kind='CONFIRM' AND qty IS NOT NULL AND from_bin_scan IS NOT NULL AND to_bin_scan IS NOT NULL AND sku_scan IS NOT NULL AND lot_scan IS NOT NULL AND qty>0 AND length(from_bin_scan) BETWEEN 1 AND 128 AND length(to_bin_scan) BETWEEN 1 AND 128
 AND length(sku_scan) BETWEEN 1 AND 128 AND length(lot_scan) BETWEEN 1 AND 128))
);
CREATE INDEX putaway_actions_warehouse_id_task_id_idx ON putaway_actions(warehouse_id,task_id);

-- Boolean-only evidence lookups. Neither function returns private rows or performs writes.
CREATE FUNCTION orca_putaway_staff(staff uuid,warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT 1 FROM public.platform_users u JOIN public.platform_user_roles g ON g.platform_user_id=u.id
 JOIN public.roles r ON r.id=g.role_id JOIN public.platform_user_warehouses a ON a.platform_user_id=u.id
 WHERE u.id=staff AND u.status='ACTIVE' AND u.deleted_at IS NULL AND g.revoked_at IS NULL AND r.deleted_at IS NULL
 AND r.code='WAREHOUSE_STAFF' AND a.warehouse_id=warehouse AND a.revoked_at IS NULL)
$$;
CREATE FUNCTION orca_putaway_allowed(warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT current_setting('app.actor_scope',true)='PLATFORM'
 AND nullif(current_setting('app.current_tenant',true),'') IS NULL
 AND nullif(current_setting('app.seller_user',true),'') IS NULL
 AND warehouse=nullif(current_setting('app.warehouse',true),'')::uuid
 AND current_setting('app.orca_action',true) IN ('putaway.read','putaway.update')
 AND public.orca_warehouse_allowed(warehouse)
 AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER','WAREHOUSE_STAFF'])
$$;
CREATE FUNCTION orca_putaway_task_ready(task uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT 1 FROM public.putaway_tasks t WHERE t.id=task AND t.operation_key LIKE 'putaway-plan:%'
 AND t.warehouse_id=nullif(current_setting('app.warehouse',true),'')::uuid
 AND current_setting('app.actor_scope',true)='PLATFORM'
 AND nullif(current_setting('app.current_tenant',true),'') IS NULL
 AND nullif(current_setting('app.seller_user',true),'') IS NULL
 AND current_setting('app.orca_action',true) IN ('putaway.update','inventory.update')
 AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER','WAREHOUSE_STAFF'])
 AND public.orca_warehouse_allowed(t.warehouse_id) AND public.orca_putaway_ready(t.receiving_record_id))
$$;
CREATE FUNCTION orca_putaway_product(seller uuid,product uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT public.orca_putaway_allowed(nullif(current_setting('app.warehouse',true),'')::uuid)
 AND EXISTS(SELECT 1 FROM public.putaway_tasks t JOIN public.product_lots l ON l.id=t.lot_id AND l.tenant_id=t.tenant_id
 WHERE t.tenant_id=seller AND l.product_id=product AND t.warehouse_id=nullif(current_setting('app.warehouse',true),'')::uuid
 AND t.operation_key LIKE 'putaway-plan:%'
 AND (public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) OR t.status='OPEN'
 OR t.assigned_to_platform_user_id=nullif(current_setting('app.platform_user',true),'')::uuid))
$$;

-- Add exact putaway reads/row locks to both restrictive and permissive existing gates.
DO $$ DECLARE t text;p record;predicate text;expr text;BEGIN
 FOREACH t IN ARRAY ARRAY['putaway_tasks','inventory_stocks','inventory_transactions','bin_locations','warehouse_zones','warehouses','product_lots','products','receiving_records'] LOOP
  predicate=CASE WHEN t='products' THEN 'public.orca_putaway_product(tenant_id,id)'
   WHEN t='product_lots' THEN 'public.orca_putaway_product(tenant_id,product_id)'
   WHEN t='warehouses' THEN 'public.orca_putaway_allowed(id)'
   ELSE 'public.orca_putaway_allowed(warehouse_id)' END;
  FOR p IN SELECT polname,polcmd,pg_get_expr(polqual,polrelid) qual FROM pg_policy
   WHERE polrelid=t::regclass AND (polcmd='r' OR (polcmd='w' AND t IN ('putaway_tasks','bin_locations','receiving_records'))) LOOP
   expr=format('(%s) OR (%s)',coalesce(p.qual,'false'),predicate);
   IF p.polcmd='r' THEN EXECUTE format('ALTER POLICY %I ON %I USING (%s)',p.polname,t,expr);
   ELSE EXECUTE format('ALTER POLICY %I ON %I USING (%s) WITH CHECK(%s)',p.polname,t,expr,expr);END IF;
  END LOOP;
  IF t='products' THEN CREATE POLICY orca_putaway_read ON products FOR SELECT USING(public.orca_putaway_product(tenant_id,id)); END IF;
 END LOOP;
END $$;
ALTER TABLE putaway_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE putaway_actions FORCE ROW LEVEL SECURITY;
CREATE POLICY orca_read ON putaway_actions FOR SELECT USING(
 public.orca_putaway_allowed(warehouse_id) OR (current_setting('app.orca_action',true)='inventory.update'
 AND public.orca_resource_allowed('inventory',tenant_id,warehouse_id,'update')));
CREATE POLICY orca_read_guard ON putaway_actions AS RESTRICTIVE FOR SELECT USING(
 public.orca_putaway_allowed(warehouse_id) OR (current_setting('app.orca_action',true)='inventory.update'
 AND public.orca_resource_allowed('inventory',tenant_id,warehouse_id,'update')));
CREATE POLICY orca_create ON putaway_actions FOR INSERT WITH CHECK(
 public.orca_putaway_allowed(warehouse_id) OR (current_setting('app.orca_action',true)='inventory.update'
 AND public.orca_resource_allowed('inventory',tenant_id,warehouse_id,'update')));
CREATE POLICY orca_create_guard ON putaway_actions AS RESTRICTIVE FOR INSERT WITH CHECK(
 public.orca_putaway_allowed(warehouse_id) OR (current_setting('app.orca_action',true)='inventory.update'
 AND public.orca_resource_allowed('inventory',tenant_id,warehouse_id,'update')));
CREATE POLICY orca_update_guard ON putaway_actions AS RESTRICTIVE FOR UPDATE USING(false);
CREATE POLICY orca_delete_guard ON putaway_actions AS RESTRICTIVE FOR DELETE USING(false);
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN
 GRANT SELECT,INSERT ON putaway_actions TO app_user; END IF; END $$;

CREATE FUNCTION orca_putaway_action_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE t public.putaway_tasks;l public.product_lots;p public.products;f public.bin_locations;b public.bin_locations;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Putaway scan and assignment evidence is immutable' USING ERRCODE='23514'; END IF;
 SELECT * INTO t FROM public.putaway_tasks WHERE id=NEW.task_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id FOR UPDATE;
 IF t.id IS NULL OR t.operation_key NOT LIKE 'putaway-plan:%' OR t.status NOT IN ('OPEN','ASSIGNED')
 OR t.version<>NEW.expected_version OR t.task_kind<>'INBOUND'
 OR current_setting('app.actor_scope',true)<>'PLATFORM'
 OR NEW.actor_id IS DISTINCT FROM nullif(current_setting('app.platform_user',true),'')::uuid
 OR NEW.warehouse_id IS DISTINCT FROM nullif(current_setting('app.warehouse',true),'')::uuid
 OR NOT public.orca_warehouse_allowed(NEW.warehouse_id)
 OR NOT public.orca_putaway_staff(NEW.assignee_id,NEW.warehouse_id)
 OR NEW.operation_key NOT LIKE 'putaway-'||lower(NEW.kind)||':'||t.id::text||':'||NEW.actor_id::text||':%'
 OR NOT public.orca_putaway_ready(t.receiving_record_id) THEN
  RAISE EXCEPTION 'Live scoped putaway task/actor/source is required' USING ERRCODE='42501'; END IF;
 IF NEW.kind='ASSIGN' THEN
  IF current_setting('app.orca_action',true)<>'putaway.update'
   OR NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER','WAREHOUSE_STAFF'])
   OR (NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) AND (t.status<>'OPEN' OR NEW.assignee_id<>NEW.actor_id)) THEN
   RAISE EXCEPTION 'Only Manager assignment or Staff self-claim is permitted' USING ERRCODE='42501'; END IF;
 ELSE
  IF current_setting('app.orca_action',true)<>'inventory.update' OR NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF'])
   OR t.status<>'ASSIGNED' OR t.assigned_to_platform_user_id IS DISTINCT FROM NEW.actor_id OR NEW.assignee_id<>NEW.actor_id
   OR NEW.qty<>t.qty THEN RAISE EXCEPTION 'Assigned Staff and exact task quantity are required' USING ERRCODE='42501'; END IF;
  SELECT * INTO l FROM public.product_lots WHERE id=t.lot_id AND tenant_id=t.tenant_id;
  SELECT * INTO p FROM public.products WHERE id=l.product_id AND tenant_id=t.tenant_id;
  SELECT * INTO f FROM public.bin_locations WHERE id=t.from_bin_id AND warehouse_id=t.warehouse_id;
  SELECT * INTO b FROM public.bin_locations WHERE id=t.to_bin_id AND warehouse_id=t.warehouse_id;
  IF p.id IS NULL OR f.id IS NULL OR b.id IS NULL OR NEW.from_bin_scan NOT IN (f.code,coalesce(f.barcode,f.code)) OR NEW.to_bin_scan NOT IN (b.code,coalesce(b.barcode,b.code))
   OR NEW.sku_scan<>p.sku OR NEW.lot_scan<>l.lot_code THEN
   RAISE EXCEPTION 'Physical bin/SKU/lot scans do not match task' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_putaway_action_guard BEFORE INSERT OR UPDATE OR DELETE ON putaway_actions FOR EACH ROW EXECUTE FUNCTION orca_putaway_action_guard();

-- Preserve the SS-1077 capacity/source guard, allowing only its new revision field to advance.
DO $$ DECLARE definition text;BEGIN
 SELECT pg_get_functiondef('orca_putaway_planning_guard()'::regprocedure) INTO definition;
 IF strpos(definition,'''status'',''confirmed_qty'',''assigned_to_platform_user_id'',''updated_at''')=0 THEN
  RAISE EXCEPTION 'Expected planning guard definition'; END IF;
 EXECUTE replace(definition,'''status'',''confirmed_qty'',''assigned_to_platform_user_id'',''updated_at''',
 '''status'',''confirmed_qty'',''assigned_to_platform_user_id'',''updated_at'',''version''');
END $$;
DROP TRIGGER orca_inventory_metadata_lock_guard ON putaway_tasks;
CREATE FUNCTION orca_putaway_transition_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE a public.putaway_actions;
BEGIN
 IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
 IF OLD.operation_key NOT LIKE 'putaway-plan:%' THEN
  IF current_setting('app.orca_action',true)='inventory.update' THEN RAISE EXCEPTION 'Inventory cannot edit legacy task metadata' USING ERRCODE='42501'; END IF;
  RETURN NEW;
 END IF;
 SELECT * INTO a FROM public.putaway_actions WHERE task_id=OLD.id AND expected_version=OLD.version AND xmin::text=pg_current_xact_id()::text;
 IF a.id IS NULL OR NEW.version<>OLD.version+1 OR OLD.status='COMPLETED'
 OR (to_jsonb(NEW)-ARRAY['status','confirmed_qty','assigned_to_platform_user_id','updated_at','version']) IS DISTINCT FROM
    (to_jsonb(OLD)-ARRAY['status','confirmed_qty','assigned_to_platform_user_id','updated_at','version'])
 OR NEW.assigned_to_platform_user_id IS DISTINCT FROM a.assignee_id
 OR (a.kind='ASSIGN' AND (NEW.status<>'ASSIGNED' OR NEW.confirmed_qty<>0))
 OR (a.kind='CONFIRM' AND (NEW.status<>'COMPLETED' OR NEW.confirmed_qty<>NEW.qty)) THEN
  RAISE EXCEPTION 'Task transition requires immutable same-transaction assignment/scan evidence' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_putaway_transition_guard BEFORE UPDATE ON putaway_tasks FOR EACH ROW EXECUTE FUNCTION orca_putaway_transition_guard();
CREATE FUNCTION orca_putaway_action_commit_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE t public.putaway_tasks; negative bigint;positive bigint;effects bigint;
BEGIN
 SELECT * INTO t FROM public.putaway_tasks WHERE id=NEW.task_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
 IF t.version<>NEW.expected_version+1 OR t.assigned_to_platform_user_id IS DISTINCT FROM NEW.assignee_id
 OR (NEW.kind='ASSIGN' AND (t.status<>'ASSIGNED' OR t.confirmed_qty<>0)) THEN
  RAISE EXCEPTION 'Putaway evidence must commit with its task transition' USING ERRCODE='23514'; END IF;
 IF NEW.kind='CONFIRM' THEN
  SELECT count(*),sum(CASE WHEN on_hand_delta<0 THEN -on_hand_delta ELSE 0 END),sum(CASE WHEN on_hand_delta>0 THEN on_hand_delta ELSE 0 END)
   INTO effects,negative,positive FROM public.inventory_transactions
   WHERE tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id AND ref_type='putaway_task' AND ref_id=t.id
    AND type='PUTAWAY' AND operation_key LIKE NEW.operation_key||':%'
    AND actor_platform_user_id=NEW.actor_id;
  IF t.status<>'COMPLETED' OR t.confirmed_qty<>NEW.qty OR effects<>2 OR negative<>NEW.qty OR positive<>NEW.qty
   OR NOT EXISTS(SELECT 1 FROM public.inventory_operation_records WHERE tenant_id=NEW.tenant_id AND operation_key=NEW.operation_key) THEN
   RAISE EXCEPTION 'Scan confirmation requires atomic paired physical ledger and durable operation' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER orca_putaway_action_commit_guard AFTER INSERT ON putaway_actions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION orca_putaway_action_commit_guard();

-- New action grants row locks only on source records / bin layout, never metadata writes.
CREATE FUNCTION orca_putaway_metadata_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF current_setting('app.orca_action',true) IN ('putaway.read','putaway.update') AND NEW IS DISTINCT FROM OLD THEN
 RAISE EXCEPTION 'Putaway cannot alter receiving evidence or layout' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_putaway_metadata_guard BEFORE UPDATE ON receiving_records FOR EACH ROW EXECUTE FUNCTION orca_putaway_metadata_guard();
CREATE TRIGGER orca_putaway_metadata_guard BEFORE UPDATE ON bin_locations FOR EACH ROW EXECUTE FUNCTION orca_putaway_metadata_guard();
-- Boolean predicate exposes eligibility only; no source data or mutation.
REVOKE ALL ON FUNCTION orca_putaway_ready(uuid) FROM PUBLIC;
COMMIT;

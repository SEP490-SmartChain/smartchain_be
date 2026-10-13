BEGIN;
SET LOCAL lock_timeout='3s';

-- Narrow boolean predicates resolve a persisted physical receipt, never a client warehouse.
-- SECURITY DEFINER is limited to policy/constraint evidence lookups; no function posts stock.
CREATE FUNCTION orca_putaway_ready(record uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT 1 FROM public.receiving_records r
  JOIN public.inbound_receipts p ON p.id=r.receipt_id AND p.tenant_id=r.tenant_id AND p.warehouse_id=r.warehouse_id
  JOIN public.product_lots l ON l.id=r.lot_id AND l.tenant_id=r.tenant_id
  JOIN public.warehouses w ON w.id=r.warehouse_id
  WHERE r.id=record AND r.count_id IS NOT NULL AND r.qc_state='APPROVED'
   AND r.approved_by_platform_user_id IS NOT NULL AND r.evidence_key LIKE 'receipt-review:%'
   AND r.accepted_qty>0 AND p.status IN ('APPROVED','COMPLETED')
   AND l.status IN ('SELLABLE','NEAR_EXPIRY')
   AND (l.expires_on IS NULL OR l.expires_on>=(CURRENT_TIMESTAMP AT TIME ZONE w.time_zone)::date)
   AND w.ownership_scope='PLATFORM' AND w.status='ACTIVE'
   AND EXISTS(SELECT 1 FROM public.inventory_transactions x JOIN public.inventory_stocks s ON s.id=x.stock_id AND s.tenant_id=x.tenant_id
    WHERE x.tenant_id=r.tenant_id AND x.ref_type='receiving_record' AND x.ref_id=r.id AND x.type='RECEIVE'
     AND x.on_hand_delta=r.accepted_qty AND s.lot_id=r.lot_id AND s.stock_state='RECEIVING' AND s.available_qty>0))
$$;
REVOKE ALL ON FUNCTION orca_putaway_ready(uuid) FROM PUBLIC;

CREATE FUNCTION orca_putaway_worker_scope(seller uuid, warehouse uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true)<>'SYSTEM'
  OR current_setting('app.system_job',true)<>'inbound_putaway'
  OR current_setting('app.orca_action',true)<>'execution.create'
  OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
  OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL THEN RETURN false; END IF;
 RETURN EXISTS(SELECT 1 FROM public.receiving_records r WHERE r.id::text=current_setting('app.job_id',true)
  AND r.tenant_id::text=current_setting('app.current_tenant',true)
  AND (seller IS NULL OR r.tenant_id=seller) AND (warehouse IS NULL OR r.warehouse_id=warehouse)
  AND public.orca_putaway_ready(r.id));
END $$;
CREATE FUNCTION orca_putaway_discovery(record uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true)<>'SYSTEM'
  OR current_setting('app.system_job',true)<>'inbound_putaway'
  OR current_setting('app.orca_action',true)<>'execution.read'
  OR nullif(current_setting('app.job_id',true),'') IS NOT NULL
  OR nullif(current_setting('app.current_tenant',true),'') IS NOT NULL
  OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
  OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL THEN RETURN false; END IF;
 RETURN public.orca_putaway_ready(record) AND EXISTS(SELECT 1 FROM public.receiving_records r WHERE r.id=record
  AND r.accepted_qty>(SELECT coalesce(sum(t.qty),0) FROM public.putaway_tasks t
   WHERE t.receiving_record_id=r.id AND t.task_kind='INBOUND' AND t.status<>'CANCELLED'));
END $$;
GRANT EXECUTE ON FUNCTION orca_putaway_worker_scope(uuid,uuid),orca_putaway_discovery(uuid) TO PUBLIC;

DO $$ DECLARE row record; p record; scope text; discovery text; expr text; check_expr text; BEGIN
 FOR row IN SELECT * FROM (VALUES
  ('receiving_records','tenant_id','warehouse_id','rw'),
  ('inventory_stocks','tenant_id','warehouse_id','rw'),
  ('inventory_transactions','tenant_id','warehouse_id','r'),
  ('putaway_tasks','tenant_id','warehouse_id','ra'),
  ('bin_locations','NULL::uuid','warehouse_id','rw'),
  ('warehouse_zones','NULL::uuid','warehouse_id','r'),
  ('warehouses','NULL::uuid','id','r'),
  ('bin_occupancies','NULL::uuid','warehouse_id','ra'),
  ('outbox_events','tenant_id','warehouse_id','a')
 ) AS list(table_name,seller_column,warehouse_column,commands) LOOP
  scope=format('public.orca_putaway_worker_scope(%s,%s)',row.seller_column,row.warehouse_column);
  IF row.table_name='receiving_records' THEN scope=scope||' AND id::text=current_setting(''app.job_id'',true)'; END IF;
  discovery='false';
  IF row.table_name='receiving_records' THEN discovery='public.orca_putaway_discovery(id)'; END IF;
  FOR p IN SELECT polname,polcmd,pg_get_expr(polqual,polrelid) AS qual,
   pg_get_expr(polwithcheck,polrelid) AS check_qual FROM pg_policy WHERE polrelid=row.table_name::regclass LOOP
   IF strpos(row.commands,p.polcmd::text)=0 THEN CONTINUE; END IF;
   expr=format('CASE WHEN current_setting(''app.system_job'',true)=''inbound_putaway'' THEN ((%s) OR (%s)) ELSE (%s) END',scope,CASE WHEN p.polcmd='r' THEN discovery ELSE 'false' END,coalesce(p.qual,'false'));
   check_expr=format('CASE WHEN current_setting(''app.system_job'',true)=''inbound_putaway'' THEN (%s) ELSE (%s) END',scope,coalesce(p.check_qual,p.qual,'false'));
   IF p.polcmd='r' THEN EXECUTE format('ALTER POLICY %I ON %I USING (%s)',p.polname,row.table_name,expr);
   ELSIF p.polcmd='a' THEN EXECUTE format('ALTER POLICY %I ON %I WITH CHECK (%s)',p.polname,row.table_name,check_expr);
   ELSE EXECUTE format('ALTER POLICY %I ON %I USING (%s) WITH CHECK (%s)',p.polname,row.table_name,expr,check_expr); END IF;
  END LOOP;
 END LOOP;
END $$;

-- Row-lock privileges do not authorize evidence, layout or physical balance edits.
CREATE FUNCTION orca_putaway_worker_no_edit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF current_setting('app.system_job',true)='inbound_putaway' AND NEW IS DISTINCT FROM OLD THEN
  RAISE EXCEPTION 'Putaway planning cannot edit physical evidence or stock' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['receiving_records','inventory_stocks','bin_locations'] LOOP
  EXECUTE format('CREATE TRIGGER orca_putaway_worker_no_edit BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION orca_putaway_worker_no_edit()',t);
 END LOOP;
END $$;

CREATE FUNCTION orca_putaway_planning_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r public.receiving_records; s public.inventory_stocks; b public.bin_locations; owner uuid;
 used_weight numeric; used_volume numeric; held_weight numeric; held_volume numeric; planned bigint; held_source bigint;
BEGIN
 IF current_setting('app.system_job',true)='inbound_putaway' AND (
  session_user<>'orca_worker_app' OR NEW.task_kind<>'INBOUND'
  OR NEW.receiving_record_id::text<>current_setting('app.job_id',true)
  OR NEW.tenant_id::text<>current_setting('app.current_tenant',true) OR NEW.status<>'OPEN'
  OR NEW.confirmed_qty<>0 OR NEW.assigned_to_platform_user_id IS NOT NULL
  OR NEW.operation_key NOT LIKE 'putaway-plan:'||NEW.receiving_record_id::text||':%') THEN
  RAISE EXCEPTION 'Planning worker can only create scoped open tasks' USING ERRCODE='42501';
 END IF;
 -- Preserve existing P3/internal evidence contracts. This constraint governs the new
 -- P2 workflow namespace; it does not retrofit unrelated return/putback consumers.
 IF NEW.operation_key NOT LIKE 'putaway-plan:%' THEN RETURN NEW; END IF;
 IF NEW.task_kind<>'INBOUND' THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND (
  (OLD.status='COMPLETED' AND NEW IS DISTINCT FROM OLD)
  OR (to_jsonb(NEW)-ARRAY['status','confirmed_qty','assigned_to_platform_user_id','updated_at']) IS DISTINCT FROM
     (to_jsonb(OLD)-ARRAY['status','confirmed_qty','assigned_to_platform_user_id','updated_at'])) THEN
  RAISE EXCEPTION 'Putaway source and completed evidence are immutable' USING ERRCODE='23514';
 END IF;
 IF NEW.source_ref_type<>'receiving_record' OR NEW.source_ref_id IS DISTINCT FROM NEW.receiving_record_id
  OR NOT public.orca_putaway_ready(NEW.receiving_record_id)
  OR (NEW.status='COMPLETED' AND NEW.confirmed_qty<>NEW.qty) THEN
  RAISE EXCEPTION 'Putaway requires reviewed recognized physical goods' USING ERRCODE='23514';
 END IF;
 SELECT * INTO r FROM public.receiving_records WHERE id=NEW.receiving_record_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
 IF r.id IS NULL OR r.lot_id IS DISTINCT FROM NEW.lot_id THEN RAISE EXCEPTION 'Putaway source scope differs' USING ERRCODE='23514'; END IF;
 SELECT i.* INTO s FROM public.inventory_stocks i JOIN public.inventory_transactions x ON x.stock_id=i.id AND x.tenant_id=i.tenant_id
  WHERE x.ref_id=r.id AND x.ref_type='receiving_record' AND x.type='RECEIVE' AND x.on_hand_delta=r.accepted_qty
   AND i.bin_id=NEW.from_bin_id AND i.lot_id=r.lot_id AND i.stock_state='RECEIVING';
 IF s.id IS NULL THEN RAISE EXCEPTION 'Putaway must preserve recognized receiving stock' USING ERRCODE='23514'; END IF;
 -- Deterministic parent-bin locks also protect absent occupancy rows from cross-seller races.
 PERFORM 1 FROM public.bin_locations WHERE id IN (NEW.from_bin_id,NEW.to_bin_id) ORDER BY id FOR UPDATE;
 SELECT b0.* INTO b FROM public.bin_locations b0 JOIN public.warehouse_zones z ON z.id=b0.zone_id AND z.warehouse_id=b0.warehouse_id
  WHERE b0.id=NEW.to_bin_id AND b0.warehouse_id=NEW.warehouse_id AND b0.is_active AND z.is_active AND z.zone_type='STORAGE';
 SELECT tenant_id INTO owner FROM public.bin_occupancies WHERE bin_id=NEW.to_bin_id;
 IF b.id IS NULL OR NEW.from_bin_id=NEW.to_bin_id OR (owner IS NOT NULL AND owner<>NEW.tenant_id) THEN
  RAISE EXCEPTION 'Putaway destination is incompatible or belongs to another seller' USING ERRCODE='23514';
 END IF;
 SELECT coalesce(sum(qty),0) INTO planned FROM public.putaway_tasks WHERE receiving_record_id=r.id AND task_kind='INBOUND' AND status<>'CANCELLED' AND id<>NEW.id;
 IF NEW.status<>'CANCELLED' AND planned+NEW.qty>r.accepted_qty THEN RAISE EXCEPTION 'Putaway exceeds accepted physical quantity' USING ERRCODE='23514'; END IF;
 IF NEW.status IN ('OPEN','ASSIGNED') THEN
  SELECT coalesce(sum(qty-confirmed_qty),0) INTO held_source FROM public.putaway_tasks WHERE tenant_id=NEW.tenant_id AND lot_id=NEW.lot_id AND from_bin_id=NEW.from_bin_id AND task_kind='INBOUND' AND status IN ('OPEN','ASSIGNED') AND id<>NEW.id;
  IF held_source+NEW.qty-NEW.confirmed_qty>s.available_qty THEN RAISE EXCEPTION 'Putaway exceeds available receiving stock' USING ERRCODE='23514'; END IF;
  SELECT coalesce(sum(on_hand_qty::numeric*unit_weight_g),0),coalesce(sum(on_hand_qty::numeric*unit_volume_m3),0)
   INTO used_weight,used_volume FROM public.inventory_stocks WHERE bin_id=NEW.to_bin_id;
  SELECT coalesce(sum((t.qty-t.confirmed_qty)::numeric*i.unit_weight_g),0),coalesce(sum((t.qty-t.confirmed_qty)::numeric*i.unit_volume_m3),0)
   INTO held_weight,held_volume FROM public.putaway_tasks t JOIN public.inventory_stocks i ON i.tenant_id=t.tenant_id AND i.lot_id=t.lot_id AND i.bin_id=t.from_bin_id AND i.stock_state='RECEIVING'
   WHERE t.to_bin_id=NEW.to_bin_id AND t.task_kind='INBOUND' AND t.status IN ('OPEN','ASSIGNED') AND t.id<>NEW.id;
  IF used_weight+held_weight+(NEW.qty-NEW.confirmed_qty)::numeric*s.unit_weight_g>b.max_weight_g
   OR used_volume+held_volume+(NEW.qty-NEW.confirmed_qty)::numeric*s.unit_volume_m3>b.max_volume_m3 THEN
   RAISE EXCEPTION 'Putaway capacity including open tasks is exceeded' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_putaway_planning_guard BEFORE INSERT OR UPDATE ON putaway_tasks FOR EACH ROW EXECUTE FUNCTION orca_putaway_planning_guard();

CREATE FUNCTION orca_putaway_worker_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF current_setting('app.system_job',true) IS DISTINCT FROM 'inbound_putaway' THEN RETURN NEW; END IF;
 IF NOT public.orca_putaway_worker_scope(NEW.tenant_id,NEW.warehouse_id) THEN
  RAISE EXCEPTION 'Invalid putaway worker scope' USING ERRCODE='42501'; END IF;
 IF TG_TABLE_NAME='outbox_events' THEN
  IF NEW.type NOT IN ('inbound.putaway_planned','inbound.putaway_capacity_required')
   OR NEW.aggregate_type<>'receiving_record' OR NEW.aggregate_id::text<>current_setting('app.job_id',true)
   OR NEW.owner_scope<>'TENANT' OR NEW.payload->>'receivingRecordId' IS DISTINCT FROM current_setting('app.job_id',true)
   OR NEW.payload->>'version' IS DISTINCT FROM '1'
   OR jsonb_typeof(NEW.payload->'taskIds') IS DISTINCT FROM 'array'
   OR NEW.payload-ARRAY['version','receivingRecordId','taskIds']<>'{}'::jsonb THEN
   RAISE EXCEPTION 'Planning worker cannot create unrelated events' USING ERRCODE='42501';
  END IF;
 ELSE
  IF NOT EXISTS(SELECT 1 FROM public.bin_locations b JOIN public.warehouse_zones z ON z.id=b.zone_id
   WHERE b.id=NEW.bin_id AND b.warehouse_id=NEW.warehouse_id AND b.is_active AND z.is_active AND z.zone_type='STORAGE') THEN
   RAISE EXCEPTION 'Planning occupancy requires active storage' USING ERRCODE='42501';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_putaway_worker_event_guard BEFORE INSERT ON outbox_events FOR EACH ROW EXECUTE FUNCTION orca_putaway_worker_insert_guard();
CREATE TRIGGER orca_putaway_worker_occupancy_guard BEFORE INSERT ON bin_occupancies FOR EACH ROW EXECUTE FUNCTION orca_putaway_worker_insert_guard();
CREATE FUNCTION orca_putaway_claim_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF current_setting('app.system_job',true)='inbound_putaway' AND NOT EXISTS(
  SELECT 1 FROM public.putaway_tasks t WHERE t.to_bin_id=NEW.bin_id AND t.tenant_id=NEW.tenant_id
   AND t.warehouse_id=NEW.warehouse_id AND t.receiving_record_id::text=current_setting('app.job_id',true)
   AND t.status='OPEN' AND t.task_kind='INBOUND') THEN
  RAISE EXCEPTION 'Planning occupancy must commit with its physical task' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER orca_putaway_claim_commit_guard AFTER INSERT ON bin_occupancies DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION orca_putaway_claim_commit_guard();
GRANT SELECT ON receiving_records,putaway_tasks TO orca_worker_app;
GRANT UPDATE(id) ON receiving_records TO orca_worker_app;
GRANT INSERT ON putaway_tasks TO orca_worker_app;
COMMIT;

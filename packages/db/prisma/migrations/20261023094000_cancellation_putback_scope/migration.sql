BEGIN;
CREATE UNIQUE INDEX cancellation_putback_source_once ON putaway_tasks(tenant_id,pick_confirmation_id) WHERE task_kind='PUTBACK';
CREATE FUNCTION orca_putback_actor(seller uuid,warehouse uuid,task uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT current_setting('app.actor_scope',true)='PLATFORM' AND current_setting('app.orca_action',true)='inventory.update'
 AND nullif(current_setting('app.seller_user',true),'') IS NULL AND nullif(current_setting('app.current_tenant',true),'') IS NULL
 AND warehouse=nullif(current_setting('app.warehouse',true),'')::uuid
 AND public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF']) AND public.orca_warehouse_allowed(warehouse)
 AND EXISTS(SELECT 1 FROM public.putaway_tasks t JOIN public.pick_confirmations p ON p.id=t.pick_confirmation_id
 JOIN public.fulfillment_item_lots l ON l.id=p.fulfillment_item_lot_id JOIN public.fulfillment_order_items i ON i.id=l.fulfillment_item_id
 JOIN public.fulfillment_orders f ON f.id=i.fulfillment_order_id
 WHERE t.id=task AND t.tenant_id=seller AND t.warehouse_id=warehouse AND t.task_kind='PUTBACK' AND f.status::text='CANCELLED')
$$;
DO $$ DECLARE p record; BEGIN
 FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) q,pg_get_expr(polwithcheck,polrelid) c FROM pg_policy WHERE polrelid='public.putaway_tasks'::regclass AND polcmd='w' LOOP
 EXECUTE format('ALTER POLICY %I ON putaway_tasks USING((%s) OR public.orca_putback_actor(tenant_id,warehouse_id,id)) WITH CHECK((%s) OR public.orca_putback_actor(tenant_id,warehouse_id,id))',p.polname,coalesce(p.q,'false'),coalesce(p.c,p.q,'false'));
 END LOOP;
END $$;
CREATE FUNCTION orca_putback_task_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.task_kind='PUTBACK' AND (to_jsonb(NEW)-ARRAY['confirmed_qty','status','to_bin_id','version','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['confirmed_qty','status','to_bin_id','version','updated_at'])
 THEN RAISE EXCEPTION 'Putback source evidence is immutable' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER cancellation_putback_task_guard BEFORE UPDATE ON putaway_tasks FOR EACH ROW EXECUTE FUNCTION orca_putback_task_guard();
-- Keep the existing inbound ASSIGN/CONFIRM proof guard. Its legacy-task branch
-- additionally accepts the single, complete physical cancellation transition.
DO $$ DECLARE definition text;marker text; BEGIN
 SELECT pg_get_functiondef('orca_putaway_assignment_transition_guard()'::regprocedure) INTO definition;
 marker='IF current_setting(''app.orca_action'',true)=''inventory.update'' THEN RAISE EXCEPTION ''Inventory cannot edit legacy task metadata'' USING ERRCODE=''42501''; END IF;';
 IF strpos(definition,marker)=0 THEN RAISE EXCEPTION 'Expected legacy putaway guard'; END IF;
 EXECUTE replace(definition,marker,$replacement$
 IF current_setting('app.orca_action',true)='inventory.update' THEN
  IF OLD.task_kind='PUTBACK' AND OLD.status IN ('OPEN','ASSIGNED') AND OLD.confirmed_qty=0
   AND NEW.status='COMPLETED' AND NEW.confirmed_qty=OLD.qty AND NEW.version=OLD.version+1
   AND public.orca_putback_actor(OLD.tenant_id,OLD.warehouse_id,OLD.id)
   AND (to_jsonb(NEW)-ARRAY['confirmed_qty','status','to_bin_id','version','updated_at']) IS NOT DISTINCT FROM (to_jsonb(OLD)-ARRAY['confirmed_qty','status','to_bin_id','version','updated_at'])
  THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'Inventory cannot edit legacy task metadata' USING ERRCODE='42501';
 END IF;
 $replacement$);
END $$;
CREATE FUNCTION orca_putback_commit_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.task_kind='PUTBACK' AND NEW.status='COMPLETED' AND OLD.status IS DISTINCT FROM NEW.status
 AND NOT EXISTS(SELECT 1 FROM public.inventory_transactions t WHERE t.tenant_id=NEW.tenant_id AND t.warehouse_id=NEW.warehouse_id
  AND t.ref_type='putaway_task' AND t.ref_id=NEW.id AND t.type='PUTBACK' AND t.lot_id=NEW.lot_id AND t.bin_id=NEW.to_bin_id
  AND t.on_hand_delta=NEW.qty AND t.reserved_delta=0 AND t.xmin::text=pg_current_xact_id()::text)
 THEN RAISE EXCEPTION 'Putback completion requires same-transaction physical stock evidence' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER cancellation_putback_commit_guard AFTER UPDATE ON putaway_tasks
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION orca_putback_commit_guard();
REVOKE ALL ON FUNCTION orca_putback_actor(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_putback_actor(uuid,uuid,uuid) TO app_user,orca_worker_app;
COMMIT;

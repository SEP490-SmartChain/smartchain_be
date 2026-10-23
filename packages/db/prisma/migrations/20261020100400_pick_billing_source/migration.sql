BEGIN;
-- Human pick completion records physical evidence. Only the worker may turn
-- that committed evidence into a billing intent, preserving SS-999 admission.
CREATE FUNCTION orca_pick_source_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE parent public.orders;contract uuid;
BEGIN
 IF TG_OP<>'INSERT' THEN
  IF OLD.type='order.pick_completed' AND (TG_OP='DELETE' OR
   (to_jsonb(NEW)-ARRAY['status','attempts','available_at','published_at','last_error','updated_at'])
    IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','attempts','available_at','published_at','last_error','updated_at']))
  THEN RAISE EXCEPTION 'Pick completion evidence is immutable' USING ERRCODE='23514'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
 END IF;
 IF NEW.type<>'order.pick_completed' THEN RETURN NEW; END IF;
 SELECT * INTO parent FROM public.orders WHERE id=NEW.aggregate_id;
 SELECT current_contract_id INTO contract FROM public.tenants WHERE id=parent.tenant_id;
 IF parent.id IS NULL OR NEW.id<>md5(parent.id::text||':pick-pack-completed')::uuid
 OR NEW.tenant_id IS DISTINCT FROM parent.tenant_id OR NEW.owner_scope::text IS DISTINCT FROM 'TENANT' OR NEW.aggregate_type IS DISTINCT FROM 'order'
 OR contract IS NULL OR NEW.payload IS DISTINCT FROM jsonb_build_object('tenantId',parent.tenant_id,'type','PICK_PACK_ORDER','qty','1','refType','ORDER','refId',parent.id,'contractId',contract,'orderKind',parent.kind,'eventAt',to_char(transaction_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
 OR NOT EXISTS(SELECT 1 FROM public.fulfillment_orders f JOIN public.fulfillment_order_items i ON i.fulfillment_order_id=f.id
  JOIN public.fulfillment_item_lots l ON l.fulfillment_item_id=i.id JOIN public.pick_waves w ON w.id=l.pick_wave_id
  WHERE f.parent_order_id=parent.id AND public.orca_pick_actor(f.warehouse_id)
  AND w.assigned_to_platform_user_id=nullif(current_setting('app.platform_user',true),'')::uuid)
 OR EXISTS(SELECT 1 FROM public.fulfillment_orders f WHERE f.parent_order_id=parent.id AND f.status::text NOT IN
  ('PICKED','PACKED','PACKED_AWAITING_LABEL','LABEL_CREATED','HANDED_OVER','DISPATCHED','IN_TRANSIT','DELIVERED'))
 THEN RAISE EXCEPTION 'Committed assigned pick completion is required' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER pick_completion_source_guard BEFORE INSERT OR UPDATE OR DELETE ON outbox_events
 FOR EACH ROW EXECUTE FUNCTION orca_pick_source_guard();

CREATE FUNCTION orca_pick_billing_relay() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE affected integer;
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'SYSTEM'
 OR current_setting('app.system_job',true) IS DISTINCT FROM 'allocation_relay'
 OR current_setting('app.orca_action',true) IS DISTINCT FROM 'outbox.read'
 OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL
 OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
 THEN RAISE EXCEPTION 'Scoped pick billing worker required' USING ERRCODE='42501'; END IF;
 INSERT INTO public.outbox_events(id,tenant_id,owner_scope,aggregate_type,aggregate_id,type,payload,updated_at)
 SELECT md5(e.aggregate_id::text||':pick-pack-billing')::uuid,e.tenant_id,'TENANT','service_usage',e.aggregate_id,
  'billing.service_requested',e.payload,clock_timestamp()
 FROM public.outbox_events e WHERE e.type='order.pick_completed'
 AND NOT EXISTS(SELECT 1 FROM public.outbox_events b WHERE b.id=md5(e.aggregate_id::text||':pick-pack-billing')::uuid)
 ORDER BY e.created_at,e.id LIMIT 100 ON CONFLICT(id) DO NOTHING;
 GET DIAGNOSTICS affected=ROW_COUNT; RETURN affected;
END $$;
REVOKE ALL ON FUNCTION orca_pick_billing_relay() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_pick_billing_relay() TO orca_worker_app;
COMMIT;

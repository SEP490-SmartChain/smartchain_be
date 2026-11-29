BEGIN;

CREATE OR REPLACE FUNCTION orca_pick_wave_finish(request_id uuid,wave uuid,error text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'SYSTEM' OR current_setting('app.system_job',true) IS DISTINCT FROM 'pick_wave' OR request_id::text IS DISTINCT FROM current_setting('app.job_id',true) THEN RAISE EXCEPTION 'Invalid wave result' USING ERRCODE='42501'; END IF;
 IF wave IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.pick_waves w JOIN public.pick_wave_requests r ON w.warehouse_id=r.warehouse_id AND w.created_by_platform_user_id=r.actor_id WHERE r.id=request_id AND w.id=wave AND w.assigned_to_platform_user_id=r.assignee_id AND w.wave_code='PICK-'||r.id::text) THEN RAISE EXCEPTION 'Unmatched wave result' USING ERRCODE='23514'; END IF;
 IF wave IS NULL AND (error IS NULL OR error!~'^[A-Z0-9_.]{1,100}$') THEN RAISE EXCEPTION 'Invalid wave error' USING ERRCODE='22023'; END IF;
 UPDATE public.pick_wave_requests SET status=CASE WHEN wave IS NULL THEN 'FAILED' ELSE 'COMPLETED' END,wave_id=wave,error_code=error WHERE id=request_id AND status='PENDING';
 IF FOUND AND wave IS NOT NULL THEN
  INSERT INTO public.outbox_events
   (id,owner_scope,warehouse_id,aggregate_type,aggregate_id,type,payload,updated_at)
  SELECT md5(w.id::text||':pick.wave_ready')::uuid,'PLATFORM',w.warehouse_id,'pick_wave',w.id,'pick.wave_ready',
   jsonb_build_object('waveId',w.id,'waveCode',w.wave_code,'warehouseId',w.warehouse_id,
    'recipientUserId',w.assigned_to_platform_user_id,'orderCount',(
     SELECT count(DISTINCT o.parent_order_id) FROM public.fulfillment_item_lots l
     JOIN public.fulfillment_order_items i ON i.id=l.fulfillment_item_id AND i.tenant_id=l.tenant_id
     JOIN public.fulfillment_orders o ON o.id=i.fulfillment_order_id AND o.tenant_id=i.tenant_id
     WHERE l.pick_wave_id=w.id AND l.warehouse_id=w.warehouse_id
    )),now()
  FROM public.pick_waves w WHERE w.id=wave
  ON CONFLICT (id) DO NOTHING;
 END IF;
END $$;

CREATE FUNCTION orca_pick_native_barcode_allowed(line_id uuid, scanned text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(
  SELECT 1 FROM public.fulfillment_item_lots line
  JOIN public.pick_waves wave ON wave.id=line.pick_wave_id AND wave.warehouse_id=line.warehouse_id
  JOIN public.products own ON own.id=line.product_id AND own.tenant_id=line.tenant_id
  WHERE line.id=$1 AND (own.sku=$2 OR own.barcode=$2)
   AND current_setting('app.actor_scope',true)='PLATFORM'
   AND current_setting('app.orca_action',true)='inventory.update'
   AND public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF'])
   AND line.warehouse_id=nullif(current_setting('app.warehouse',true),'')::uuid
   AND public.orca_warehouse_allowed(line.warehouse_id)
   AND wave.assigned_to_platform_user_id=nullif(current_setting('app.platform_user',true),'')::uuid
   AND NOT EXISTS(
    SELECT 1 FROM public.inventory_stocks s JOIN public.products other ON other.id=s.product_id AND other.tenant_id=s.tenant_id
    WHERE s.warehouse_id=line.warehouse_id AND s.bin_id=line.bin_id AND s.on_hand_qty>0
     AND s.product_id<>line.product_id AND (other.sku=$2 OR other.barcode=$2)
   )
 )
$$;
REVOKE ALL ON FUNCTION orca_pick_native_barcode_allowed(uuid,text) FROM PUBLIC;
DO $$ DECLARE principal text; BEGIN
 FOR principal IN SELECT rolname FROM pg_roles WHERE rolname IN ('app_user','orca_app') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_pick_native_barcode_allowed(uuid,text) TO %I',principal);
 END LOOP;
END $$;

COMMIT;

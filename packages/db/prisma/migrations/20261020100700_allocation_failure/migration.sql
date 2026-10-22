BEGIN;
CREATE FUNCTION orca_allocation_failure(parent_ref uuid,seller uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE parent public.orders;BEGIN
 IF NOT public.orca_allocation_scope(seller,NULL) OR parent_ref::text IS DISTINCT FROM current_setting('app.job_id',true)
 THEN RAISE EXCEPTION 'Scoped failed allocation required' USING ERRCODE='42501'; END IF;
 SELECT * INTO parent FROM public.orders WHERE id=parent_ref AND tenant_id=seller FOR UPDATE;
 IF parent.id IS NULL OR parent.status::text NOT IN ('VALIDATED','BACKORDER') OR parent.hold_reason IS NOT NULL
 OR EXISTS(SELECT 1 FROM public.fulfillment_orders WHERE parent_order_id=parent_ref) THEN RETURN; END IF;
 UPDATE public.orders SET status='MANUAL_REVIEW',hold_reason='ALLOCATION_QUEUE_FAILED',version=version+1,updated_at=now() WHERE id=parent_ref;
 INSERT INTO public.order_status_history(id,tenant_id,order_id,from_status,to_status,actor_scope,system_reference,reason,updated_at)
 VALUES(gen_random_uuid(),seller,parent_ref,parent.status,'MANUAL_REVIEW','SYSTEM',parent_ref::text,'ALLOCATION_QUEUE_FAILED',now());
 INSERT INTO public.operational_exceptions(id,tenant_id,aggregate_type,aggregate_id,reason_code,status,correlation_id,evidence_refs,order_id,updated_at)
 VALUES(md5(parent_ref::text||':allocation-queue-failure')::uuid,seller,'order',parent_ref,'ALLOCATION_QUEUE_FAILED','OPEN',parent_ref::text,jsonb_build_object('orderId',parent_ref,'queue','q.order.allocate'),parent_ref,now()) ON CONFLICT(id) DO NOTHING;
 INSERT INTO public.outbox_events(id,tenant_id,owner_scope,aggregate_type,aggregate_id,type,payload,updated_at)
 VALUES(md5(parent_ref::text||':allocation-queue-failed-event')::uuid,seller,'TENANT','order',parent_ref,'order.manual_review',jsonb_build_object('orderId',parent_ref,'reason','ALLOCATION_QUEUE_FAILED'),now()) ON CONFLICT(id) DO NOTHING;
END $$;
REVOKE ALL ON FUNCTION orca_allocation_failure(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_allocation_failure(uuid,uuid) TO orca_worker_app;
COMMIT;

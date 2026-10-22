BEGIN;
SET LOCAL lock_timeout='5s';

-- Billing-owned boolean gate; neither balances nor ledger rows are exposed to P4.
CREATE OR REPLACE FUNCTION orca_allocation_seller_eligible(seller uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE parent public.orders;terms public.seller_contracts;balance numeric;debt_since timestamptz;
BEGIN
 IF NOT public.orca_allocation_scope(seller,NULL) THEN RETURN false; END IF;
 SELECT * INTO parent FROM public.orders WHERE id::text=current_setting('app.job_id',true) AND tenant_id=seller;
 IF parent.id IS NULL OR parent.status::text NOT IN ('VALIDATED','BACKORDER','ALLOCATED') OR parent.hold_reason IS NOT NULL THEN RETURN false; END IF;
 SELECT c.* INTO terms FROM public.tenants t JOIN public.seller_contracts c ON c.id=t.current_contract_id AND c.tenant_id=t.id
 WHERE t.id=seller AND t.deleted_at IS NULL AND c.effective_from<=current_date
 AND CASE WHEN parent.kind::text='WITHDRAWAL' THEN
   t.status::text IN ('ACTIVE','SUSPENDED') AND t.service_status::text IN ('ACTIVE','SUSPENDED')
   AND c.status::text IN ('CONFIRMED','TERMINATING')
   AND (c.status::text='TERMINATING' OR c.effective_to IS NULL OR c.effective_to>=current_date)
 WHEN parent.status::text='ALLOCATED' THEN
   t.status::text IN ('ACTIVE','SUSPENDED') AND t.service_status::text IN ('ACTIVE','SUSPENDED')
   AND c.status::text IN ('CONFIRMED','TERMINATING')
 ELSE t.status='ACTIVE' AND t.service_status='ACTIVE' AND t.intake_hold_reason IS NULL
   AND c.status::text='CONFIRMED' AND (c.effective_to IS NULL OR c.effective_to>=current_date) END;
 IF terms.id IS NULL THEN RETURN false; END IF;
 -- BR-40: accepted sales work continues; withdrawals still require cleared debt.
 IF parent.status::text='ALLOCATED' AND parent.kind::text='SALES' THEN RETURN true; END IF;
 WITH running AS (SELECT effective_at,id,sum(signed_amount_vnd) OVER(ORDER BY effective_at,id) value
  FROM public.seller_ledger_entries WHERE tenant_id=seller AND account_kind::text='OPERATING' AND effective_at<=now()),
 last_clear AS (SELECT effective_at,id FROM running WHERE value>=0 ORDER BY effective_at DESC,id DESC LIMIT 1)
 SELECT (SELECT coalesce(sum(signed_amount_vnd),0) FROM public.seller_ledger_entries WHERE tenant_id=seller AND account_kind::text='OPERATING' AND effective_at<=now()),
  min(effective_at) FILTER(WHERE value<0 AND (NOT EXISTS(SELECT 1 FROM last_clear) OR (effective_at,id)>(SELECT effective_at,id FROM last_clear)))
 INTO balance,debt_since FROM running;
 RETURN balance>=0 OR (parent.kind::text<>'WITHDRAWAL' AND -balance<=terms.credit_limit_vnd AND debt_since>now()-interval '7 days');
END $$;
CREATE OR REPLACE FUNCTION orca_allocation_events() RETURNS TABLE(id uuid,tenant_id uuid,order_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT e.id,e.tenant_id,o.id FROM public.outbox_events e JOIN public.orders o ON o.tenant_id=e.tenant_id
 WHERE session_user='orca_worker_app' AND current_setting('app.actor_scope',true)='SYSTEM'
 AND current_setting('app.system_job',true)='allocation_relay' AND current_setting('app.orca_action',true)='outbox.read'
 AND nullif(current_setting('app.seller_user',true),'') IS NULL AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND e.status='PENDING' AND e.available_at<=now()
 AND NOT EXISTS(SELECT 1 FROM public.allocation_event_targets sent WHERE sent.event_id=e.id AND sent.order_id=o.id)
 AND ((e.type='order.validated' AND e.aggregate_id=o.id AND o.status='VALIDATED')
 OR (e.type IN ('inventory.move_committed','inventory.return_in_committed') AND o.status='BACKORDER'
   AND EXISTS(SELECT 1 FROM public.order_items i JOIN public.inventory_stocks s ON s.product_id=i.product_id AND s.tenant_id=i.tenant_id
     WHERE i.order_id=o.id AND s.stock_state='SELLABLE' AND s.available_qty>0 AND e.payload->'stockIds' ? s.id::text))
 OR (e.type='inventory.release_committed' AND o.status='ALLOCATED' AND o.hold_reason IS NULL
   AND EXISTS(SELECT 1 FROM public.inventory_reservations r JOIN public.fulfillment_orders f ON f.id=r.fulfillment_order_id AND f.tenant_id=r.tenant_id
    WHERE f.parent_order_id=o.id AND f.status='STOCK_RESERVED' AND r.status='EXPIRED' AND r.assigned_at IS NULL AND r.consumed_qty=0
    AND e.payload->>'operationKey'='ttl:'||r.id::text
    AND NOT EXISTS(SELECT 1 FROM public.inventory_operation_records done WHERE done.tenant_id=r.tenant_id AND done.operation_key='renew:'||r.id::text))))
 ORDER BY o.created_at,o.id,e.created_at,e.id LIMIT 100
$$;
CREATE OR REPLACE FUNCTION orca_allocation_ack(event_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'SYSTEM'
 OR current_setting('app.system_job',true) IS DISTINCT FROM 'allocation_relay' OR current_setting('app.orca_action',true) IS DISTINCT FROM 'outbox.read'
 THEN RAISE EXCEPTION 'Invalid allocation relay' USING ERRCODE='42501'; END IF;
 -- Only acknowledge when every affected parent was enqueued: relay calls this once per full event batch.
 UPDATE public.outbox_events SET status='PUBLISHED',published_at=now(),updated_at=now()
 WHERE id=event_id AND type IN ('order.validated','inventory.move_committed','inventory.return_in_committed','inventory.release_committed') AND status='PENDING';
END $$;
CREATE OR REPLACE FUNCTION orca_allocation_target_sent(event_ref uuid,parent_ref uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'SYSTEM'
 OR current_setting('app.system_job',true) IS DISTINCT FROM 'allocation_relay' OR current_setting('app.orca_action',true) IS DISTINCT FROM 'outbox.read'
 THEN RAISE EXCEPTION 'Invalid target relay context' USING ERRCODE='42501'; END IF;
 INSERT INTO public.allocation_event_targets(event_id,order_id,tenant_id)
 SELECT e.id,o.id,o.tenant_id FROM public.outbox_events e JOIN public.orders o ON o.tenant_id=e.tenant_id
 WHERE e.id=event_ref AND o.id=parent_ref AND e.type IN ('order.validated','inventory.move_committed','inventory.return_in_committed','inventory.release_committed')
 ON CONFLICT DO NOTHING;
END $$;


-- Renewing an existing parcel does not consume another daily capacity slot.
CREATE FUNCTION orca_allocation_recovery_warehouse_eligible(warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT public.orca_allocation_scope(NULL,warehouse) AND EXISTS(SELECT 1 FROM public.warehouses w
 WHERE w.id=warehouse AND w.status='ACTIVE' AND w.deleted_at IS NULL
 AND extract(isodow FROM now() AT TIME ZONE w.time_zone)::integer=ANY(w.working_days)
 AND NOT ((now() AT TIME ZONE w.time_zone)::date::text=ANY(w.closed_dates))
 AND NOT EXISTS(SELECT 1 FROM public.warehouse_blackouts b WHERE b.warehouse_id=w.id AND b.start_at<=now() AND b.end_at>now()))
$$;
REVOKE ALL ON FUNCTION orca_allocation_recovery_warehouse_eligible(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_allocation_recovery_warehouse_eligible(uuid) TO orca_worker_app;

CREATE OR REPLACE FUNCTION orca_allocation_failure(parent_ref uuid,seller uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE parent public.orders;BEGIN
 IF NOT public.orca_allocation_scope(seller,NULL) OR parent_ref::text IS DISTINCT FROM current_setting('app.job_id',true)
 THEN RAISE EXCEPTION 'Scoped failed allocation required' USING ERRCODE='42501'; END IF;
 SELECT * INTO parent FROM public.orders WHERE id=parent_ref AND tenant_id=seller FOR UPDATE;
 IF parent.id IS NULL OR parent.status::text NOT IN ('VALIDATED','BACKORDER','ALLOCATED') OR parent.hold_reason IS NOT NULL
 OR (parent.status::text<>'ALLOCATED' AND EXISTS(SELECT 1 FROM public.fulfillment_orders WHERE parent_order_id=parent_ref))
 OR (parent.status::text='ALLOCATED' AND NOT EXISTS(SELECT 1 FROM public.inventory_reservations r JOIN public.fulfillment_orders f ON f.id=r.fulfillment_order_id AND f.tenant_id=r.tenant_id
 WHERE f.parent_order_id=parent_ref AND f.status='STOCK_RESERVED' AND r.status='EXPIRED' AND r.assigned_at IS NULL AND r.consumed_qty=0
 AND NOT EXISTS(SELECT 1 FROM public.inventory_operation_records done WHERE done.tenant_id=r.tenant_id AND done.operation_key='renew:'||r.id::text))) THEN RETURN; END IF;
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

CREATE FUNCTION orca_allocation_renewal_failure(parent_ref uuid,seller uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE parent public.orders;BEGIN
 IF NOT public.orca_allocation_scope(seller,NULL) OR parent_ref::text IS DISTINCT FROM current_setting('app.job_id',true)
 THEN RAISE EXCEPTION 'Scoped failed allocation required' USING ERRCODE='42501'; END IF;
 SELECT * INTO parent FROM public.orders WHERE id=parent_ref AND tenant_id=seller FOR UPDATE;
 IF parent.id IS NULL OR parent.status::text<>'ALLOCATED' OR parent.hold_reason IS NOT NULL

 OR NOT EXISTS(SELECT 1 FROM public.inventory_reservations r JOIN public.fulfillment_orders f ON f.id=r.fulfillment_order_id AND f.tenant_id=r.tenant_id
 WHERE f.parent_order_id=parent_ref AND f.status='STOCK_RESERVED' AND r.status='EXPIRED' AND r.assigned_at IS NULL AND r.consumed_qty=0
 AND NOT EXISTS(SELECT 1 FROM public.inventory_operation_records done WHERE done.tenant_id=r.tenant_id AND done.operation_key='renew:'||r.id::text)) THEN RETURN; END IF;
 UPDATE public.orders SET status='MANUAL_REVIEW',hold_reason='RESERVATION_RENEWAL_REQUIRED',version=version+1,updated_at=now() WHERE id=parent_ref;
 INSERT INTO public.order_status_history(id,tenant_id,order_id,from_status,to_status,actor_scope,system_reference,reason,updated_at)
 VALUES(gen_random_uuid(),seller,parent_ref,parent.status,'MANUAL_REVIEW','SYSTEM',parent_ref::text,'RESERVATION_RENEWAL_REQUIRED',now());
 INSERT INTO public.operational_exceptions(id,tenant_id,aggregate_type,aggregate_id,reason_code,status,correlation_id,evidence_refs,order_id,updated_at)
 VALUES(md5(parent_ref::text||':reservation-renewal-failure')::uuid,seller,'order',parent_ref,'RESERVATION_RENEWAL_REQUIRED','OPEN',parent_ref::text,jsonb_build_object('orderId',parent_ref,'queue','q.order.allocate'),parent_ref,now()) ON CONFLICT(id) DO NOTHING;
 INSERT INTO public.outbox_events(id,tenant_id,owner_scope,aggregate_type,aggregate_id,type,payload,updated_at)
 VALUES(md5(parent_ref::text||':reservation-renewal-failed-event')::uuid,seller,'TENANT','order',parent_ref,'order.manual_review',jsonb_build_object('orderId',parent_ref,'reason','RESERVATION_RENEWAL_REQUIRED'),now()) ON CONFLICT(id) DO NOTHING;
END $$;
REVOKE ALL ON FUNCTION orca_allocation_renewal_failure(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_allocation_renewal_failure(uuid,uuid) TO orca_worker_app;
COMMIT;

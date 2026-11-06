BEGIN;
SET LOCAL lock_timeout='5s';

-- Retry reservation recovery when newly put-away or released stock becomes sellable.
-- Keep this restricted to the exact order hold raised by the renewal worker.
CREATE OR REPLACE FUNCTION orca_allocation_events() RETURNS TABLE(id uuid,tenant_id uuid,order_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT e.id,e.tenant_id,o.id FROM public.outbox_events e JOIN public.orders o ON o.tenant_id=e.tenant_id
 WHERE session_user='orca_worker_app' AND current_setting('app.actor_scope',true)='SYSTEM'
 AND current_setting('app.system_job',true)='allocation_relay' AND current_setting('app.orca_action',true)='outbox.read'
 AND nullif(current_setting('app.seller_user',true),'') IS NULL AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND e.status='PENDING' AND e.available_at<=now()
 AND NOT EXISTS(SELECT 1 FROM public.allocation_event_targets sent WHERE sent.event_id=e.id AND sent.order_id=o.id)
 AND ((e.type='order.validated' AND e.aggregate_id=o.id AND o.status='VALIDATED')
 OR (e.type IN ('inventory.move_committed','inventory.return_in_committed','inventory.release_committed','inventory.putback_committed') AND o.status='BACKORDER' AND o.hold_reason IS NULL
   AND EXISTS(SELECT 1 FROM public.order_items i JOIN public.inventory_stocks s ON s.product_id=i.product_id AND s.tenant_id=i.tenant_id
     WHERE i.order_id=o.id AND s.stock_state='SELLABLE' AND s.available_qty>0 AND e.payload->'stockIds' ? s.id::text))
 OR (e.type IN ('inventory.move_committed','inventory.return_in_committed','inventory.release_committed','inventory.putback_committed')
   AND o.status='MANUAL_REVIEW' AND o.hold_reason='RESERVATION_RENEWAL_REQUIRED'
   AND EXISTS(SELECT 1 FROM public.inventory_reservations r
     JOIN public.fulfillment_orders f ON f.id=r.fulfillment_order_id AND f.tenant_id=r.tenant_id
     JOIN public.inventory_stocks s ON s.tenant_id=r.tenant_id AND s.warehouse_id=f.warehouse_id AND s.product_id=r.product_id
     WHERE f.parent_order_id=o.id AND f.status='STOCK_RESERVED'
       AND r.status='EXPIRED' AND r.assigned_at IS NULL AND r.consumed_qty=0
       AND s.stock_state='SELLABLE' AND s.available_qty>0
       AND public.orca_stock_pickable(s.id,s.tenant_id,s.warehouse_id)
       AND e.payload->'stockIds' ? s.id::text
       AND NOT EXISTS(SELECT 1 FROM public.inventory_operation_records done
         WHERE done.tenant_id=r.tenant_id AND done.operation_key='renew:'||r.id::text)))
 OR (e.type IN ('inventory.move_committed','inventory.return_in_committed','inventory.release_committed','inventory.putback_committed')
   AND o.status='ALLOCATED' AND o.hold_reason IS NULL
   AND EXISTS(SELECT 1 FROM public.inventory_reservations r
     JOIN public.fulfillment_orders f ON f.id=r.fulfillment_order_id AND f.tenant_id=r.tenant_id
     JOIN public.inventory_stocks s ON s.tenant_id=r.tenant_id AND s.warehouse_id=f.warehouse_id AND s.product_id=r.product_id
     WHERE f.parent_order_id=o.id AND f.status='STOCK_RESERVED'
       AND r.status='EXPIRED' AND r.assigned_at IS NULL AND r.consumed_qty=0
       AND s.stock_state='SELLABLE' AND s.available_qty>0
       AND public.orca_stock_pickable(s.id,s.tenant_id,s.warehouse_id)
       AND e.payload->'stockIds' ? s.id::text
       AND NOT EXISTS(SELECT 1 FROM public.inventory_operation_records done
         WHERE done.tenant_id=r.tenant_id AND done.operation_key='renew:'||r.id::text)))
 OR (e.type='inventory.release_committed' AND o.status='ALLOCATED' AND o.hold_reason IS NULL
   AND EXISTS(SELECT 1 FROM public.inventory_reservations r JOIN public.fulfillment_orders f ON f.id=r.fulfillment_order_id AND f.tenant_id=r.tenant_id
    WHERE f.parent_order_id=o.id AND f.status='STOCK_RESERVED' AND r.status='EXPIRED' AND r.assigned_at IS NULL AND r.consumed_qty=0
    AND e.payload->>'operationKey'='ttl:'||r.id::text
    AND NOT EXISTS(SELECT 1 FROM public.inventory_operation_records done WHERE done.tenant_id=r.tenant_id AND done.operation_key='renew:'||r.id::text))))
 ORDER BY o.created_at,o.id,e.created_at,e.id LIMIT 100
$$;

COMMIT;

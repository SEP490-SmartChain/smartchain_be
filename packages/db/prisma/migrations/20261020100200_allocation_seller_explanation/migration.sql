BEGIN;
CREATE FUNCTION orca_order_allocation(parent uuid) RETURNS TABLE(parcel_id uuid,reason text,rule_version integer,lots jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT f.id,d.decision_reason,d.rule_version,
 coalesce((SELECT jsonb_agg(jsonb_build_object('sku',coalesce(oi.sku_snapshot,p.sku),'lotCode',l.lot_code,'expiresOn',l.expires_on::text,'binCode',b.code,'qty',a.picked_qty+held.remaining) ORDER BY b.code,a.id)
 FROM public.fulfillment_order_items i JOIN public.fulfillment_item_lots a ON a.fulfillment_item_id=i.id AND a.tenant_id=f.tenant_id
 JOIN public.product_lots l ON l.id=a.lot_id AND l.tenant_id=a.tenant_id JOIN public.bin_locations b ON b.id=a.bin_id
 JOIN public.products p ON p.id=i.product_id AND p.tenant_id=i.tenant_id
 JOIN public.order_items oi ON oi.id=i.parent_order_item_id AND oi.tenant_id=i.tenant_id
 CROSS JOIN LATERAL(SELECT coalesce(sum(r.qty-r.consumed_qty),0)::integer remaining FROM public.inventory_reservations r WHERE r.fulfillment_item_lot_id=a.id AND r.tenant_id=a.tenant_id AND r.status IN ('ACTIVE','PICK_ASSIGNED'))held
 WHERE i.fulfillment_order_id=f.id AND a.picked_qty+held.remaining>0),'[]'::jsonb)
 FROM public.fulfillment_orders f JOIN public.orders o ON o.id=f.parent_order_id AND o.tenant_id=f.tenant_id
 LEFT JOIN LATERAL(SELECT decision_reason,rule_version FROM public.dispatch_decisions x WHERE x.fulfillment_order_id=f.id AND x.tenant_id=f.tenant_id AND x.kind='ALLOCATION' ORDER BY decision_version DESC LIMIT 1)d ON true
 WHERE o.id=parent AND o.tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid
 AND current_setting('app.actor_scope',true)='TENANT' AND current_setting('app.orca_action',true)='orders.read'
 AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND public.orca_has_seller_role(ARRAY['SELLER_OWNER','SELLER_STAFF'])
 ORDER BY f.sequence_no
$$;
REVOKE ALL ON FUNCTION orca_order_allocation(uuid) FROM PUBLIC;
-- In-app seller reminder backed by the durable scheduled event, never a client timer.
CREATE FUNCTION orca_order_backorder_reminder(parent uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT current_setting('app.actor_scope',true)='TENANT' AND current_setting('app.orca_action',true)='orders.read'
 AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND public.orca_has_seller_role(ARRAY['SELLER_OWNER','SELLER_STAFF'])
 AND EXISTS(SELECT 1 FROM public.orders o JOIN public.outbox_events e ON e.aggregate_id=o.id AND e.tenant_id=o.tenant_id
 WHERE o.id=parent AND o.tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid AND o.status='BACKORDER'
 AND e.type='order.backorder_reminder' AND e.created_at>=o.backorder_since)
$$;
REVOKE ALL ON FUNCTION orca_order_backorder_reminder(uuid) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN GRANT EXECUTE ON FUNCTION orca_order_backorder_reminder(uuid) TO app_user; END IF; END $$;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN GRANT EXECUTE ON FUNCTION orca_order_allocation(uuid) TO app_user; END IF; END $$;
COMMIT;

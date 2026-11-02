BEGIN;
SET LOCAL lock_timeout='3s';

-- Preserve the outbound source exactly and admit the separately authorized
-- reverse return bound to this worker job. Posting remains invoker/RLS checked.
CREATE OR REPLACE FUNCTION orca_dispatch_freight_source()
RETURNS TABLE(billable_event_id uuid,tenant_id uuid,package_id uuid,amount_vnd numeric,event_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT b.id,p.tenant_id,p.id,b.amount_vnd,b.event_at
 FROM public.packing_records p
 JOIN public.shipments s ON s.packing_record_id=p.id AND s.tenant_id=p.tenant_id
   AND s.warehouse_id=p.warehouse_id AND s.fulfillment_order_id=p.fulfillment_order_id
 JOIN public.billable_events b ON b.tenant_id=p.tenant_id AND b.ref_id=p.id
   AND b.fee_type='FREIGHT' AND b.ref_type='PACKING_RECORD' AND b.component_key='outbound-freight'
 WHERE current_setting('app.orca_action',true)='shipment.update'
   AND public.orca_dispatch_scope(p.tenant_id,p.warehouse_id)
   AND p.id::text=current_setting('app.job_id',true)
   AND s.direction='OUTBOUND' AND s.booking_state='CONFIRMED' AND length(btrim(s.tracking_number))>0
   AND s.dispatch_snapshot->>'sellerFeeVnd' ~ '^(0|[1-9][0-9]{0,19})$'
   AND s.dispatch_snapshot->>'sellerFeeVnd'=s.seller_freight_snapshot_vnd::text
   AND b.amount_vnd=s.seller_freight_snapshot_vnd AND b.unit_price_vnd=b.amount_vnd
   AND b.amount_vnd=trunc(b.amount_vnd) AND b.amount_vnd>=0
   AND b.quantity=1 AND b.unit='PARCEL' AND b.service_tariff_version_id IS NULL
   AND b.freight_tariff_version_id::text=s.dispatch_snapshot->>'freightTariffId'
   AND b.tariff_version_ref=b.freight_tariff_version_id
   AND b.calculation_snapshot=s.rating_snapshot
 UNION ALL
 SELECT b.id,r.tenant_id,r.id,b.amount_vnd,b.event_at
 FROM public.return_orders r
 JOIN public.packing_records p ON p.fulfillment_order_id=r.fulfillment_order_id
   AND p.tenant_id=r.tenant_id AND p.warehouse_id=r.origin_warehouse_id
 JOIN public.shipments s ON s.return_order_id=r.id AND s.packing_record_id=p.id
   AND s.tenant_id=r.tenant_id AND s.warehouse_id=r.origin_warehouse_id
   AND s.fulfillment_order_id=r.fulfillment_order_id
 JOIN public.billable_events b ON b.tenant_id=r.tenant_id AND b.ref_id=r.id
   AND b.fee_type='FREIGHT' AND b.ref_type='RETURN_ORDER' AND b.component_key='return-freight'
 WHERE current_setting('app.orca_action',true)='shipment.update'
   AND public.orca_dispatch_scope(r.tenant_id,r.origin_warehouse_id)
   AND r.id::text=current_setting('app.job_id',true)
   AND r.return_kind='POST_DELIVERY' AND r.authorized_by_platform_user_id IS NOT NULL
   AND r.reverse_parcel IS NOT NULL
   AND s.direction='RETURN' AND s.booking_state='CONFIRMED' AND length(btrim(s.tracking_number))>0
   AND s.booking_ref='orca-r-'||r.id::text AND s.cod_amount_vnd=0
   AND s.dispatch_snapshot->>'sellerFeeVnd' ~ '^(0|[1-9][0-9]{0,19})$'
   AND s.dispatch_snapshot->>'sellerFeeVnd'=s.seller_freight_snapshot_vnd::text
   AND b.amount_vnd=s.seller_freight_snapshot_vnd AND b.unit_price_vnd=b.amount_vnd
   AND b.amount_vnd=trunc(b.amount_vnd) AND b.amount_vnd>=0
   AND b.quantity=1 AND b.unit='PARCEL' AND b.service_tariff_version_id IS NULL
   AND b.freight_tariff_version_id::text=s.dispatch_snapshot->>'freightTariffId'
   AND b.tariff_version_ref=b.freight_tariff_version_id
   AND b.calculation_snapshot=s.rating_snapshot
$$;

COMMIT;

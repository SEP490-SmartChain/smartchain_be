BEGIN;
SET LOCAL lock_timeout='5s';

-- Product decision 2026-11-18: an API-priced parcel (dispatch snapshot v2) is billed at the fee the
-- carrier reports when the waybill is created, not the prebooking quote. The quote stays frozen in
-- seller_freight_snapshot_vnd/dispatch_snapshot as evidence; the reported fee is written once, at
-- confirmation, and is immutable afterwards.
ALTER TABLE shipments ADD COLUMN carrier_charged_fee_vnd numeric(20,0);
ALTER TABLE shipments ADD CONSTRAINT shipment_carrier_charged_fee_positive
 CHECK (carrier_charged_fee_vnd IS NULL OR carrier_charged_fee_vnd > 0);

CREATE FUNCTION orca_shipment_charged_fee_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' AND NEW.carrier_charged_fee_vnd IS NOT NULL THEN
  RAISE EXCEPTION 'Carrier charged fee is recorded only at confirmation' USING ERRCODE='23514';
 END IF;
 IF TG_OP='UPDATE' AND NEW.carrier_charged_fee_vnd IS DISTINCT FROM OLD.carrier_charged_fee_vnd THEN
  IF OLD.carrier_charged_fee_vnd IS NOT NULL THEN
   RAISE EXCEPTION 'Carrier charged fee is immutable' USING ERRCODE='23514';
  END IF;
  IF NEW.booking_state<>'CONFIRMED' OR length(btrim(coalesce(NEW.tracking_number,'')))=0
   OR NEW.dispatch_snapshot->>'version' IS DISTINCT FROM '2' THEN
   RAISE EXCEPTION 'Carrier charged fee requires a confirmed API-priced booking' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_shipment_charged_fee_guard BEFORE INSERT OR UPDATE ON shipments
 FOR EACH ROW EXECUTE FUNCTION orca_shipment_charged_fee_guard();

-- Same source as 20261102011000_reverse_freight_ledger_source; only the billed amount now follows
-- the carrier charged fee when one was recorded.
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
   AND b.amount_vnd=coalesce(s.carrier_charged_fee_vnd,s.seller_freight_snapshot_vnd)
   AND b.unit_price_vnd=b.amount_vnd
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
   AND b.amount_vnd=coalesce(s.carrier_charged_fee_vnd,s.seller_freight_snapshot_vnd)
   AND b.unit_price_vnd=b.amount_vnd
   AND b.amount_vnd=trunc(b.amount_vnd) AND b.amount_vnd>=0
   AND b.quantity=1 AND b.unit='PARCEL' AND b.service_tariff_version_id IS NULL
   AND b.freight_tariff_version_id::text=s.dispatch_snapshot->>'freightTariffId'
   AND b.tariff_version_ref=b.freight_tariff_version_id
   AND b.calculation_snapshot=s.rating_snapshot
$$;

COMMIT;

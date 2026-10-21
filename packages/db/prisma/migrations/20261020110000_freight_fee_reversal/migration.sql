-- SS-1315 / UC-101: a positively confirmed waybill cancellation voids the seller's freight fee once.
-- billable_events is append-only and non-negative, so the void is a separate append-only row. The
-- dispatch worker cannot insert it directly; one SECURITY DEFINER function does, only for a
-- shipment already CANCELLED in the caller's own job. A carrier-side cancellation charge, if any,
-- is a separate fact and is deliberately not guessed here.
BEGIN;

CREATE TABLE "freight_fee_reversals" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "billable_event_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "amount_vnd" DECIMAL(20,0) NOT NULL,
    "reason" TEXT NOT NULL,
    "reversed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "freight_fee_reversals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "freight_fee_reversals_amount_check" CHECK ("amount_vnd" >= 0)
);
CREATE UNIQUE INDEX "freight_fee_reversals_tenant_id_billable_event_id_key" ON "freight_fee_reversals"("tenant_id","billable_event_id");
CREATE INDEX "freight_fee_reversals_tenant_id_reversed_at_idx" ON "freight_fee_reversals"("tenant_id","reversed_at");
ALTER TABLE "freight_fee_reversals" ADD CONSTRAINT "freight_fee_reversals_tenant_id_billable_event_id_fkey"
 FOREIGN KEY ("tenant_id","billable_event_id") REFERENCES "billable_events"("tenant_id","id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "freight_fee_reversals" ADD CONSTRAINT "freight_fee_reversals_tenant_id_shipment_id_fkey"
 FOREIGN KEY ("tenant_id","shipment_id") REFERENCES "shipments"("tenant_id","id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE freight_fee_reversals ENABLE ROW LEVEL SECURITY;
ALTER TABLE freight_fee_reversals FORCE ROW LEVEL SECURITY;
CREATE POLICY freight_fee_reversal_read ON freight_fee_reversals FOR SELECT
 USING(orca_resource_allowed('finance',tenant_id,NULL::uuid,'read'));
CREATE TRIGGER orca_append_only BEFORE UPDATE OR DELETE ON freight_fee_reversals
 FOR EACH ROW EXECUTE FUNCTION orca_append_only();

CREATE FUNCTION orca_dispatch_void_freight(p_shipment_id uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE s public.shipments%ROWTYPE; fee public.billable_events%ROWTYPE; inserted integer;
BEGIN
 SELECT * INTO s FROM public.shipments WHERE id=p_shipment_id;
 IF NOT FOUND OR session_user<>'orca_worker_app'
  OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'SYSTEM'
  OR current_setting('app.system_job',true) IS DISTINCT FROM 'dispatch_booking'
  OR current_setting('app.orca_action',true) IS DISTINCT FROM 'shipment.update'
  OR current_setting('app.job_id',true) IS DISTINCT FROM s.packing_record_id::text
  OR current_setting('app.current_tenant',true) IS DISTINCT FROM s.tenant_id::text
  OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
  OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL
  OR s.booking_state::text<>'CANCELLED' THEN
  RAISE EXCEPTION 'Invalid freight reversal context' USING ERRCODE='42501';
 END IF;
 SELECT * INTO fee FROM public.billable_events
  WHERE tenant_id=s.tenant_id AND fee_type='FREIGHT' AND ref_type='PACKING_RECORD'
   AND ref_id=s.packing_record_id AND component_key='outbound-freight';
 IF NOT FOUND THEN RETURN 'NO_FEE'; END IF;
 INSERT INTO public.freight_fee_reversals(id,tenant_id,billable_event_id,shipment_id,amount_vnd,reason)
  VALUES(gen_random_uuid(),s.tenant_id,fee.id,s.id,fee.amount_vnd,'WAYBILL_CANCELLED')
  ON CONFLICT(tenant_id,billable_event_id) DO NOTHING;
 GET DIAGNOSTICS inserted = ROW_COUNT;
 RETURN CASE WHEN inserted=1 THEN 'VOIDED' ELSE 'ALREADY_VOIDED' END;
END $$;
REVOKE ALL ON FUNCTION orca_dispatch_void_freight(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_dispatch_void_freight(uuid) TO orca_worker_app;

COMMIT;

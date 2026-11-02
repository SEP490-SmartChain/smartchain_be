BEGIN;
SET LOCAL lock_timeout='5s';

-- Read only immutable evidence for the tenant/package bound to the dispatch job.
-- This function grants no arbitrary financial discovery and never reprices a source.
CREATE FUNCTION orca_dispatch_freight_source()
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
$$;
REVOKE ALL ON FUNCTION orca_dispatch_freight_source() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_dispatch_freight_source() TO orca_worker_app;

-- SELECT is limited to this source, including unexpected existing components so
-- replay can detect conflicting historical debits instead of silently charging twice.
CREATE FUNCTION orca_dispatch_freight_ledger_read(seller uuid,source_kind text,source_ref uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT source_kind='BILLABLE_EVENT' AND EXISTS(SELECT 1 FROM public.orca_dispatch_freight_source() s WHERE s.tenant_id=seller AND s.billable_event_id=source_ref)
$$;
CREATE FUNCTION orca_dispatch_freight_ledger_write(entry_id uuid,seller uuid,account_kind text,entry_kind text,amount numeric,source_kind text,source_ref uuid,component text,evidence text,reverses uuid,effective timestamptz,posted timestamptz) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT account_kind='OPERATING' AND entry_kind='FEE' AND source_kind='BILLABLE_EVENT'
 AND component='freight-fee-v1' AND reverses IS NULL AND posted=transaction_timestamp()
 AND EXISTS(SELECT 1 FROM public.orca_dispatch_freight_source() s
   WHERE s.tenant_id=seller AND s.billable_event_id=source_ref AND s.amount_vnd>0
   AND amount=-s.amount_vnd AND evidence=s.package_id::text AND effective=s.event_at
   AND entry_id=md5('dispatch-freight-v1:'||s.billable_event_id::text)::uuid)
$$;
REVOKE ALL ON FUNCTION orca_dispatch_freight_ledger_read(uuid,text,uuid),orca_dispatch_freight_ledger_write(uuid,uuid,text,text,numeric,text,uuid,text,text,uuid,timestamptz,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_dispatch_freight_ledger_read(uuid,text,uuid),orca_dispatch_freight_ledger_write(uuid,uuid,text,text,numeric,text,uuid,text,text,uuid,timestamptz,timestamptz) TO orca_worker_app;
-- Existing API runtime roles must be able to evaluate their unchanged policy
-- branches. Grant only these boolean predicates, never source discovery or posting.
DO $$ DECLARE runtime_role text; BEGIN
 FOREACH runtime_role IN ARRAY ARRAY['app_user','orca_app'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=runtime_role) THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_dispatch_freight_ledger_read(uuid,text,uuid),public.orca_dispatch_freight_ledger_write(uuid,uuid,text,text,numeric,text,uuid,text,text,uuid,timestamptz,timestamptz) TO %I',runtime_role);
  END IF;
 END LOOP;
END $$;

-- Preserve every existing actor/job policy branch, including finance, service
-- billing, payout and commercial restrictions. This is table-local, not finance.*.
DO $$ DECLARE p record; reading text:='public.orca_dispatch_freight_ledger_read(tenant_id,source_type,source_id)';
 writing text:='public.orca_dispatch_freight_ledger_write(id,tenant_id,account_kind::text,entry_type::text,signed_amount_vnd,source_type,source_id,component_key,evidence_ref,reverses_entry_id,effective_at,posted_at)';
BEGIN
 FOR p IN SELECT polname,polcmd,pg_get_expr(polqual,polrelid) q,pg_get_expr(polwithcheck,polrelid) c
  FROM pg_policy WHERE polrelid='public.seller_ledger_entries'::regclass AND polcmd IN ('r','a','*') LOOP
  IF p.polcmd IN ('r','*') THEN
   EXECUTE format('ALTER POLICY %I ON public.seller_ledger_entries USING (CASE WHEN current_setting(''app.system_job'',true)=''dispatch_booking'' THEN %s ELSE (%s) END)',p.polname,reading,coalesce(p.q,'false'));
  END IF;
  IF p.polcmd IN ('a','*') THEN
   EXECUTE format('ALTER POLICY %I ON public.seller_ledger_entries WITH CHECK (CASE WHEN current_setting(''app.system_job'',true)=''dispatch_booking'' THEN %s ELSE (%s) END)',p.polname,writing,coalesce(p.c,p.q,'false'));
  END IF;
 END LOOP;
END $$;

-- Invoker mode is intentional: INSERT/SELECT pass normal forced RLS and every
-- append-only/source trigger. No amount, seller or package can be passed in.
CREATE FUNCTION orca_dispatch_post_freight()
RETURNS TABLE(billable_event_id uuid,ledger_entry_id uuid,amount_vnd text,posted boolean)
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE source record; prior public.seller_ledger_entries; existing integer; entry_ref uuid;
BEGIN
 IF current_setting('app.orca_action',true) IS DISTINCT FROM 'shipment.update'
 OR public.orca_dispatch_scope(nullif(current_setting('app.current_tenant',true),'')::uuid,NULL::uuid) IS NOT TRUE THEN
  RAISE EXCEPTION 'Scoped packed dispatch worker required' USING ERRCODE='42501';
 END IF;
 SELECT count(*) INTO existing FROM public.orca_dispatch_freight_source();
 IF existing<>1 THEN RAISE EXCEPTION 'One matching immutable confirmed freight source required' USING ERRCODE='23514'; END IF;
 SELECT * INTO source FROM public.orca_dispatch_freight_source();
 PERFORM pg_advisory_xact_lock(hashtextextended('seller-finance:'||source.tenant_id::text,0));
 SELECT count(*) INTO existing FROM public.seller_ledger_entries e WHERE e.tenant_id=source.tenant_id AND e.source_type='BILLABLE_EVENT' AND e.source_id=source.billable_event_id;
 IF existing>1 THEN RAISE EXCEPTION 'Conflicting freight ledger effects' USING ERRCODE='23514'; END IF;
 entry_ref:=md5('dispatch-freight-v1:'||source.billable_event_id::text)::uuid;
 IF existing=1 THEN
  SELECT * INTO prior FROM public.seller_ledger_entries e WHERE e.tenant_id=source.tenant_id AND e.source_type='BILLABLE_EVENT' AND e.source_id=source.billable_event_id;
  IF source.amount_vnd=0 OR prior.id IS DISTINCT FROM entry_ref OR prior.account_kind IS DISTINCT FROM 'OPERATING'::public."LedgerAccountKind" OR prior.entry_type IS DISTINCT FROM 'FEE'::public."LedgerEntryType"
   OR prior.signed_amount_vnd IS DISTINCT FROM -source.amount_vnd OR prior.component_key IS DISTINCT FROM 'freight-fee-v1'
   OR prior.evidence_ref IS DISTINCT FROM source.package_id::text OR prior.reverses_entry_id IS NOT NULL OR prior.effective_at IS DISTINCT FROM source.event_at THEN
   RAISE EXCEPTION 'Conflicting freight ledger source or amount' USING ERRCODE='23514';
  END IF;
  RETURN QUERY SELECT source.billable_event_id,prior.id,trim_scale(source.amount_vnd)::text,false; RETURN;
 END IF;
 IF source.amount_vnd=0 THEN RETURN QUERY SELECT source.billable_event_id,NULL::uuid,'0'::text,false; RETURN; END IF;
 INSERT INTO public.seller_ledger_entries(id,tenant_id,account_kind,entry_type,signed_amount_vnd,source_type,source_id,component_key,effective_at,posted_at,evidence_ref)
 VALUES(entry_ref,source.tenant_id,'OPERATING','FEE',-source.amount_vnd,'BILLABLE_EVENT',source.billable_event_id,'freight-fee-v1',source.event_at,transaction_timestamp(),source.package_id::text);
 RETURN QUERY SELECT source.billable_event_id,entry_ref,trim_scale(source.amount_vnd)::text,true;
END $$;
REVOKE ALL ON FUNCTION orca_dispatch_post_freight() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_dispatch_post_freight() TO orca_worker_app;
COMMIT;

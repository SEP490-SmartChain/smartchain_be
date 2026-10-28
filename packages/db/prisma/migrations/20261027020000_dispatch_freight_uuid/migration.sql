BEGIN;
SET LOCAL lock_timeout='5s';

-- RFC 9562 UUID v8: retain deterministic hash payload with explicit version/variant.
-- Existing posted hash IDs remain immutable and replayable; only new effects use this ID.
CREATE FUNCTION public.orca_dispatch_freight_entry_id(source_id uuid) RETURNS uuid
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,public AS $$
 SELECT overlay(overlay(md5('dispatch-freight-v1:'||source_id::text) placing '8' from 13 for 1) placing '8' from 17 for 1)::uuid
$$;
REVOKE ALL ON FUNCTION public.orca_dispatch_freight_entry_id(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.orca_dispatch_freight_entry_id(uuid) TO orca_worker_app;

CREATE OR REPLACE FUNCTION orca_dispatch_freight_ledger_write(entry_id uuid,seller uuid,account_kind text,entry_kind text,amount numeric,source_kind text,source_ref uuid,component text,evidence text,reverses uuid,effective timestamptz,posted timestamptz) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT account_kind='OPERATING' AND entry_kind='FEE' AND source_kind='BILLABLE_EVENT'
 AND component='freight-fee-v1' AND reverses IS NULL AND posted=transaction_timestamp()
 AND EXISTS(SELECT 1 FROM public.orca_dispatch_freight_source() s
   WHERE s.tenant_id=seller AND s.billable_event_id=source_ref AND s.amount_vnd>0
   AND amount=-s.amount_vnd AND evidence=s.package_id::text AND effective=s.event_at
   AND entry_id=public.orca_dispatch_freight_entry_id(s.billable_event_id))
$$;

CREATE OR REPLACE FUNCTION orca_dispatch_post_freight()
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
 entry_ref:=public.orca_dispatch_freight_entry_id(source.billable_event_id);
 IF existing=1 THEN
  SELECT * INTO prior FROM public.seller_ledger_entries e WHERE e.tenant_id=source.tenant_id AND e.source_type='BILLABLE_EVENT' AND e.source_id=source.billable_event_id;
  IF source.amount_vnd=0 OR prior.id NOT IN (entry_ref,md5('dispatch-freight-v1:'||source.billable_event_id::text)::uuid) OR prior.account_kind IS DISTINCT FROM 'OPERATING'::public."LedgerAccountKind" OR prior.entry_type IS DISTINCT FROM 'FEE'::public."LedgerEntryType"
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

COMMIT;

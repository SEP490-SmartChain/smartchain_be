BEGIN;
CREATE TABLE reconciliation_due_notices (
 batch_id uuid NOT NULL REFERENCES reconciliation_batches(id) ON DELETE RESTRICT,
 week_key date NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(batch_id,week_key)
);
ALTER TABLE reconciliation_due_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE reconciliation_due_notices FORCE ROW LEVEL SECURITY;
CREATE TRIGGER orca_append_only BEFORE UPDATE OR DELETE ON reconciliation_due_notices FOR EACH ROW EXECUTE FUNCTION orca_append_only();

CREATE FUNCTION orca_recon_notify_due() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE local_now timestamp:=now() AT TIME ZONE 'Asia/Ho_Chi_Minh'; n integer;
BEGIN
 IF NOT public.orca_recon_worker() THEN RAISE EXCEPTION 'Invalid settlement worker context' USING ERRCODE='42501'; END IF;
 IF extract(isodow FROM local_now)<>7 OR extract(hour FROM local_now)<18 THEN RETURN 0; END IF;
 WITH due AS (
  INSERT INTO public.reconciliation_due_notices(batch_id,week_key)
  SELECT b.id,(local_now::date+1) FROM public.reconciliation_batches b
  WHERE b.status='PROCESSING' OR (b.status='COMPLETED' AND EXISTS(SELECT 1 FROM public.reconciliation_records r
   WHERE r.batch_id=b.id AND r.match_status IN ('NOT_FOUND','AMBIGUOUS','INVALID')))
  ON CONFLICT DO NOTHING RETURNING batch_id
 )
 INSERT INTO public.outbox_events(id,owner_scope,aggregate_type,aggregate_id,type,schema_version,payload,updated_at)
 SELECT gen_random_uuid(),'PLATFORM','reconciliation_batch',batch_id,'reconciliation.batch_due',1,
  jsonb_build_object('version','1.0','batchId',batch_id,'dueForWeek',(local_now::date+1)::text,'audience','ORCA_ACCOUNTANT'),now() FROM due;
 GET DIAGNOSTICS n=ROW_COUNT;
 RETURN n;
END $$;
REVOKE ALL ON FUNCTION orca_recon_notify_due() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_recon_notify_due() TO orca_worker_app;

CREATE FUNCTION orca_recon_cod_aging(p_days integer,p_limit integer,p_after text)
RETURNS TABLE(carrier_code text,tenant_id uuid,shipment_count integer,cod_vnd text,oldest_delivered_at timestamptz,cursor text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT public.orca_recon_accountant() OR current_setting('app.orca_action',true) IS DISTINCT FROM 'reconciliation.read'
  OR p_days NOT BETWEEN 1 AND 365 OR p_limit NOT BETWEEN 1 AND 201 THEN
  RAISE EXCEPTION 'Invalid settlement report context' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT c.code::text,s.tenant_id,count(*)::integer,sum(s.cod_amount_vnd)::text,min(s.delivered_at),c.code||':'||s.tenant_id::text
 FROM public.shipments s JOIN public.carriers c ON c.id=s.carrier_id
 WHERE s.direction='OUTBOUND' AND s.status='DELIVERED' AND s.cod_amount_vnd>0 AND s.delivered_at<now()-make_interval(days=>p_days)
  AND NOT EXISTS(SELECT 1 FROM public.reconciliation_postings p WHERE p.shipment_id=s.id AND p.effect_kind='COD_CREDIT' AND p.effect_version=1)
  AND (p_after IS NULL OR c.code||':'||s.tenant_id::text>p_after)
 GROUP BY c.code,s.tenant_id ORDER BY c.code,s.tenant_id LIMIT p_limit;
END $$;
CREATE INDEX recon_cod_aging_idx ON shipments(delivered_at,carrier_id,tenant_id)
 WHERE status='DELIVERED' AND cod_amount_vnd>0 AND direction='OUTBOUND';

CREATE FUNCTION orca_recon_remittances(p_batch uuid)
RETURNS TABLE(id uuid,bank_reference text,amount_vnd text,received_at timestamptz,evidence_ref text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT public.orca_recon_accountant() OR current_setting('app.orca_action',true) IS DISTINCT FROM 'reconciliation.read' THEN
  RAISE EXCEPTION 'Invalid settlement review context' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT r.id,r.bank_reference,r.amount_vnd::text,r.received_at,r.evidence_ref
 FROM public.reconciliation_batch_remittances r WHERE r.batch_id=p_batch ORDER BY r.created_at,r.id LIMIT 200;
END $$;

-- Internal recovery evidence never changes the seller ledger.
CREATE TABLE carrier_freight_recoveries (
 dispute_id uuid PRIMARY KEY REFERENCES carrier_disputes(id) ON DELETE RESTRICT,
 amount_vnd numeric(20,0) NOT NULL CHECK(amount_vnd>0), created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE carrier_freight_recoveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE carrier_freight_recoveries FORCE ROW LEVEL SECURITY;
CREATE TRIGGER orca_append_only BEFORE UPDATE OR DELETE ON carrier_freight_recoveries FOR EACH ROW EXECUTE FUNCTION orca_append_only();
CREATE FUNCTION orca_recon_track_freight_recovery() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF OLD.status<>'RESOLVED' AND NEW.status='RESOLVED' AND NEW.resolved_amount_vnd>0
  AND EXISTS(SELECT 1 FROM public.carrier_dispute_records d JOIN public.reconciliation_records r ON r.id=d.record_id
   WHERE d.dispute_id=NEW.id AND r.fee_difference<>0)
  AND NOT EXISTS(SELECT 1 FROM public.carrier_dispute_records d JOIN public.reconciliation_records r ON r.id=d.record_id
   WHERE d.dispute_id=NEW.id AND r.discrepancy_types && ARRAY['COD_MISMATCH','COLLECTION_REMITTANCE_MISMATCH']) THEN
  INSERT INTO public.carrier_freight_recoveries(dispute_id,amount_vnd) VALUES(NEW.id,NEW.resolved_amount_vnd);
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION orca_recon_track_freight_recovery() FROM PUBLIC;
CREATE TRIGGER recon_track_freight_recovery AFTER UPDATE ON carrier_disputes FOR EACH ROW EXECUTE FUNCTION orca_recon_track_freight_recovery();
DO $$ DECLARE f text; r text; BEGIN
 FOREACH f IN ARRAY ARRAY['orca_recon_cod_aging(integer,integer,text)','orca_recon_remittances(uuid)'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
  FOREACH r IN ARRAY ARRAY['app_user','orca_app'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I',f,r); END IF;
  END LOOP;
 END LOOP;
END $$;
COMMIT;

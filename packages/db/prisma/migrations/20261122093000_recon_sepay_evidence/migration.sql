BEGIN;
ALTER TABLE reconciliation_batch_remittances DROP CONSTRAINT reconciliation_batch_remittances_bank_source_namespace_check;
ALTER TABLE reconciliation_batch_remittances ADD COLUMN payment_notification_id uuid UNIQUE REFERENCES payment_notifications(id) ON DELETE RESTRICT;
ALTER TABLE reconciliation_batch_remittances ADD CONSTRAINT recon_remittance_source_check CHECK(
 (bank_source_namespace='ORCA_MANUAL_BANK' AND payment_notification_id IS NULL)
 OR (bank_source_namespace='SEPAY' AND payment_notification_id IS NOT NULL AND bank_reference=payment_notification_id::text));
CREATE FUNCTION orca_recon_link_sepay(p_batch uuid,p_notification uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE n public.payment_notifications; old public.reconciliation_batch_remittances; amount numeric;
BEGIN
 IF NOT public.orca_recon_accountant() OR current_setting('app.orca_action',true) IS DISTINCT FROM 'reconciliation.update' THEN
  RAISE EXCEPTION 'Invalid settlement review context' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public.reconciliation_batches WHERE id=p_batch FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'BATCH_NOT_FOUND' USING ERRCODE='P0002'; END IF;
 SELECT * INTO n FROM public.payment_notifications WHERE id=p_notification FOR UPDATE;
 IF NOT FOUND OR n.provider<>'SEPAY' OR NOT n.authenticated OR n.environment<>'PRODUCTION'
  OR n.processing_state<>'VERIFIED' OR n.payment_transaction_id IS NOT NULL
  OR coalesce(n.masked_payload->>'amountVnd','') !~ '^[1-9][0-9]{0,17}$' THEN
  RAISE EXCEPTION 'REMITTANCE_INVALID' USING ERRCODE='23514'; END IF;
 SELECT * INTO old FROM public.reconciliation_batch_remittances WHERE payment_notification_id=n.id;
 IF FOUND THEN
  IF old.batch_id=p_batch THEN RETURN jsonb_build_object('id',old.id,'isReplay',true); END IF;
  RAISE EXCEPTION 'REMITTANCE_REFERENCE_CONFLICT' USING ERRCODE='23505';
 END IF;
 amount:=(n.masked_payload->>'amountVnd')::numeric;
 INSERT INTO public.reconciliation_batch_remittances(batch_id,bank_source_namespace,bank_reference,amount_vnd,received_at,evidence_ref,verified_by_platform_user_id,payment_notification_id)
 VALUES(p_batch,'SEPAY',n.id::text,amount,n.received_at,'sepay-notification:'||n.id,nullif(current_setting('app.platform_user',true),'')::uuid,n.id) RETURNING * INTO old;
 INSERT INTO public.outbox_events(id,owner_scope,aggregate_type,aggregate_id,type,schema_version,payload,updated_at)
 VALUES(gen_random_uuid(),'PLATFORM','reconciliation_batch',p_batch,'reconciliation.remittance_verified',1,
  jsonb_build_object('version','1.0','batchId',p_batch,'remittanceId',old.id,'actorId',old.verified_by_platform_user_id),now());
 RETURN jsonb_build_object('id',old.id,'isReplay',false);
END $$;
-- A carrier receipt cannot later be matched to a seller invoice by webhook replay or manual match.
CREATE FUNCTION orca_recon_sepay_consumption_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.payment_transaction_id IS DISTINCT FROM OLD.payment_transaction_id AND EXISTS(
  SELECT 1 FROM public.reconciliation_batch_remittances WHERE payment_notification_id=NEW.id) THEN
  RAISE EXCEPTION 'PAYMENT_EVIDENCE_ALREADY_POSTED' USING ERRCODE='23505'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER recon_sepay_consumption_guard BEFORE UPDATE ON payment_notifications FOR EACH ROW EXECUTE FUNCTION orca_recon_sepay_consumption_guard();
REVOKE ALL ON FUNCTION orca_recon_sepay_consumption_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION orca_recon_link_sepay(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_recon_link_sepay(uuid,uuid) TO app_user;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='orca_app') THEN
 GRANT EXECUTE ON FUNCTION orca_recon_link_sepay(uuid,uuid) TO orca_app; END IF; END $$;
CREATE OR REPLACE FUNCTION orca_sepay_unmatched(p_limit integer, p_before timestamptz)
RETURNS TABLE(id uuid, environment text, external_ref text, amount_vnd text, content text, code text,
 gateway text, transaction_date text, received_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT public.orca_sepay_accountant_context()
  OR current_setting('app.orca_action',true) IS DISTINCT FROM 'finance.read'
  OR p_limit IS NULL OR p_limit<1 OR p_limit>100 THEN
  RAISE EXCEPTION 'Invalid unmatched payment context' USING ERRCODE='42501';
 END IF;
 RETURN QUERY
  SELECT n.id,n.environment::text,n.external_notification_ref,n.masked_payload->>'amountVnd',
   n.masked_payload->>'content',n.masked_payload->>'code',n.masked_payload->>'gateway',
   n.masked_payload->>'transactionDate',n.received_at
  FROM public.payment_notifications n
  WHERE n.provider='SEPAY' AND n.authenticated AND n.processing_state='VERIFIED'
   AND n.payment_transaction_id IS NULL AND NOT EXISTS(SELECT 1 FROM public.reconciliation_batch_remittances r WHERE r.payment_notification_id=n.id) AND (p_before IS NULL OR n.received_at<p_before)
  ORDER BY n.received_at DESC, n.id DESC
  LIMIT p_limit;
END $$;


COMMIT;

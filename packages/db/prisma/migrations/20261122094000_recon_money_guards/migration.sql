BEGIN;
-- Enforce funding even for a caller using a lower-level financial insert path.
CREATE FUNCTION orca_recon_funding_commit_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE batch uuid; gross numeric; net numeric;
BEGIN
 IF NEW.effect_kind<>'COD_CREDIT' OR NEW.effect_version<>1 THEN RETURN NEW; END IF;
 SELECT batch_id INTO batch FROM public.reconciliation_records WHERE id=NEW.reconciliation_record_id;
 PERFORM 1 FROM public.reconciliation_batches WHERE id=batch FOR UPDATE;
 PERFORM 1 FROM public.shipments WHERE id=NEW.shipment_id FOR UPDATE;
 -- ON CONFLICT replay must not spend funding a second time.
 IF EXISTS(SELECT 1 FROM public.reconciliation_postings WHERE shipment_id=NEW.shipment_id AND effect_kind='COD_CREDIT' AND effect_version=1) THEN RETURN NEW; END IF;
 SELECT amount_vnd INTO gross FROM public.carrier_cod_resolutions WHERE record_id=NEW.reconciliation_record_id;
 net:=greatest(coalesce(gross,NEW.amount_vnd)-NEW.withheld_freight_vnd,0);
 PERFORM public.orca_recon_require_funding(batch,net);
 UPDATE public.reconciliation_batches SET verified_remittance_used_vnd=verified_remittance_used_vnd+net WHERE id=batch;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION orca_recon_funding_commit_guard() FROM PUBLIC;
CREATE TRIGGER recon_funding_commit_guard BEFORE INSERT ON reconciliation_postings
 FOR EACH ROW EXECUTE FUNCTION orca_recon_funding_commit_guard();

CREATE FUNCTION orca_recon_budget_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.verified_remittance_used_vnd IS DISTINCT FROM OLD.verified_remittance_used_vnd AND pg_trigger_depth()<2 THEN
  RAISE EXCEPTION 'Remittance usage can only change with a posting' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER recon_budget_guard BEFORE UPDATE ON reconciliation_batches FOR EACH ROW EXECUTE FUNCTION orca_recon_budget_guard();

CREATE FUNCTION orca_recon_adjust_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.source_type='CARRIER_DISPUTE' AND NOT EXISTS(
  SELECT 1 FROM public.carrier_cod_resolutions c JOIN public.reconciliation_records r ON r.id=c.record_id
  JOIN public.reconciliation_postings p ON p.reconciliation_record_id=r.id AND p.tenant_id=r.tenant_id
  WHERE c.record_id=NEW.source_id AND r.tenant_id=NEW.tenant_id AND NEW.account_kind='OPERATING'
   AND NEW.entry_type='ADJUST' AND NEW.component_key='COD_RESOLUTION' AND NEW.signed_amount_vnd=c.amount_vnd-r.expected_cod_amount
   AND NEW.evidence_ref='dispute:'||c.dispute_id AND p.effect_kind='COD_CREDIT' AND p.effect_version=1) THEN
  RAISE EXCEPTION 'COD adjustment requires funded resolution evidence' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION orca_recon_adjust_guard() FROM PUBLIC;
CREATE TRIGGER recon_adjust_guard BEFORE INSERT ON seller_ledger_entries FOR EACH ROW EXECUTE FUNCTION orca_recon_adjust_guard();

CREATE FUNCTION orca_weekly_transfer_window_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE p public.payout_statements;
BEGIN
 IF NEW.transfer_kind<>'WEEKLY' THEN RETURN NEW; END IF;
 SELECT * INTO p FROM public.payout_statements WHERE id=NEW.statement_id;
 IF p.cutoff_at IS NULL THEN RETURN NEW; END IF;
 IF NEW.status='CONFIRMED' THEN
  IF p.approved_at IS NULL OR NEW.confirmed_at IS NULL OR NEW.confirmed_at<p.approved_at
   OR NEW.confirmed_at<p.review_deadline_at OR NEW.confirmed_at>=p.cutoff_at+interval '7 days' OR NEW.confirmed_at>now() THEN
   RAISE EXCEPTION 'PAYOUT_TRANSFER_INVALID' USING ERRCODE='23514'; END IF;
  NEW.is_late:=(NEW.confirmed_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date<>(p.review_deadline_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION orca_weekly_transfer_window_guard() FROM PUBLIC;
CREATE TRIGGER weekly_transfer_window_guard BEFORE INSERT OR UPDATE ON payout_transfers FOR EACH ROW EXECUTE FUNCTION orca_weekly_transfer_window_guard();
COMMIT;

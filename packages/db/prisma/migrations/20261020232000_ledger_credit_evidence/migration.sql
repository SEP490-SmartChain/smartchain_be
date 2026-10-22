-- SS-1012: approved read model for scoped credit workers; no caller-authored amount.
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE FUNCTION orca_ledger_credit_source(seller uuid,kind text,source uuid)
RETURNS TABLE(account_kind "LedgerAccountKind",entry_type "LedgerEntryType",amount_vnd numeric,source_type text,component_key text,effective_at timestamptz,evidence_ref text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT public.orca_payout_worker_scope(seller) OR current_setting('app.system_job',true) IS DISTINCT FROM 'ledger_credit'
  OR current_setting('app.job_id',true) IS DISTINCT FROM source::text THEN
  RAISE EXCEPTION 'Exact scoped credit source required' USING ERRCODE='42501'; END IF;
 IF kind='RECONCILIATION_POSTING' THEN
  RETURN QUERY SELECT 'OPERATING'::public."LedgerAccountKind",'COD_CREDIT'::public."LedgerEntryType",p.amount_vnd,
   'RECONCILIATION_POSTING'::text,'COD'::text,r.verified_at,p.reconciliation_record_id::text
   FROM public.reconciliation_postings p JOIN public.reconciliation_records r ON r.id=p.reconciliation_record_id AND r.tenant_id=p.tenant_id
   JOIN public.shipments s ON s.id=p.shipment_id AND s.tenant_id=p.tenant_id JOIN public.reconciliation_batches b ON b.id=r.batch_id
   WHERE p.id=source AND p.tenant_id=seller AND p.effect_kind='COD_CREDIT' AND p.effect_version=1 AND p.reverses_posting_id IS NULL
   AND p.amount_vnd>0 AND p.amount_vnd=trunc(p.amount_vnd) AND r.verified_at IS NOT NULL
   AND r.shipment_id=s.id AND b.carrier_id=s.carrier_id AND r.match_status IN ('AUTO_MATCHED','MANUALLY_MATCHED')
   AND r.actual_remitted_cod_amount IS NOT NULL AND p.remittance_basis::text=r.remittance_basis
   AND p.withheld_freight_vnd=coalesce(r.withheld_purchase_fee_vnd,0)
   AND p.amount_vnd=r.actual_remitted_cod_amount+CASE WHEN p.remittance_basis='NET_OF_FREIGHT' THEN p.withheld_freight_vnd ELSE 0 END;
 ELSIF kind='APPROVED_CLAIM' THEN
  RETURN QUERY SELECT 'OPERATING'::public."LedgerAccountKind",'CLAIM_CREDIT'::public."LedgerEntryType",c.approved_amount_vnd,
   'APPROVED_CLAIM'::text,'CLAIM'::text,c.updated_at,c.evidence_key
   FROM public.claims c WHERE c.id=source AND c.tenant_id=seller AND c.status IN ('APPROVED','CREDITED')
   AND c.responsibility IN ('ORCA_WAREHOUSE','CARRIER') AND c.approved_by_platform_user_id IS NOT NULL
   AND c.approved_amount_vnd>0 AND c.approved_amount_vnd<=least(c.affected_qty*c.declared_cost_snapshot_vnd,c.contract_cap_snapshot_vnd)
   AND length(c.evidence_key)>0 AND (c.status='APPROVED' OR EXISTS(SELECT 1 FROM public.seller_ledger_entries e
    WHERE e.tenant_id=seller AND e.source_type='APPROVED_CLAIM' AND e.source_id=source AND e.entry_type='CLAIM_CREDIT' AND e.component_key='CLAIM'));
 ELSIF kind='PAYMENT_TRANSACTION' THEN
  RETURN QUERY SELECT q.account_kind,'PAYMENT'::public."LedgerEntryType",q.amount,
   CASE WHEN p.provider='BANK' THEN 'BANK_RECEIPT' ELSE 'ONLINE_RECEIPT' END,'RECEIPT'::text,p.verified_at,p.evidence_key
   FROM public.payment_transactions p CROSS JOIN LATERAL (
    SELECT coalesce(sum(a.amount_vnd),0) AS deposit FROM public.payment_allocations a JOIN public.payment_obligations o ON o.id=a.payment_obligation_id AND o.tenant_id=a.tenant_id
    WHERE a.payment_transaction_id=p.id AND a.tenant_id=p.tenant_id AND o.purpose='DEPOSIT'
   ) allocated CROSS JOIN LATERAL (VALUES ('DEPOSIT'::public."LedgerAccountKind",allocated.deposit),('OPERATING'::public."LedgerAccountKind",p.amount_vnd-allocated.deposit)) q(account_kind,amount)
   WHERE p.id=source AND p.tenant_id=seller AND p.status='VERIFIED' AND p.currency='VND' AND p.provider IN ('BANK','SEPAY')
   AND p.verified_at IS NOT NULL AND length(p.evidence_key)>0 AND q.amount>0;
 END IF;
END $$;
REVOKE ALL ON FUNCTION orca_ledger_credit_source(uuid,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_ledger_credit_source(uuid,text,uuid) TO orca_worker_app;

CREATE FUNCTION orca_scoped_ledger_credit_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE job text:=current_setting('app.system_job',true); kind text;
BEGIN
 IF job IN ('billing_payout','billing_payout_review') THEN RAISE EXCEPTION 'Statement worker cannot post money' USING ERRCODE='42501'; END IF;
 IF job='ledger_credit' THEN
  kind:=CASE NEW.source_type WHEN 'RECONCILIATION_POSTING' THEN 'RECONCILIATION_POSTING' WHEN 'APPROVED_CLAIM' THEN 'APPROVED_CLAIM'
   WHEN 'BANK_RECEIPT' THEN 'PAYMENT_TRANSACTION' WHEN 'ONLINE_RECEIPT' THEN 'PAYMENT_TRANSACTION' END;
  IF NOT EXISTS(SELECT 1 FROM public.orca_ledger_credit_source(NEW.tenant_id,kind,NEW.source_id) e
   WHERE e.account_kind=NEW.account_kind AND e.entry_type=NEW.entry_type AND e.amount_vnd=NEW.signed_amount_vnd
   AND e.source_type=NEW.source_type AND e.component_key=NEW.component_key AND e.evidence_ref=NEW.evidence_ref) THEN
   RAISE EXCEPTION 'Ledger credit does not match approved evidence' USING ERRCODE='23514'; END IF;
 END IF;
 IF NEW.entry_type='PAYOUT' AND NEW.source_type='PAYOUT_TRANSFER' AND NOT EXISTS(
  SELECT 1 FROM public.payout_transfers p WHERE p.id=NEW.source_id AND p.tenant_id=NEW.tenant_id
   AND p.status='CONFIRMED' AND NEW.account_kind='OPERATING' AND NEW.component_key='WEEKLY' AND NEW.signed_amount_vnd=-p.amount_vnd) THEN
  RAISE EXCEPTION 'Payout debit requires confirmed matching transfer' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION orca_scoped_ledger_credit_guard() FROM PUBLIC;
CREATE TRIGGER scoped_ledger_credit_guard BEFORE INSERT ON seller_ledger_entries FOR EACH ROW EXECUTE FUNCTION orca_scoped_ledger_credit_guard();

CREATE FUNCTION orca_approved_claim_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.status IN ('APPROVED','CREDITED') AND (TG_OP='DELETE' OR
  (to_jsonb(NEW)-ARRAY['status','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','updated_at']) OR
  NOT (OLD.status='APPROVED' AND NEW.status='CREDITED')) THEN RAISE EXCEPTION 'Approved claim requires an explicit correction' USING ERRCODE='23514'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
CREATE TRIGGER approved_claim_frozen BEFORE UPDATE OR DELETE ON claims FOR EACH ROW EXECUTE FUNCTION orca_approved_claim_frozen();

-- Marker and immutable credit form one financial effect, without granting a
-- credit worker permission to approve claims or edit their reviewed amounts.
CREATE FUNCTION orca_claim_credit_committed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.entry_type='CLAIM_CREDIT' AND NEW.source_type='APPROVED_CLAIM' THEN
  UPDATE public.claims c SET status='CREDITED',updated_at=NEW.posted_at
  WHERE c.id=NEW.source_id AND c.tenant_id=NEW.tenant_id AND c.status='APPROVED'
   AND NEW.account_kind='OPERATING' AND NEW.component_key='CLAIM' AND c.approved_amount_vnd=NEW.signed_amount_vnd
   AND c.responsibility IN ('ORCA_WAREHOUSE','CARRIER') AND c.approved_by_platform_user_id IS NOT NULL
   AND c.evidence_key=NEW.evidence_ref AND c.approved_amount_vnd<=least(c.affected_qty*c.declared_cost_snapshot_vnd,c.contract_cap_snapshot_vnd);
  IF NOT FOUND THEN RAISE EXCEPTION 'Claim credit must match a newly approved claim' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION orca_claim_credit_committed() FROM PUBLIC;
CREATE TRIGGER claim_credit_committed AFTER INSERT ON seller_ledger_entries FOR EACH ROW EXECUTE FUNCTION orca_claim_credit_committed();
COMMIT;

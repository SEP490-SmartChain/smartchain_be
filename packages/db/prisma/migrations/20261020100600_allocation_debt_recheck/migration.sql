BEGIN;
-- Billing-owned boolean gate; neither balances nor ledger rows are exposed to P4.
CREATE OR REPLACE FUNCTION orca_allocation_seller_eligible(seller uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE parent public.orders;terms public.seller_contracts;balance numeric;debt_since timestamptz;
BEGIN
 IF NOT public.orca_allocation_scope(seller,NULL) THEN RETURN false; END IF;
 SELECT * INTO parent FROM public.orders WHERE id::text=current_setting('app.job_id',true) AND tenant_id=seller;
 IF parent.id IS NULL OR parent.status::text NOT IN ('VALIDATED','BACKORDER') OR parent.hold_reason IS NOT NULL THEN RETURN false; END IF;
 SELECT c.* INTO terms FROM public.tenants t JOIN public.seller_contracts c ON c.id=t.current_contract_id AND c.tenant_id=t.id
 WHERE t.id=seller AND t.status='ACTIVE' AND t.deleted_at IS NULL AND t.service_status='ACTIVE'
 AND t.intake_hold_reason IS NULL AND c.status::text='CONFIRMED'
 AND c.effective_from<=current_date AND (c.effective_to IS NULL OR c.effective_to>=current_date);
 IF terms.id IS NULL THEN RETURN false; END IF;
 WITH running AS (SELECT effective_at,id,sum(signed_amount_vnd) OVER(ORDER BY effective_at,id) value
  FROM public.seller_ledger_entries WHERE tenant_id=seller AND account_kind::text='OPERATING' AND effective_at<=now()),
 last_clear AS (SELECT effective_at,id FROM running WHERE value>=0 ORDER BY effective_at DESC,id DESC LIMIT 1)
 SELECT (SELECT coalesce(sum(signed_amount_vnd),0) FROM public.seller_ledger_entries WHERE tenant_id=seller AND account_kind::text='OPERATING' AND effective_at<=now()),
  min(effective_at) FILTER(WHERE value<0 AND (NOT EXISTS(SELECT 1 FROM last_clear) OR (effective_at,id)>(SELECT effective_at,id FROM last_clear)))
 INTO balance,debt_since FROM running;
 RETURN balance>=0 OR (parent.kind::text<>'WITHDRAWAL' AND -balance<=terms.credit_limit_vnd AND debt_since>now()-interval '7 days');
END $$;
COMMIT;

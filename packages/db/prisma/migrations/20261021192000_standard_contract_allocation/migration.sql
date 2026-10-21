BEGIN;
SET LOCAL lock_timeout='5s';
-- BR-59: Owner-accepted STANDARD agreements need no individual Admin confirmation.
-- CUSTOM agreements still require CONFIRMED; preserve live service/debt/date/scope gates.
CREATE OR REPLACE FUNCTION orca_allocation_seller_eligible(seller uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE parent public.orders;terms public.seller_contracts;balance numeric;debt_since timestamptz;
BEGIN
 IF NOT public.orca_allocation_scope(seller,NULL) THEN RETURN false; END IF;
 SELECT * INTO parent FROM public.orders WHERE id::text=current_setting('app.job_id',true) AND tenant_id=seller;
 IF parent.id IS NULL OR parent.status::text NOT IN ('VALIDATED','BACKORDER','ALLOCATED') OR parent.hold_reason IS NOT NULL THEN RETURN false; END IF;
 SELECT c.* INTO terms FROM public.tenants t JOIN public.seller_contracts c ON c.id=t.current_contract_id AND c.tenant_id=t.id
 WHERE t.id=seller AND t.deleted_at IS NULL AND c.effective_from<=current_date
 AND CASE WHEN parent.kind::text='WITHDRAWAL' THEN
   t.status::text IN ('ACTIVE','SUSPENDED') AND t.service_status::text IN ('ACTIVE','SUSPENDED')
   AND (c.status::text IN ('CONFIRMED','TERMINATING') OR (c.contract_kind::text='STANDARD' AND c.status::text='ACCEPTED'))
   AND (c.status::text='TERMINATING' OR c.effective_to IS NULL OR c.effective_to>=current_date)
 WHEN parent.status::text='ALLOCATED' THEN
   t.status::text IN ('ACTIVE','SUSPENDED') AND t.service_status::text IN ('ACTIVE','SUSPENDED')
   AND (c.status::text IN ('CONFIRMED','TERMINATING') OR (c.contract_kind::text='STANDARD' AND c.status::text='ACCEPTED'))
 ELSE t.status='ACTIVE' AND t.service_status='ACTIVE' AND t.intake_hold_reason IS NULL
   AND (c.status::text='CONFIRMED' OR (c.contract_kind::text='STANDARD' AND c.status::text='ACCEPTED')) AND (c.effective_to IS NULL OR c.effective_to>=current_date) END;
 IF terms.id IS NULL THEN RETURN false; END IF;
 -- BR-40: accepted sales work continues; withdrawals still require cleared debt.
 IF parent.status::text='ALLOCATED' AND parent.kind::text='SALES' THEN RETURN true; END IF;
 WITH running AS (SELECT effective_at,id,sum(signed_amount_vnd) OVER(ORDER BY effective_at,id) value
  FROM public.seller_ledger_entries WHERE tenant_id=seller AND account_kind::text='OPERATING' AND effective_at<=now()),
 last_clear AS (SELECT effective_at,id FROM running WHERE value>=0 ORDER BY effective_at DESC,id DESC LIMIT 1)
 SELECT (SELECT coalesce(sum(signed_amount_vnd),0) FROM public.seller_ledger_entries WHERE tenant_id=seller AND account_kind::text='OPERATING' AND effective_at<=now()),
  min(effective_at) FILTER(WHERE value<0 AND (NOT EXISTS(SELECT 1 FROM last_clear) OR (effective_at,id)>(SELECT effective_at,id FROM last_clear)))
 INTO balance,debt_since FROM running;
 RETURN balance>=0 OR (parent.kind::text<>'WITHDRAWAL' AND -balance<=terms.credit_limit_vnd AND debt_since>now()-interval '7 days');
END $$;
CREATE OR REPLACE FUNCTION orca_withdrawal_eligible(seller uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT public.orca_withdrawal_scope(seller) AND EXISTS(
  SELECT 1 FROM public.tenants t JOIN public.seller_contracts c ON c.id=t.current_contract_id AND c.tenant_id=t.id
  WHERE t.id=seller AND (c.status::text IN ('CONFIRMED','TERMINATING') OR (c.contract_kind::text='STANDARD' AND c.status::text='ACCEPTED')) AND c.effective_from<=current_date
  AND (c.status::text='TERMINATING' OR c.effective_to IS NULL OR c.effective_to>=current_date))
 AND coalesce((SELECT sum(e.signed_amount_vnd) FROM public.seller_ledger_entries e
  WHERE e.tenant_id=seller AND e.account_kind::text='OPERATING' AND e.effective_at<=now()),0)>=0
$$;
REVOKE ALL ON FUNCTION orca_withdrawal_eligible(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_withdrawal_eligible(uuid) TO app_user;
COMMIT;

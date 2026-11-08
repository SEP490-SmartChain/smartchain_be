BEGIN;
-- Keep the existing billing-source barrier and its checks, then include approved
-- claim credits awaiting the single ledger effect. Carrier recovery is irrelevant.
DO $$ DECLARE definition text; BEGIN
 definition:=pg_get_functiondef('public.orca_billing_pending(uuid,timestamptz)'::regprocedure);
 EXECUTE replace(definition,'CREATE OR REPLACE FUNCTION public.orca_billing_pending(','CREATE FUNCTION public.orca_billing_pending_before_claims(');
END $$;
REVOKE ALL ON FUNCTION orca_billing_pending_before_claims(uuid,timestamptz) FROM PUBLIC;
CREATE OR REPLACE FUNCTION orca_billing_pending(seller uuid,period_end timestamptz) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE allowed boolean;
BEGIN
 allowed:=coalesce(public.orca_billing_cycle_scope(seller),false) OR coalesce((session_user IN ('app_user','orca_app')
 AND current_setting('app.actor_scope',true)='PLATFORM' AND current_setting('app.orca_action',true)='finance.create'
 AND current_setting('app.current_tenant',true)=seller::text AND nullif(current_setting('app.seller_user',true),'') IS NULL
 AND nullif(current_setting('app.system_job',true),'') IS NULL AND nullif(current_setting('app.job_id',true),'') IS NULL
 AND public.orca_has_platform_role(ARRAY['ORCA_ACCOUNTANT'])),false);
 IF NOT allowed THEN RAISE EXCEPTION 'Invoice close authority required' USING ERRCODE='42501'; END IF;
 IF period_end IS NULL THEN RAISE EXCEPTION 'Invoice period required' USING ERRCODE='22023'; END IF;
 RETURN public.orca_billing_pending_before_claims(seller,period_end) OR EXISTS(
 SELECT 1 FROM public.claims c JOIN public.claim_credit_intents i ON i.claim_id=c.id AND i.tenant_id=c.tenant_id
 WHERE c.tenant_id=seller AND c.status='APPROVED' AND c.approved_amount_vnd>0 AND c.updated_at<period_end);
END $$;

-- Uninvoiced claim credits are financial sources just like existing adjustments.
-- A zero-value approval has no outstanding money/credit intent.
DO $$ DECLARE definition text; BEGIN
 definition:=pg_get_functiondef('public.orca_closeout_snapshot(uuid)'::regprocedure);
 IF strpos(definition,'e.entry_type=''ADJUST''')=0 OR strpos(definition,'c.status IN (''OPEN'',''INVESTIGATING'',''APPROVED'')')=0 THEN
  RAISE EXCEPTION 'Expected closeout claim/adjustment predicates'; END IF;
 definition:=replace(definition,'e.entry_type=''ADJUST''','e.entry_type IN (''ADJUST'',''CLAIM_CREDIT'')');
 definition:=replace(definition,'c.status IN (''OPEN'',''INVESTIGATING'',''APPROVED'')','(c.status IN (''OPEN'',''INVESTIGATING'') OR (c.status=''APPROVED'' AND c.approved_amount_vnd>0))');
 EXECUTE definition;
END $$;
COMMIT;

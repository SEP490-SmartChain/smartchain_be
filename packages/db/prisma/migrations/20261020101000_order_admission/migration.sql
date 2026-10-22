BEGIN;
-- A narrow billing read model. Only the already authenticated intake context can
-- obtain the boolean; callers cannot read ledger balances or another seller.
CREATE FUNCTION orca_order_admission_eligible(seller uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE balance numeric;debt_since timestamptz;credit numeric;
BEGIN
 IF current_setting('app.current_tenant',true) IS DISTINCT FROM seller::text
 OR current_setting('app.orca_action',true) IS DISTINCT FROM 'orders.create'
 OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL
 OR nullif(current_setting('app.system_job',true),'') IS NOT NULL
 THEN RETURN false; END IF;
 -- SECURITY DEFINER changes current_user. Revalidate the original CHANNEL
 -- login/key explicitly rather than calling a current_user-based row policy.
 IF current_setting('app.actor_scope',true)='CHANNEL' THEN
  IF session_user<>'app_user' OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
   OR NOT public.orca_order_channel_active() THEN RETURN false; END IF;
 ELSIF current_setting('app.actor_scope',true)='TENANT' THEN
  IF nullif(current_setting('app.api_key_id',true),'') IS NOT NULL
   OR NOT public.orca_has_seller_role(ARRAY['SELLER_OWNER']) THEN RETURN false; END IF;
 ELSE RETURN false; END IF;
 SELECT coalesce(c.credit_limit_vnd,0) INTO credit FROM public.tenants t
 LEFT JOIN public.seller_contracts c ON c.id=t.current_contract_id AND c.tenant_id=t.id
 WHERE t.id=seller AND t.status='ACTIVE' AND t.service_status='ACTIVE' AND t.deleted_at IS NULL AND t.intake_hold_reason IS NULL;
 IF NOT FOUND THEN RETURN false; END IF;
 WITH running AS (SELECT effective_at,id,sum(signed_amount_vnd) OVER(ORDER BY effective_at,id) value
  FROM public.seller_ledger_entries WHERE tenant_id=seller AND account_kind::text='OPERATING' AND effective_at<=now()),
 last_clear AS (SELECT effective_at,id FROM running WHERE value>=0 ORDER BY effective_at DESC,id DESC LIMIT 1)
 SELECT (SELECT coalesce(sum(signed_amount_vnd),0) FROM public.seller_ledger_entries WHERE tenant_id=seller AND account_kind::text='OPERATING' AND effective_at<=now()),
  min(effective_at) FILTER(WHERE value<0 AND (NOT EXISTS(SELECT 1 FROM last_clear) OR (effective_at,id)>(SELECT effective_at,id FROM last_clear)))
 INTO balance,debt_since FROM running;
 RETURN balance>=0 OR (-balance<=credit AND debt_since>now()-interval '7 days');
END $$;
REVOKE ALL ON FUNCTION orca_order_admission_eligible(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_order_admission_eligible(uuid) TO app_user;
COMMIT;

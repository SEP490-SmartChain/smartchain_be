-- SS-1012 / BR-52. A boolean intake capability, never a financial read grant.
BEGIN;
SET LOCAL lock_timeout='5s';

INSERT INTO system_settings(key,value,created_at,updated_at)
 VALUES('DEBT_DUE_DAYS','7',now(),now()) ON CONFLICT(key) DO NOTHING;

CREATE FUNCTION orca_debt_due_days() RETURNS integer
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE configured text;
BEGIN
 SELECT value INTO configured FROM public.system_settings WHERE key='DEBT_DUE_DAYS';
 IF configured IS NULL THEN RETURN 7; END IF;
 IF configured !~ '^[1-9][0-9]{0,3}$' OR configured::integer>3650 THEN
  RAISE EXCEPTION 'Invalid billing debt policy' USING ERRCODE='23514';
 END IF;
 RETURN configured::integer;
END $$;
REVOKE ALL ON FUNCTION orca_debt_due_days() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_debt_due_days() TO PUBLIC;

-- All existing and future financial producers participate in the same seller
-- lock. Intake holds this lock while checking debt and committing a new order.
CREATE FUNCTION orca_seller_finance_lock() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('seller-finance:'||NEW.tenant_id::text,0));
 RETURN NEW;
END $$;
CREATE TRIGGER seller_ledger_finance_lock BEFORE INSERT ON seller_ledger_entries
 FOR EACH ROW EXECUTE FUNCTION orca_seller_finance_lock();

CREATE FUNCTION orca_order_debt_allowed(seller uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE scope text:=current_setting('app.actor_scope',true); limit_vnd numeric;
 balance_vnd numeric; credits_vnd numeric; oldest timestamptz; observed_at timestamptz:=clock_timestamp();
BEGIN
 IF session_user NOT IN ('app_user','orca_app')
  OR current_setting('app.current_tenant',true) IS DISTINCT FROM seller::text
  OR current_setting('app.orca_action',true) IS DISTINCT FROM 'orders.create'
  OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL
  OR nullif(current_setting('app.system_job',true),'') IS NOT NULL THEN RETURN false; END IF;
 IF scope='TENANT' THEN
  IF NOT public.orca_has_seller_role(ARRAY['SELLER_OWNER']) THEN RETURN false; END IF;
 ELSIF scope='CHANNEL' THEN
  IF nullif(current_setting('app.seller_user',true),'') IS NOT NULL
   OR NOT public.orca_order_channel_active() THEN RETURN false; END IF;
 ELSE RETURN false; END IF;
 -- Activation remains the existing service/contract gate. Legacy ACTIVE sellers
 -- without a mapped contract retain BR-52's default limit, never a zero-debt bypass.
 SELECT coalesce(c.credit_limit_vnd,5000000) INTO limit_vnd FROM public.tenants t
 LEFT JOIN public.seller_contracts c ON c.id=t.current_contract_id AND c.tenant_id=t.id
 WHERE t.id=seller AND t.deleted_at IS NULL AND t.status='ACTIVE' AND t.service_status='ACTIVE';
 IF limit_vnd IS NULL THEN RETURN false; END IF;
 SELECT coalesce(sum(signed_amount_vnd),0),
  coalesce(sum(signed_amount_vnd) FILTER(WHERE signed_amount_vnd>0),0)
 INTO balance_vnd,credits_vnd FROM public.seller_ledger_entries
 WHERE tenant_id=seller AND account_kind='OPERATING' AND posted_at<=observed_at;
 IF balance_vnd>=0 THEN RETURN true; END IF;
 IF -balance_vnd>limit_vnd THEN RETURN false; END IF;
 -- FIFO on posted evidence: already settled fees cannot keep a seller blocked;
 -- a small receipt cannot reset the age of the remaining old debt.
 SELECT d.posted_at INTO oldest FROM (
  SELECT id,posted_at,sum(-signed_amount_vnd) OVER(ORDER BY posted_at,id ROWS UNBOUNDED PRECEDING) AS debit_total
  FROM public.seller_ledger_entries
  WHERE tenant_id=seller AND account_kind='OPERATING' AND signed_amount_vnd<0 AND posted_at<=observed_at
 ) d WHERE d.debit_total>credits_vnd ORDER BY d.posted_at,d.id LIMIT 1;
 RETURN oldest IS NOT NULL AND
  (observed_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date-(oldest AT TIME ZONE 'Asia/Ho_Chi_Minh')::date<=public.orca_debt_due_days();
END $$;
REVOKE ALL ON FUNCTION orca_order_debt_allowed(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_order_debt_allowed(uuid) TO PUBLIC;

CREATE INDEX seller_ledger_debt_posting_idx ON seller_ledger_entries(tenant_id,posted_at,id)
 WHERE account_kind='OPERATING';

-- The human finance projection needs the agreed limit, not full contract data.
CREATE FUNCTION orca_seller_credit_limit(seller uuid) RETURNS numeric
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE amount numeric;
BEGIN
 IF current_setting('app.current_tenant',true) IS DISTINCT FROM seller::text
  OR NOT public.orca_resource_allowed('finance',seller,NULL::uuid,'read') THEN RETURN NULL; END IF;
 SELECT coalesce(c.credit_limit_vnd,5000000) INTO amount FROM public.tenants t
 LEFT JOIN public.seller_contracts c ON c.id=t.current_contract_id AND c.tenant_id=t.id
 WHERE t.id=seller AND t.deleted_at IS NULL;
 RETURN amount;
END $$;
REVOKE ALL ON FUNCTION orca_seller_credit_limit(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_seller_credit_limit(uuid) TO PUBLIC;
COMMIT;

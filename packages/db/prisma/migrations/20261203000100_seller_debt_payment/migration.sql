BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE seller_debt_payments (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  reference text NOT NULL UNIQUE CHECK (reference = 'DBT-' || upper(replace(id::text, '-', ''))),
  amount_vnd numeric(20,0) NOT NULL CHECK (amount_vnd > 0),
  lines jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) > 0),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','POSTED','SUPERSEDED','REVIEW')),
  receipt_id uuid,
  source_payment_id uuid,
  posted_amount_vnd numeric(20,0) CHECK (posted_amount_vnd > 0),
  posted_lines jsonb CHECK (jsonb_typeof(posted_lines) = 'array' AND jsonb_array_length(posted_lines) > 0),
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,receipt_id),
  FOREIGN KEY (tenant_id,receipt_id) REFERENCES payment_transactions(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id,source_payment_id) REFERENCES seller_debt_payments(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK (source_payment_id IS NULL OR (source_payment_id <> id AND status = 'POSTED')),
  CHECK ((status = 'POSTED' AND receipt_id IS NOT NULL AND posted_amount_vnd IS NOT NULL AND posted_lines IS NOT NULL)
      OR (status <> 'POSTED' AND receipt_id IS NULL AND posted_amount_vnd IS NULL AND posted_lines IS NULL))
);
CREATE UNIQUE INDEX seller_debt_payments_pending_idx ON seller_debt_payments(tenant_id) WHERE status='PENDING';
CREATE INDEX seller_debt_payments_tenant_time_idx ON seller_debt_payments(tenant_id,created_at DESC,id);

-- An operation that returned a cleared balance also has a durable replay result.
CREATE TABLE seller_debt_payment_operations (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  operation_id uuid NOT NULL,
  payment_id uuid,
  PRIMARY KEY (tenant_id,operation_id),
  FOREIGN KEY (tenant_id,payment_id) REFERENCES seller_debt_payments(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE FUNCTION orca_debt_payment_owner(seller uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT session_user IN ('app_user','orca_app')
    AND current_setting('app.actor_scope',true) = 'TENANT'
    AND current_setting('app.orca_action',true) = 'finance.read'
    AND seller::text = current_setting('app.current_tenant',true)
    AND nullif(current_setting('app.platform_user',true),'') IS NULL
    AND nullif(current_setting('app.system_job',true),'') IS NULL
    AND nullif(current_setting('app.api_key_id',true),'') IS NULL
    AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
$$;

ALTER TABLE seller_debt_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE seller_debt_payments FORCE ROW LEVEL SECURITY;
CREATE POLICY debt_payment_owner_select ON seller_debt_payments FOR SELECT USING (public.orca_debt_payment_owner(tenant_id));
CREATE POLICY debt_payment_owner_guard ON seller_debt_payments AS RESTRICTIVE FOR SELECT USING (public.orca_debt_payment_owner(tenant_id));
ALTER TABLE seller_debt_payment_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE seller_debt_payment_operations FORCE ROW LEVEL SECURITY;

-- Private calculation shared by the authenticated owner commands and verified bank posting.
-- The sign on the bill describes money due: debits are positive, confirmed credits negative.
CREATE FUNCTION orca_debt_payment_snapshot(seller uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
  WITH observed AS MATERIALIZED (SELECT clock_timestamp() AS cutoff),
  ledger AS MATERIALIZED (
    SELECT e.id,e.source_type,e.source_id,e.component_key,e.evidence_ref,e.entry_type,e.posted_at,
           -e.signed_amount_vnd AS amount,
           sum(-e.signed_amount_vnd) OVER (ORDER BY e.posted_at,e.id) AS running_due,
           row_number() OVER (ORDER BY e.posted_at,e.id) AS seq
    FROM public.seller_ledger_entries e
    CROSS JOIN observed
    WHERE e.tenant_id=seller AND e.account_kind='OPERATING' AND e.posted_at<=observed.cutoff
  ), total AS (
    SELECT greatest(0,coalesce(sum(amount),0)) AS debt FROM ledger
  ), payable AS (
    SELECT o.id AS obligation_id,i.id AS invoice_id,i.invoice_no,i.period_key,o.due_on,
           e.seq,e.source_type,
           least(e.amount, greatest(0, o.amount_due_vnd
             - coalesce((SELECT sum(a.amount_vnd) FROM public.payment_allocations a
                         JOIN public.payment_transactions t ON (t.tenant_id,t.id)=(a.tenant_id,a.payment_transaction_id)
                         WHERE a.tenant_id=seller AND a.payment_obligation_id=o.id AND t.status='VERIFIED'),0)
             - coalesce((SELECT sum(x.amount_vnd) FROM public.ledger_obligation_offsets x
                         WHERE x.tenant_id=seller AND x.payment_obligation_id=o.id),0))) AS due
    FROM public.payment_obligations o
    JOIN public.invoices i ON (i.tenant_id,i.id)=(o.tenant_id,o.invoice_id)
    JOIN ledger e ON e.amount>0 AND e.entry_type='FEE' AND (
      (i.document_type='PLAN' AND e.source_type='SUBSCRIPTION' AND e.source_id=i.id AND e.component_key=i.period_key)
      OR (i.document_type='ONBOARDING' AND e.source_type='ONBOARDING_PLAN_FEE'
          AND e.source_id=i.contract_id AND e.component_key='INITIAL' AND e.evidence_ref=i.id::text))
    WHERE o.tenant_id=seller AND o.status NOT IN ('CANCELLED','SATISFIED')
      AND i.status='ISSUED' AND o.purpose='PLAN_FEE'
  ), shares AS (
    SELECT p.*,least(due,greatest(0,total.debt - coalesce(sum(due) OVER (
      ORDER BY due_on,obligation_id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0))) AS applied
    FROM payable p CROSS JOIN total WHERE due>0
  ), allocated AS (
    SELECT * FROM shares WHERE applied>0
  ), cutoff AS (
    -- A previously settled period is shown only when it contains the source of an open invoice.
    SELECT coalesce(max(seq),0) AS seq FROM ledger
    WHERE running_due=0 AND seq<coalesce((SELECT min(seq) FROM allocated),9223372036854775807)
  ), ledger_detail AS (
    SELECT e.*,e.amount-coalesce(a.applied,0) AS remaining,b.fee_type
    FROM ledger e
    CROSS JOIN cutoff
    LEFT JOIN (SELECT seq,sum(applied) AS applied FROM allocated GROUP BY seq) a ON a.seq=e.seq
    LEFT JOIN public.billable_events b ON e.source_type='BILLABLE_EVENT' AND b.tenant_id=seller AND b.id=e.source_id
    WHERE e.seq>cutoff.seq
  ), bill AS (
    SELECT 0 AS section,row_number() OVER (ORDER BY due_on,obligation_id) AS line_no,
           jsonb_build_object('lineId',obligation_id,'kind','INVOICE','sourceType',source_type,'sourceId',invoice_id,
             'description','PLAN_FEE','amountVnd',applied::text,'obligationId',obligation_id,
             'invoiceNo',invoice_no,'period',period_key) AS line
    FROM allocated
    UNION ALL
    SELECT 1,seq,jsonb_build_object('lineId',id,'kind','LEDGER','sourceType',coalesce(fee_type,source_type),
             'sourceId',source_id,'description',coalesce(fee_type,entry_type::text),
             'amountVnd',remaining::text,'period',to_char(posted_at AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM'))
    FROM ledger_detail WHERE remaining<>0
  )
  SELECT jsonb_build_object('amountVnd',debt::text,'lines',CASE WHEN debt=0 THEN '[]'::jsonb
       ELSE coalesce((SELECT jsonb_agg(line ORDER BY section,line_no) FROM bill),'[]'::jsonb) END)
  FROM total
$$;

CREATE FUNCTION orca_create_debt_payment(seller uuid, operation uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  chosen uuid;
  snapshot jsonb;
  pending public.seller_debt_payments%ROWTYPE;
BEGIN
  IF public.orca_debt_payment_owner(seller) IS NOT TRUE OR operation IS NULL THEN
    RAISE EXCEPTION 'Owner finance scope required' USING ERRCODE='42501';
  END IF;
  -- The tenant row precedes the finance lock, matching SePay posting lock order.
  PERFORM 1 FROM public.tenants WHERE id=seller FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtextextended('seller-finance:'||seller::text,0));
  SELECT payment_id INTO chosen FROM public.seller_debt_payment_operations
   WHERE tenant_id=seller AND operation_id=operation;
  IF FOUND THEN RETURN chosen; END IF;

  SELECT id INTO chosen FROM public.seller_debt_payments
   WHERE tenant_id=seller AND status='REVIEW' ORDER BY created_at,id LIMIT 1;
  IF NOT FOUND THEN
    snapshot := public.orca_debt_payment_snapshot(seller);
    SELECT * INTO pending FROM public.seller_debt_payments
     WHERE tenant_id=seller AND status='PENDING' FOR UPDATE;
    IF FOUND THEN
      IF pending.amount_vnd=(snapshot->>'amountVnd')::numeric AND pending.lines=snapshot->'lines' THEN
        chosen := pending.id;
      ELSE
        UPDATE public.seller_debt_payments SET status='SUPERSEDED' WHERE id=pending.id;
      END IF;
    END IF;
    IF chosen IS NULL AND (snapshot->>'amountVnd')::numeric>0 THEN
      chosen := gen_random_uuid();
      INSERT INTO public.seller_debt_payments(id,tenant_id,reference,amount_vnd,lines)
        VALUES (chosen,seller,'DBT-'||upper(replace(chosen::text,'-','')),
                (snapshot->>'amountVnd')::numeric,snapshot->'lines');
    END IF;
  END IF;
  INSERT INTO public.seller_debt_payment_operations(tenant_id,operation_id,payment_id)
    VALUES(seller,operation,chosen);
  RETURN chosen;
END $$;

CREATE FUNCTION orca_debt_payment_current(payment uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  seller uuid := nullif(current_setting('app.current_tenant',true),'')::uuid;
  original public.seller_debt_payments%ROWTYPE;
  snapshot jsonb;
BEGIN
  IF public.orca_debt_payment_owner(seller) IS NOT TRUE THEN RETURN false; END IF;
  SELECT * INTO original FROM public.seller_debt_payments
    WHERE tenant_id=seller AND id=payment AND status='PENDING';
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public.seller_debt_payments WHERE tenant_id=seller AND status='REVIEW') THEN
    RETURN false;
  END IF;
  snapshot := public.orca_debt_payment_snapshot(seller);
  RETURN original.amount_vnd=(snapshot->>'amountVnd')::numeric AND original.lines=snapshot->'lines';
END $$;

REVOKE ALL ON FUNCTION orca_debt_payment_owner(uuid),orca_debt_payment_snapshot(uuid),
  orca_create_debt_payment(uuid,uuid),orca_debt_payment_current(uuid) FROM PUBLIC;
DO $$ DECLARE principal text; BEGIN
  FOR principal IN SELECT rolname FROM pg_roles WHERE rolname IN ('app_user','orca_app','orca_worker_app') LOOP
    EXECUTE format('REVOKE ALL ON seller_debt_payments,seller_debt_payment_operations FROM %I',principal);
    EXECUTE format('REVOKE ALL ON FUNCTION orca_debt_payment_snapshot(uuid) FROM %I',principal);
    IF principal IN ('app_user','orca_app') THEN
      EXECUTE format('GRANT SELECT ON seller_debt_payments TO %I',principal);
      EXECUTE format('GRANT EXECUTE ON FUNCTION orca_debt_payment_owner(uuid),orca_create_debt_payment(uuid,uuid),orca_debt_payment_current(uuid) TO %I',principal);
    END IF;
  END LOOP;
END $$;
COMMIT;

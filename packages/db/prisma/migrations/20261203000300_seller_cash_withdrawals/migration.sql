BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TYPE "SellerPayoutAccountStatus" AS ENUM ('PENDING', 'VERIFIED', 'REJECTED');
CREATE TYPE "SellerCashWithdrawalStatus" AS ENUM ('REQUESTED', 'APPROVED', 'REJECTED', 'FAILED', 'PAID');

CREATE TABLE seller_payout_accounts (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_by_user_id uuid NOT NULL,
  operation_key uuid NOT NULL,
  bank_name text NOT NULL CHECK (bank_name = btrim(bank_name) AND length(bank_name) BETWEEN 2 AND 100),
  account_holder text NOT NULL CHECK (account_holder = btrim(account_holder) AND length(account_holder) BETWEEN 2 AND 150),
  account_number text NOT NULL CHECK (account_number ~ '^[0-9]{6,34}$'),
  status "SellerPayoutAccountStatus" NOT NULL DEFAULT 'PENDING',
  decided_by_platform_user_id uuid REFERENCES platform_users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  decided_at timestamptz(6),
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, operation_key),
  FOREIGN KEY (tenant_id, created_by_user_id) REFERENCES users(tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK (
    (status = 'PENDING' AND decided_at IS NULL AND decided_by_platform_user_id IS NULL)
    OR (status <> 'PENDING' AND decided_at IS NOT NULL AND decided_at >= created_at
      AND decided_by_platform_user_id IS NOT NULL)
  )
);
CREATE INDEX seller_payout_accounts_tenant_id_created_at_id_idx ON seller_payout_accounts (tenant_id, created_at, id);
CREATE INDEX seller_payout_accounts_status_created_at_id_idx ON seller_payout_accounts (status, created_at, id);

CREATE TABLE seller_cash_withdrawals (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  bank_account_id uuid NOT NULL,
  created_by_user_id uuid NOT NULL,
  operation_key uuid NOT NULL,
  amount_vnd numeric(20,0) NOT NULL CHECK (amount_vnd > 0),
  status "SellerCashWithdrawalStatus" NOT NULL DEFAULT 'REQUESTED',
  approved_at timestamptz(6),
  approved_by_platform_user_id uuid REFERENCES platform_users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  decided_by_platform_user_id uuid REFERENCES platform_users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  decided_at timestamptz(6),
  reason text,
  bank_reference text UNIQUE,
  transferred_at timestamptz(6),
  evidence_key text,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, operation_key),
  FOREIGN KEY (tenant_id, bank_account_id) REFERENCES seller_payout_accounts(tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id, created_by_user_id) REFERENCES users(tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK (
    (status IN ('REQUESTED', 'REJECTED') AND approved_at IS NULL AND approved_by_platform_user_id IS NULL)
    OR (status IN ('APPROVED', 'FAILED', 'PAID') AND approved_at IS NOT NULL
      AND approved_at >= created_at AND approved_by_platform_user_id IS NOT NULL)
  ),
  CHECK (
    (status IN ('REQUESTED', 'APPROVED') AND decided_at IS NULL AND decided_by_platform_user_id IS NULL)
    OR (status IN ('REJECTED', 'FAILED', 'PAID') AND decided_at IS NOT NULL
      AND decided_at >= coalesce(approved_at, created_at) AND decided_by_platform_user_id IS NOT NULL)
  ),
  CHECK (
    (status IN ('REJECTED', 'FAILED') AND reason IS NOT NULL AND length(btrim(reason)) BETWEEN 5 AND 500)
    OR (status NOT IN ('REJECTED', 'FAILED') AND reason IS NULL)
  ),
  CHECK (
    (status = 'PAID'
      AND bank_reference IS NOT NULL AND bank_reference = upper(btrim(bank_reference))
      AND length(bank_reference) BETWEEN 3 AND 200
      AND transferred_at IS NOT NULL AND transferred_at BETWEEN approved_at AND decided_at
      AND evidence_key IS NOT NULL AND evidence_key ~ (
        '^tenants/' || tenant_id::text || '/contracts/[a-f0-9-]{36}/withdrawal-' || id::text || '-[a-f0-9-]{36}[.]pdf$'
      ))
    OR (status <> 'PAID' AND bank_reference IS NULL AND transferred_at IS NULL AND evidence_key IS NULL)
  )
);
CREATE INDEX seller_cash_withdrawals_tenant_id_created_at_id_idx ON seller_cash_withdrawals (tenant_id, created_at, id);
CREATE INDEX seller_cash_withdrawals_status_created_at_id_idx ON seller_cash_withdrawals (status, created_at, id);

CREATE FUNCTION orca_seller_cash_withdrawal_owner(seller uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT current_setting('app.actor_scope', true) = 'TENANT'
    AND seller::text = current_setting('app.current_tenant', true)
    AND nullif(current_setting('app.platform_user', true), '') IS NULL
    AND nullif(current_setting('app.system_job', true), '') IS NULL
    AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
$$;

CREATE FUNCTION orca_seller_cash_withdrawal_accountant() RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT current_setting('app.actor_scope', true) = 'PLATFORM'
    AND nullif(current_setting('app.seller_user', true), '') IS NULL
    AND nullif(current_setting('app.system_job', true), '') IS NULL
    AND public.orca_has_platform_role(ARRAY['ORCA_ACCOUNTANT'])
$$;

CREATE FUNCTION orca_seller_cash_withdrawal_read(seller uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT (public.orca_seller_cash_withdrawal_owner(seller)
      AND current_setting('app.orca_action', true) IN ('finance.read', 'cash_withdrawal.create'))
    OR (public.orca_seller_cash_withdrawal_accountant()
      AND ((current_setting('app.orca_action', true) = 'finance.read'
        AND (nullif(current_setting('app.current_tenant', true), '') IS NULL
          OR seller::text = current_setting('app.current_tenant', true)))
        OR (current_setting('app.orca_action', true) = 'finance.create'
          AND seller::text = current_setting('app.current_tenant', true))))
$$;

-- Match final settlement's tenant lock before taking the seller finance advisory lock.
CREATE FUNCTION orca_cash_withdrawal_lock_tenant(seller uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF session_user NOT IN ('app_user', 'orca_app') OR NOT coalesce(
    (public.orca_seller_cash_withdrawal_owner(seller)
      AND current_setting('app.orca_action', true) = 'cash_withdrawal.create')
    OR (public.orca_seller_cash_withdrawal_accountant()
      AND current_setting('app.orca_action', true) = 'finance.create'
      AND seller::text = current_setting('app.current_tenant', true)), false
  ) THEN
    RETURN false;
  END IF;
  PERFORM FROM public.tenants t WHERE t.id = seller FOR KEY SHARE;
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION orca_cash_withdrawal_lock_tenant(uuid) FROM PUBLIC;

-- The owner can read precisely the balance inputs in the same transaction as a new request.
DO $$ DECLARE p record;
BEGIN
  FOR p IN
    SELECT polname, polrelid::regclass AS relation, pg_get_expr(polqual, polrelid) AS predicate
    FROM pg_policy
    WHERE polrelid IN ('seller_ledger_entries'::regclass, 'payout_statements'::regclass,
      'payout_lines'::regclass, 'payout_disputes'::regclass)
      AND polname IN ('orca_read', 'orca_read_guard')
  LOOP
    EXECUTE format(
      'ALTER POLICY %I ON %s USING ((%s) OR (current_setting(''app.orca_action'', true) = ''cash_withdrawal.create'' AND public.orca_seller_cash_withdrawal_owner(tenant_id)))',
      p.polname, p.relation, p.predicate
    );
  END LOOP;
END $$;

DO $$ DECLARE relation regclass; principal text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['seller_payout_accounts'::regclass, 'seller_cash_withdrawals'::regclass] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', relation);
    EXECUTE format('CREATE POLICY orca_read ON %s FOR SELECT USING (public.orca_seller_cash_withdrawal_read(tenant_id))', relation);
    EXECUTE format('CREATE POLICY orca_read_guard ON %s AS RESTRICTIVE FOR SELECT USING (public.orca_seller_cash_withdrawal_read(tenant_id))', relation);
    EXECUTE format($policy$
      CREATE POLICY orca_create ON %s FOR INSERT WITH CHECK (
        public.orca_seller_cash_withdrawal_owner(tenant_id)
        AND current_setting('app.orca_action', true) = 'cash_withdrawal.create'
        AND created_by_user_id::text = current_setting('app.seller_user', true))
    $policy$, relation);
    EXECUTE format($policy$
      CREATE POLICY orca_update ON %s FOR UPDATE USING (
        public.orca_seller_cash_withdrawal_accountant()
        AND current_setting('app.orca_action', true) = 'finance.create'
        AND tenant_id::text = current_setting('app.current_tenant', true)) WITH CHECK (
        public.orca_seller_cash_withdrawal_accountant()
        AND current_setting('app.orca_action', true) = 'finance.create'
        AND tenant_id::text = current_setting('app.current_tenant', true))
    $policy$, relation);
    FOREACH principal IN ARRAY ARRAY['app_user', 'orca_app'] LOOP
      IF EXISTS (SELECT FROM pg_roles WHERE rolname = principal) THEN
        EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %s TO %I', relation, principal);
      END IF;
    END LOOP;
  END LOOP;
  FOREACH principal IN ARRAY ARRAY['app_user', 'orca_app'] LOOP
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = principal) THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_cash_withdrawal_lock_tenant(uuid) TO %I', principal);
    END IF;
  END LOOP;
END $$;

CREATE FUNCTION orca_seller_payout_account_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' THEN
      RAISE EXCEPTION 'Seller payout account must start pending' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' OR OLD.status <> 'PENDING' OR NEW.status NOT IN ('VERIFIED', 'REJECTED')
    OR NEW.decided_by_platform_user_id::text IS DISTINCT FROM current_setting('app.platform_user', true)
    OR (to_jsonb(NEW) - ARRAY['status', 'decided_by_platform_user_id', 'decided_at'])
      IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'decided_by_platform_user_id', 'decided_at']) THEN
    RAISE EXCEPTION 'Seller payout account cannot be rewritten' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER seller_payout_account_guard BEFORE INSERT OR UPDATE OR DELETE ON seller_payout_accounts
FOR EACH ROW EXECUTE FUNCTION orca_seller_payout_account_guard();

CREATE FUNCTION orca_seller_cash_withdrawal_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'REQUESTED' OR NOT EXISTS (
      SELECT FROM public.seller_payout_accounts a
      WHERE a.id = NEW.bank_account_id AND a.tenant_id = NEW.tenant_id AND a.status = 'VERIFIED'
    ) THEN
      RAISE EXCEPTION 'Cash withdrawal requires a verified own-seller bank account' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE'
    OR (NEW.id, NEW.tenant_id, NEW.created_by_user_id, NEW.bank_account_id, NEW.operation_key, NEW.amount_vnd, NEW.created_at)
      IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.created_by_user_id, OLD.bank_account_id, OLD.operation_key, OLD.amount_vnd, OLD.created_at)
    OR NOT (
      (OLD.status = 'REQUESTED' AND NEW.status = 'APPROVED'
        AND NEW.approved_by_platform_user_id::text = current_setting('app.platform_user', true))
      OR (((OLD.status = 'REQUESTED' AND NEW.status = 'REJECTED')
          OR (OLD.status = 'APPROVED' AND NEW.status IN ('FAILED', 'PAID')
            AND NEW.decided_by_platform_user_id = OLD.approved_by_platform_user_id))
        AND (NEW.approved_at, NEW.approved_by_platform_user_id)
          IS NOT DISTINCT FROM (OLD.approved_at, OLD.approved_by_platform_user_id)
        AND NEW.decided_by_platform_user_id::text = current_setting('app.platform_user', true))
    ) THEN
    RAISE EXCEPTION 'Invalid cash withdrawal transition' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER seller_cash_withdrawal_guard BEFORE INSERT OR UPDATE OR DELETE ON seller_cash_withdrawals
FOR EACH ROW EXECUTE FUNCTION orca_seller_cash_withdrawal_guard();

-- Serialize reference uniqueness across the old transfer table (including closeout refunds)
-- and withdrawals via the same unique index, even for different sellers.
CREATE TABLE manual_outgoing_transfer_references (bank_reference text PRIMARY KEY);
INSERT INTO manual_outgoing_transfer_references (bank_reference)
SELECT DISTINCT upper(btrim(bank_reference)) FROM payout_transfers WHERE bank_source_namespace = 'ORCA_MANUAL_BANK';
ALTER TABLE manual_outgoing_transfer_references ENABLE ROW LEVEL SECURITY;
ALTER TABLE manual_outgoing_transfer_references FORCE ROW LEVEL SECURITY;
-- Only the migration owner, which owns the trigger function below, can reserve names.
DO $$ BEGIN
  EXECUTE format(
    'CREATE POLICY outgoing_reference_trigger_insert ON manual_outgoing_transfer_references FOR INSERT TO %I WITH CHECK (true)',
    current_user
  );
END $$;
DO $$ DECLARE principal text; BEGIN
  FOREACH principal IN ARRAY ARRAY['app_user', 'orca_app', 'orca_worker_app'] LOOP
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = principal) THEN
      EXECUTE format('REVOKE ALL ON manual_outgoing_transfer_references FROM %I', principal);
      EXECUTE format('REVOKE DELETE ON seller_payout_accounts, seller_cash_withdrawals FROM %I', principal);
    END IF;
  END LOOP;
END $$;

CREATE FUNCTION orca_claim_outgoing_transfer_reference() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  INSERT INTO public.manual_outgoing_transfer_references (bank_reference)
  VALUES (upper(btrim(NEW.bank_reference)));
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION orca_claim_outgoing_transfer_reference() FROM PUBLIC;

CREATE TRIGGER seller_cash_withdrawal_claim_bank_ref AFTER UPDATE ON seller_cash_withdrawals
FOR EACH ROW WHEN (NEW.status = 'PAID') EXECUTE FUNCTION orca_claim_outgoing_transfer_reference();
CREATE TRIGGER payout_transfer_claim_bank_ref AFTER INSERT ON payout_transfers
FOR EACH ROW WHEN (NEW.bank_source_namespace = 'ORCA_MANUAL_BANK') EXECUTE FUNCTION orca_claim_outgoing_transfer_reference();
CREATE TRIGGER payout_transfer_changed_bank_ref AFTER UPDATE ON payout_transfers
FOR EACH ROW WHEN (NEW.bank_source_namespace = 'ORCA_MANUAL_BANK'
  AND (OLD.bank_source_namespace, upper(btrim(OLD.bank_reference)))
    IS DISTINCT FROM (NEW.bank_source_namespace, upper(btrim(NEW.bank_reference))))
EXECUTE FUNCTION orca_claim_outgoing_transfer_reference();

CREATE FUNCTION orca_retire_statement_transfer() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF current_user IN ('app_user', 'orca_app') THEN
    RAISE EXCEPTION 'Seller cash withdrawals require a seller request' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER retired_statement_transfers BEFORE INSERT OR UPDATE ON payout_transfers
FOR EACH ROW WHEN (NEW.transfer_kind = 'WEEKLY') EXECUTE FUNCTION orca_retire_statement_transfer();
CREATE TRIGGER retired_statement_debits BEFORE INSERT ON seller_ledger_entries
FOR EACH ROW WHEN (NEW.entry_type = 'PAYOUT' AND NEW.source_type = 'PAYOUT_TRANSFER')
EXECUTE FUNCTION orca_retire_statement_transfer();
CREATE TRIGGER retired_statement_payment_status_insert BEFORE INSERT ON payout_statements
FOR EACH ROW WHEN (NEW.status IN ('APPROVED', 'PAID')) EXECUTE FUNCTION orca_retire_statement_transfer();
CREATE TRIGGER retired_statement_payment_status_update BEFORE UPDATE ON payout_statements
FOR EACH ROW WHEN (NEW.status IN ('APPROVED', 'PAID') AND OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION orca_retire_statement_transfer();

CREATE FUNCTION orca_seller_cash_withdrawal_debit_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.entry_type <> 'PAYOUT' OR NEW.source_type <> 'CASH_WITHDRAWAL'
    OR NEW.account_kind <> 'OPERATING' OR NEW.component_key <> 'CASH_WITHDRAWAL'
    OR NEW.reverses_entry_id IS NOT NULL OR NOT EXISTS (
      SELECT FROM public.seller_cash_withdrawals w
      WHERE w.id = NEW.source_id AND w.tenant_id = NEW.tenant_id AND w.status = 'PAID'
        AND -w.amount_vnd = NEW.signed_amount_vnd AND w.evidence_key = NEW.evidence_ref
        AND w.transferred_at = NEW.effective_at AND w.decided_at = NEW.posted_at
    ) THEN
    RAISE EXCEPTION 'Cash withdrawal debit must match the recorded transfer' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER seller_cash_withdrawal_debit_guard BEFORE INSERT ON seller_ledger_entries
FOR EACH ROW WHEN (NEW.source_type = 'CASH_WITHDRAWAL' OR NEW.component_key = 'CASH_WITHDRAWAL'
  OR (NEW.entry_type = 'PAYOUT' AND NEW.source_type NOT IN ('PAYOUT_TRANSFER', 'CLOSEOUT_TRANSFER')))
EXECUTE FUNCTION orca_seller_cash_withdrawal_debit_guard();

CREATE FUNCTION orca_seller_cash_withdrawal_paid_commit() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM public.seller_ledger_entries e
    WHERE e.tenant_id = NEW.tenant_id AND e.source_id = NEW.id
      AND e.account_kind = 'OPERATING' AND e.entry_type = 'PAYOUT'
      AND e.source_type = 'CASH_WITHDRAWAL' AND e.component_key = 'CASH_WITHDRAWAL'
      AND e.signed_amount_vnd = -NEW.amount_vnd AND e.evidence_ref = NEW.evidence_key
      AND e.effective_at = NEW.transferred_at AND e.posted_at = NEW.decided_at
  ) THEN
    RAISE EXCEPTION 'Cash withdrawal and ledger debit must commit together' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER seller_cash_withdrawal_paid_commit AFTER UPDATE ON seller_cash_withdrawals
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.status = 'PAID')
EXECUTE FUNCTION orca_seller_cash_withdrawal_paid_commit();

-- An ordinary statement review no longer commands funds. Keep historical approvals and
-- pending cash withdrawals in the existing readiness field used by final refunds and closure.
DO $$ DECLARE definition text; old_check text; new_check text;
BEGIN
  definition := pg_get_functiondef('public.orca_closeout_snapshot(uuid)'::regprocedure);
  old_check := $predicate$EXISTS(SELECT 1 FROM public.payout_statements s WHERE s.tenant_id=seller AND s.status NOT IN ('PAID','CLOSED'))$predicate$;
  new_check := $predicate$EXISTS(SELECT 1 FROM public.payout_statements s WHERE s.tenant_id=seller AND s.status='APPROVED')
   OR EXISTS(SELECT 1 FROM public.seller_cash_withdrawals w WHERE w.tenant_id=seller AND w.status IN ('REQUESTED','APPROVED'))$predicate$;
  IF strpos(definition, old_check) = 0 THEN
    RAISE EXCEPTION 'Expected closeout statement predicate';
  END IF;
  EXECUTE replace(definition, old_check, new_check);
END $$;

COMMIT;

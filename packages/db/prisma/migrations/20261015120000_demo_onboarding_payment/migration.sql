-- Explicitly requested demo exception to UC-08/BR-59: mock funding is SANDBOX only.
-- The API also requires the COMMERCIAL_MOCK_PAYMENTS_ENABLED configuration switch.
BEGIN;

CREATE FUNCTION orca_demo_payment_scope(seller uuid) RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT current_setting('app.orca_action',true)='demo_payment.create'
  AND current_setting('app.actor_scope',true)='TENANT'
  AND nullif(current_setting('app.platform_user',true),'') IS NULL
  AND nullif(current_setting('app.demo_payment_contract',true),'') IS NOT NULL
  AND seller=nullif(current_setting('app.current_tenant',true),'')::uuid
  AND public.orca_has_seller_role(ARRAY['SELLER_OWNER']);
$$;

-- Extend the existing function in place so earlier upgrade bridges and all original
-- permission branches retain their function identities and call chain.
DO $migration$ DECLARE definition text; position integer; BEGIN
 SELECT pg_get_functiondef('public.orca_resource_allowed(text,uuid,uuid,text)'::regprocedure) INTO definition;
 position := strpos(definition, 'BEGIN') + length('BEGIN');
 definition := overlay(definition placing $branch$
 IF current_setting('app.orca_action',true)='demo_payment.create' THEN
  IF NOT coalesce(public.orca_demo_payment_scope(nullif(current_setting('app.current_tenant',true),'')::uuid),false) THEN RETURN false; END IF;
  IF resource='tariff' AND operation='read' THEN RETURN true; END IF;
  IF NOT coalesce(public.orca_demo_payment_scope(seller),false) THEN RETURN false; END IF;
  RETURN (resource='contract' AND operation IN ('read','update'))
    OR (resource='finance' AND operation IN ('read','create','update'))
    OR (resource='outbox' AND operation='create');
 END IF;
$branch$ from position for 0);
 EXECUTE definition;
END $migration$;

-- Existing financial integrity/append-only guards still run. These extra restrictions
-- prevent this Owner context from producing bank receipts or unrelated financial writes.
CREATE FUNCTION orca_demo_payment_write_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE contract_ref text := current_setting('app.demo_payment_contract',true); receipt payment_transactions; obligation payment_obligations;
BEGIN
 IF current_setting('app.orca_action',true) IS DISTINCT FROM 'demo_payment.create' THEN
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
 END IF;
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Demo payments cannot delete evidence' USING ERRCODE='42501'; END IF;
 IF NOT coalesce(public.orca_demo_payment_scope(NEW.tenant_id),false) THEN
  RAISE EXCEPTION 'Demo payment seller scope required' USING ERRCODE='42501';
 END IF;
 IF TG_TABLE_NAME='payment_transactions' AND TG_OP='INSERT' THEN
  IF NEW.provider='MOCK' AND NEW.environment='SANDBOX' AND NEW.merchant_ref='ORCA-DEMO'
    AND NEW.internal_reference='MOCK-ONBOARDING:'||contract_ref
    AND NEW.provider_transaction_id=NEW.internal_reference AND NEW.bank_reference IS NULL
    AND NEW.status='VERIFIED' AND NEW.evidence_key='mock:'||contract_ref AND NEW.verified_by_platform_user_id IS NULL THEN RETURN NEW; END IF;
 ELSIF TG_TABLE_NAME='payment_allocations' AND TG_OP='INSERT' THEN
  SELECT * INTO receipt FROM payment_transactions WHERE id=NEW.payment_transaction_id AND tenant_id=NEW.tenant_id;
  SELECT * INTO obligation FROM payment_obligations WHERE id=NEW.payment_obligation_id AND tenant_id=NEW.tenant_id;
  IF receipt.provider='MOCK' AND receipt.environment='SANDBOX' AND receipt.internal_reference='MOCK-ONBOARDING:'||contract_ref
    AND obligation.contract_id::text=contract_ref AND obligation.period_key='INITIAL:'||contract_ref
    AND obligation.purpose IN ('PLAN_FEE','DEPOSIT') AND obligation.status<>'CANCELLED' THEN RETURN NEW; END IF;
 ELSIF TG_TABLE_NAME='seller_ledger_entries' AND TG_OP='INSERT' THEN
  SELECT * INTO receipt FROM payment_transactions WHERE id=NEW.source_id AND tenant_id=NEW.tenant_id;
  IF receipt.provider='MOCK' AND receipt.environment='SANDBOX' AND receipt.internal_reference='MOCK-ONBOARDING:'||contract_ref
    AND NEW.source_type='MOCK_ONBOARDING' AND NEW.entry_type='PAYMENT' AND NEW.signed_amount_vnd>0
    AND NEW.evidence_ref='mock:'||contract_ref
    AND ((NEW.component_key='DEPOSIT' AND NEW.account_kind='DEPOSIT') OR (NEW.component_key='PLAN_FEE' AND NEW.account_kind='OPERATING')) THEN RETURN NEW; END IF;
 ELSIF TG_TABLE_NAME='payment_obligations' AND TG_OP='UPDATE' THEN
  IF OLD.contract_id::text=contract_ref AND OLD.period_key='INITIAL:'||contract_ref
    AND OLD.purpose IN ('PLAN_FEE','DEPOSIT') AND OLD.status<>'CANCELLED' AND NEW.status='SATISFIED'
    AND (to_jsonb(NEW)-ARRAY['status','updated_at'])=(to_jsonb(OLD)-ARRAY['status','updated_at']) THEN RETURN NEW; END IF;
 END IF;
 RAISE EXCEPTION 'Only initial mock payment effects are allowed' USING ERRCODE='42501';
END $$;

DO $$ DECLARE table_name text; BEGIN
 FOREACH table_name IN ARRAY ARRAY['seller_contracts','payment_transactions','payment_allocations','seller_ledger_entries','payment_obligations','invoices','invoice_lines','billable_events'] LOOP
  EXECUTE format('CREATE TRIGGER orca_demo_payment_write_guard BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION orca_demo_payment_write_guard()',table_name);
 END LOOP;
END $$;

CREATE FUNCTION orca_demo_activation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF current_setting('app.orca_action',true) IS DISTINCT FROM 'demo_payment.create' THEN RETURN NEW; END IF;
 IF NOT coalesce(public.orca_demo_payment_scope(NEW.id),false)
  OR OLD.service_status<>'PENDING_ACTIVATION' OR NEW.service_status<>'ACTIVE'
  OR NEW.current_contract_id::text IS DISTINCT FROM current_setting('app.demo_payment_contract',true)
  OR NEW.service_version<>OLD.service_version+1
  OR (to_jsonb(NEW)-ARRAY['service_status','service_version','service_activated_at','updated_at'])
     IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['service_status','service_version','service_activated_at','updated_at']) THEN
  RAISE EXCEPTION 'Only pending demo service activation is allowed' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_demo_activation_guard BEFORE UPDATE ON tenants FOR EACH ROW EXECUTE FUNCTION orca_demo_activation_guard();

COMMIT;

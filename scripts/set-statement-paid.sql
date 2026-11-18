BEGIN;

ALTER TABLE payout_statements DISABLE TRIGGER USER;
ALTER TABLE payout_lines DISABLE TRIGGER USER;

DO $$
DECLARE
  v_tenant_id uuid := 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa';
  v_statement_id uuid := 'e1a2b3c4-d5e6-4a7b-8c9d-0e1f2a3b4c5d';
  v_contract_id uuid := 'b1a2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
  v_accountant_id uuid := '16cd6c6c-eb35-45ad-abd4-6784c6615d08';
  v_transfer_id uuid := gen_random_uuid();
  v_evidence_key text := 'tenants/c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa/contracts/b1a2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d/payout-e1a2b3c4-d5e6-4a7b-8c9d-0e1f2a3b4c5d-demo.pdf';
BEGIN
  -- 1. Create Payout Transfer
  INSERT INTO payout_transfers(
    id, tenant_id, statement_id, transfer_kind, bank_source_namespace,
    bank_reference, amount_vnd, status, confirmed_by_platform_user_id,
    confirmed_at, evidence_key, request_hash, created_at, updated_at
  ) VALUES (
    v_transfer_id, v_tenant_id, v_statement_id, 'WEEKLY', 'ORCA_MANUAL_BANK',
    'FT261022DEMO99', 7900000, 'CONFIRMED', v_accountant_id,
    now() - interval '1 hour', v_evidence_key,
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    now() - interval '1 hour', now() - interval '1 hour'
  );

  -- 2. Create Ledger Entry for Payout Debit
  INSERT INTO seller_ledger_entries(
    id, tenant_id, account_kind, entry_type, signed_amount_vnd, source_type,
    source_id, component_key, effective_at, posted_at, evidence_ref, created_at
  ) VALUES (
    gen_random_uuid(), v_tenant_id, 'OPERATING', 'PAYOUT', -7900000, 'PAYOUT_TRANSFER',
    v_transfer_id, 'WEEKLY', now() - interval '1 hour', now() - interval '1 hour',
    v_evidence_key, now() - interval '1 hour'
  );

  -- 3. Update lines: Disputed lines become DEFERRED; undisputed lines become PAID
  UPDATE payout_lines
  SET line_status = 'DEFERRED', updated_at = now()
  WHERE statement_id = v_statement_id
    AND id IN (SELECT payout_line_id FROM payout_disputes WHERE tenant_id = v_tenant_id AND status = 'OPEN');

  UPDATE payout_lines
  SET line_status = 'PAID', updated_at = now()
  WHERE statement_id = v_statement_id
    AND id NOT IN (SELECT payout_line_id FROM payout_disputes WHERE tenant_id = v_tenant_id AND status = 'OPEN');

  -- 4. Update statement to PAID
  UPDATE payout_statements
  SET status = 'PAID',
      approved_by_platform_user_id = v_accountant_id,
      approved_at = now() - interval '2 hours',
      approved_amount_vnd = 7900000,
      closed_at = now(),
      version = version + 1,
      updated_at = now()
  WHERE id = v_statement_id;

END $$;

ALTER TABLE payout_statements ENABLE TRIGGER USER;
ALTER TABLE payout_lines ENABLE TRIGGER USER;

COMMIT;

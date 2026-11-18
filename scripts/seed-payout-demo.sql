BEGIN;

-- 1. Ensure owner1@orca.test exists with SELLER_OWNER role
DO $$
DECLARE
  v_tenant_id uuid := 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa';
  v_owner_role_id uuid := '9b989637-bc43-4583-a800-dbb9063cb5fc';
  v_user_id uuid := 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
  v_pwd_hash text := '$argon2id$v=19$m=65536,p=4,t=3$tbxUp3fct6znYwqbZ4+4Yw$WsflekkVKKAuZgt3pzWy77ZQqOsVoC3gwE3YNSnh/9Q';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM users WHERE email = 'owner1@orca.test') THEN
    PERFORM set_config('app.current_tenant', v_tenant_id::text, true);
    INSERT INTO users(id, tenant_id, email, password_hash, full_name, status, email_verified_at, created_at, updated_at)
    VALUES (v_user_id, v_tenant_id, 'owner1@orca.test', v_pwd_hash, 'Chủ Shop Demo 1', 'ACTIVE', now(), now(), now());

    INSERT INTO user_roles(user_id, role_id, tenant_id, created_at, updated_at)
    VALUES (v_user_id, v_owner_role_id, v_tenant_id, now(), now());
  END IF;
END $$;

-- 2. Clean up previous records cleanly
TRUNCATE TABLE payout_disputes, payout_lines, payout_transfers, payout_statements, seller_ledger_entries CASCADE;

-- 3. Insert Deposit Ledger Entry
INSERT INTO seller_ledger_entries(
  id, tenant_id, account_kind, entry_type, signed_amount_vnd, source_type, source_id,
  component_key, effective_at, posted_at, evidence_ref, created_at
) VALUES (
  '11111111-1111-4111-a111-000000000001',
  'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa',
  'DEPOSIT',
  'PAYMENT',
  5000000,
  'BANK_RECEIPT',
  gen_random_uuid(),
  'DEPOSIT',
  now() - interval '14 days',
  now() - interval '14 days',
  'deposit-init:demo',
  now() - interval '14 days'
);

-- 4. Insert 8 Operating Ledger Entries
INSERT INTO seller_ledger_entries(
  id, tenant_id, account_kind, entry_type, signed_amount_vnd, source_type, source_id,
  component_key, effective_at, posted_at, evidence_ref, created_at
) VALUES
(
  '22222222-2222-4222-a222-000000000001',
  'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa',
  'OPERATING', 'COD_CREDIT', 2500000, 'ORDER_DELIVERY', gen_random_uuid(),
  'ORD-2026-001', now() - interval '6 days', now() - interval '6 days', 'cod:ORD-2026-001', now() - interval '6 days'
),
(
  '22222222-2222-4222-a222-000000000002',
  'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa',
  'OPERATING', 'COD_CREDIT', 3800000, 'ORDER_DELIVERY', gen_random_uuid(),
  'ORD-2026-002', now() - interval '5 days', now() - interval '5 days', 'cod:ORD-2026-002', now() - interval '5 days'
),
(
  '22222222-2222-4222-a222-000000000003',
  'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa',
  'OPERATING', 'COD_CREDIT', 1650000, 'ORDER_DELIVERY', gen_random_uuid(),
  'ORD-2026-003', now() - interval '4 days', now() - interval '4 days', 'cod:ORD-2026-003', now() - interval '4 days'
),
(
  '22222222-2222-4222-a222-000000000004',
  'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa',
  'OPERATING', 'COD_CREDIT', 2100000, 'ORDER_DELIVERY', gen_random_uuid(),
  'ORD-2026-004', now() - interval '3 days', now() - interval '3 days', 'cod:ORD-2026-004', now() - interval '3 days'
),
(
  '22222222-2222-4222-a222-000000000005',
  'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa',
  'OPERATING', 'CLAIM_CREDIT', 350000, 'CLAIM_SETTLEMENT', gen_random_uuid(),
  'CLM-2026-001', now() - interval '3 days', now() - interval '3 days', 'claim:CLM-2026-001', now() - interval '3 days'
),
(
  '22222222-2222-4222-a222-000000000006',
  'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa',
  'OPERATING', 'FEE', -180000, 'FULFILLMENT_CHARGE', gen_random_uuid(),
  'FULFILL-W42', now() - interval '2 days', now() - interval '2 days', 'fee:fulfill-w42', now() - interval '2 days'
),
(
  '22222222-2222-4222-a222-000000000007',
  'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa',
  'OPERATING', 'FEE', -325000, 'CARRIER_SHIPPING', gen_random_uuid(),
  'SHIP-W42', now() - interval '2 days', now() - interval '2 days', 'fee:ship-w42', now() - interval '2 days'
),
(
  '22222222-2222-4222-a222-000000000008',
  'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa',
  'OPERATING', 'FEE', -120000, 'STORAGE_CHARGE', gen_random_uuid(),
  'STORAGE-W42', now() - interval '1 day', now() - interval '1 day', 'fee:storage-w42', now() - interval '1 day'
);

-- 5. Create Payout Statement in DRAFT status
INSERT INTO payout_statements(
  id, tenant_id, period_start, period_end, revision, status,
  review_deadline_at, eligible_amount_vnd, version, cutoff_at,
  opening_balance_vnd, closing_balance_vnd, created_at, updated_at
) VALUES (
  'e1a2b3c4-d5e6-4a7b-8c9d-0e1f2a3b4c5d',
  'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa',
  '2026-10-13',
  '2026-10-19',
  1,
  'DRAFT',
  now() + interval '6 days',
  9775000,
  1,
  now() - interval '12 hours',
  0,
  9775000,
  now() - interval '12 hours',
  now() - interval '12 hours'
);

-- 6. Insert Payout Lines with line_status = 'ELIGIBLE'
INSERT INTO payout_lines(
  id, tenant_id, statement_id, ledger_entry_id, included_amount_vnd, line_status, allocation_key, created_at, updated_at
) VALUES
(
  gen_random_uuid(), 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e1a2b3c4-d5e6-4a7b-8c9d-0e1f2a3b4c5d',
  '22222222-2222-4222-a222-000000000001', 2500000, 'ELIGIBLE', 'line-001', now() - interval '12 hours', now() - interval '12 hours'
),
(
  gen_random_uuid(), 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e1a2b3c4-d5e6-4a7b-8c9d-0e1f2a3b4c5d',
  '22222222-2222-4222-a222-000000000002', 3800000, 'ELIGIBLE', 'line-002', now() - interval '12 hours', now() - interval '12 hours'
),
(
  gen_random_uuid(), 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e1a2b3c4-d5e6-4a7b-8c9d-0e1f2a3b4c5d',
  '22222222-2222-4222-a222-000000000003', 1650000, 'ELIGIBLE', 'line-003', now() - interval '12 hours', now() - interval '12 hours'
),
(
  gen_random_uuid(), 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e1a2b3c4-d5e6-4a7b-8c9d-0e1f2a3b4c5d',
  '22222222-2222-4222-a222-000000000004', 2100000, 'ELIGIBLE', 'line-004', now() - interval '12 hours', now() - interval '12 hours'
),
(
  gen_random_uuid(), 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e1a2b3c4-d5e6-4a7b-8c9d-0e1f2a3b4c5d',
  '22222222-2222-4222-a222-000000000005', 350000, 'ELIGIBLE', 'line-005', now() - interval '12 hours', now() - interval '12 hours'
),
(
  gen_random_uuid(), 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e1a2b3c4-d5e6-4a7b-8c9d-0e1f2a3b4c5d',
  '22222222-2222-4222-a222-000000000006', -180000, 'ELIGIBLE', 'line-006', now() - interval '12 hours', now() - interval '12 hours'
),
(
  gen_random_uuid(), 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e1a2b3c4-d5e6-4a7b-8c9d-0e1f2a3b4c5d',
  '22222222-2222-4222-a222-000000000007', -325000, 'ELIGIBLE', 'line-007', now() - interval '12 hours', now() - interval '12 hours'
),
(
  gen_random_uuid(), 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e1a2b3c4-d5e6-4a7b-8c9d-0e1f2a3b4c5d',
  '22222222-2222-4222-a222-000000000008', -120000, 'ELIGIBLE', 'line-008', now() - interval '12 hours', now() - interval '12 hours'
);

-- 7. Transition Statement to SENT status so Seller can review, confirm, or dispute immediately!
SET LOCAL app.actor_scope = 'PLATFORM';
SET LOCAL app.platform_user = '6b951a11-af5b-4b46-afa2-a95b45126c73';
SET LOCAL app.orca_action = 'finance.create';
SET LOCAL app.current_tenant = 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa';

UPDATE payout_statements
SET status = 'SENT',
    sent_at = now() - interval '6 hours',
    version = version + 1
WHERE id = 'e1a2b3c4-d5e6-4a7b-8c9d-0e1f2a3b4c5d';

UPDATE payout_lines
SET line_status = 'CONFIRMED'
WHERE statement_id = 'e1a2b3c4-d5e6-4a7b-8c9d-0e1f2a3b4c5d';

COMMIT;

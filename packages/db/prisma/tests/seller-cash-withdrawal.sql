-- Run after orca-invariants.sql on the disposable PostgreSQL instance.
BEGIN;

SELECT '00000100-0000-0000-0000-000000000001' AS seller,
       '00000200-0000-0000-0000-000000000001' AS owner_id,
       '00000300-0000-0000-0000-000000000005' AS accountant_id,
       '00006700-0000-4000-8000-000000000001' AS bank_id,
       '00006700-0000-4000-8000-000000000002' AS withdrawal_id \gset
SELECT 'tenants/' || :'seller' || '/contracts/00006700-0000-4000-8000-000000000003/withdrawal-'
 || :'withdrawal_id' || '-00006700-0000-4000-8000-000000000004.pdf' AS evidence_key \gset

INSERT INTO seller_ledger_entries(id,tenant_id,account_kind,entry_type,signed_amount_vnd,source_type,
 source_id,component_key,effective_at,posted_at,evidence_ref)
VALUES (gen_random_uuid(),:'seller','OPERATING','COD_CREDIT',1000,'TEST_WITHDRAWAL_COD',
 gen_random_uuid(),'COD',now(),now(),'synthetic-withdrawal-cod');
INSERT INTO payout_disputes(id,tenant_id,payout_line_id,disputed_amount_vnd,reason,status,updated_at)
SELECT gen_random_uuid(),tenant_id,id,80,'Synthetic dispute','OPEN',now()
 FROM payout_lines WHERE tenant_id=:'seller' AND allocation_key='PAYOUT-1';
INSERT INTO platform_users(id,email,password_hash,full_name,updated_at)
VALUES ('00006700-0000-4000-8000-000000000005','cash-withdrawal-second-accountant@example.test','synthetic','Second Accountant',now());
INSERT INTO platform_user_roles(id,platform_user_id,role_id,created_at,updated_at)
SELECT gen_random_uuid(),'00006700-0000-4000-8000-000000000005',id,now(),now()
 FROM roles WHERE code='ORCA_ACCOUNTANT';

SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','TENANT',true),
       set_config('app.orca_action','cash_withdrawal.create',true),
       set_config('app.current_tenant',:'seller',true),
       set_config('app.seller_user',:'owner_id',true),
       set_config('app.platform_user','',true);
SELECT orca_test_assert(public.orca_cash_withdrawal_lock_tenant(:'seller')
 AND NOT public.orca_cash_withdrawal_lock_tenant('00000100-0000-0000-0000-000000000002'),
 'The seller can lock only its own tenant for finance writes');

INSERT INTO seller_payout_accounts(id,tenant_id,created_by_user_id,operation_key,bank_name,account_holder,account_number)
VALUES (:'bank_id',:'seller',:'owner_id',gen_random_uuid(),'Test Bank','Synthetic Holder','00123456');

SELECT orca_test_error(format(
 'INSERT INTO seller_cash_withdrawals(id,tenant_id,bank_account_id,created_by_user_id,operation_key,amount_vnd) VALUES (%L,%L,%L,%L,gen_random_uuid(),500)',
 :'withdrawal_id',:'seller',:'bank_id',:'owner_id'), '23514','Owner cannot request withdrawal to an unverified bank account');
SELECT orca_test_assert(
 public.orca_seller_cash_withdrawal_owner(tenant_id)
 AND public.orca_resource_allowed('finance',tenant_id,NULL,'read') IS NOT TRUE,
 'Owner writes do not widen access to other finance resources'
) FROM seller_payout_accounts WHERE id=:'bank_id';
SELECT orca_test_assert(
 (SELECT sum(signed_amount_vnd)=1100 FROM seller_ledger_entries WHERE tenant_id=:'seller')
 AND EXISTS(SELECT FROM payout_statements WHERE tenant_id=:'seller')
 AND EXISTS(SELECT FROM payout_lines WHERE tenant_id=:'seller')
 AND (SELECT sum(disputed_amount_vnd)=80 FROM payout_disputes WHERE tenant_id=:'seller'),
 'Owner request transaction can read all scoped balance inputs'
);

SELECT set_config('app.actor_scope','PLATFORM',true),
       set_config('app.orca_action','finance.read',true),
       set_config('app.current_tenant','',true),
       set_config('app.seller_user','',true),
       set_config('app.platform_user',:'accountant_id',true);
SELECT orca_test_assert(EXISTS(SELECT FROM seller_payout_accounts WHERE id=:'bank_id'),
 'The accountant queue can see seller bank registrations');
SELECT orca_test_assert(EXISTS(SELECT FROM seller_payout_accounts WHERE id=:'bank_id' AND status='PENDING'),
 'An owner registration starts pending');

SELECT set_config('app.orca_action','finance.create',true),set_config('app.current_tenant',:'seller',true);
UPDATE seller_payout_accounts
 SET status='VERIFIED', decided_at=now(), decided_by_platform_user_id=:'accountant_id'
 WHERE id=:'bank_id';
SELECT orca_test_error(format('UPDATE seller_payout_accounts SET account_number=%L WHERE id=%L',
 '12345678', :'bank_id'), '23514','Verified bank account details cannot be changed');

SELECT set_config('app.actor_scope','TENANT',true),
       set_config('app.orca_action','cash_withdrawal.create',true),
       set_config('app.seller_user',:'owner_id',true),
       set_config('app.platform_user','',true);
INSERT INTO seller_cash_withdrawals(id,tenant_id,bank_account_id,created_by_user_id,operation_key,amount_vnd)
VALUES (:'withdrawal_id',:'seller',:'bank_id',:'owner_id',gen_random_uuid(),500);
SELECT orca_test_assert(EXISTS(SELECT FROM seller_cash_withdrawals WHERE id=:'withdrawal_id' AND status='REQUESTED'),
 'Verified bank registration allows an own-seller request');
SELECT set_config('app.orca_action','finance.read',true);
SELECT orca_test_assert((SELECT has_open_statements FROM public.orca_closeout_snapshot(:'seller')),
 'Contract closeout waits for a pending withdrawal');
SELECT set_config('app.current_tenant','00000100-0000-0000-0000-000000000002',true),
       set_config('app.seller_user','00000200-0000-0000-0000-000000000003',true);
SELECT orca_test_assert(NOT EXISTS(SELECT FROM seller_cash_withdrawals WHERE id=:'withdrawal_id'),
 'Another seller cannot read the withdrawal');

SELECT set_config('app.actor_scope','PLATFORM',true),
       set_config('app.orca_action','finance.create',true),
       set_config('app.current_tenant',:'seller',true),
       set_config('app.seller_user','',true),
       set_config('app.platform_user',:'accountant_id',true);
UPDATE seller_cash_withdrawals SET status='APPROVED', approved_at=now(), approved_by_platform_user_id=:'accountant_id'
 WHERE id=:'withdrawal_id';
SELECT orca_test_assert(NOT EXISTS(SELECT FROM seller_ledger_entries WHERE source_id=:'withdrawal_id'),
 'Approval alone does not debit the operating ledger');
SELECT orca_test_assert(
 (SELECT sum(signed_amount_vnd)=1100 FROM seller_ledger_entries WHERE tenant_id=:'seller')
 AND EXISTS(SELECT FROM payout_statements WHERE tenant_id=:'seller')
 AND EXISTS(SELECT FROM payout_lines WHERE tenant_id=:'seller')
 AND (SELECT sum(disputed_amount_vnd)=80 FROM payout_disputes WHERE tenant_id=:'seller'),
 'Accountant decision transaction can read all scoped balance inputs'
);
SELECT orca_test_error(format(
 'INSERT INTO payout_transfers(id,tenant_id,statement_id,transfer_kind,bank_source_namespace,bank_reference,amount_vnd,status,updated_at) VALUES (gen_random_uuid(),%L,%L,%L,%L,%L,500,%L,now())',
 :'seller','00000920-0000-0000-0000-000000000001','WEEKLY','ORCA_MANUAL_BANK','TEST-RETIRED-REFERENCE','PREPARED'),
 '23514','The application principal cannot create a statement transfer');

SET CONSTRAINTS seller_cash_withdrawal_paid_commit IMMEDIATE;
SELECT orca_test_error(format(
 'UPDATE seller_cash_withdrawals SET status=%L,decided_at=now(),decided_by_platform_user_id=%L,bank_reference=%L,transferred_at=now(),evidence_key=%L WHERE id=%L',
 'PAID',:'accountant_id','TEST-CASH-REFERENCE',:'evidence_key',:'withdrawal_id'),
 '23514','A confirmed withdrawal cannot commit without its matching ledger debit');
SET CONSTRAINTS seller_cash_withdrawal_paid_commit DEFERRED;

SELECT set_config('app.platform_user','00006700-0000-4000-8000-000000000005',true);
SELECT orca_test_error(format(
 'UPDATE seller_cash_withdrawals SET status=%L,decided_at=now(),decided_by_platform_user_id=%L,reason=%L WHERE id=%L',
 'FAILED','00006700-0000-4000-8000-000000000005','Synthetic failure',:'withdrawal_id'),
 '23514','A second Accountant cannot report a terminal outcome for the assigned transfer');
SELECT set_config('app.platform_user',:'accountant_id',true);

UPDATE seller_cash_withdrawals
 SET status='PAID', decided_at=now(), decided_by_platform_user_id=:'accountant_id',
     bank_reference='TEST-CASH-REFERENCE', transferred_at=now(), evidence_key=:'evidence_key'
 WHERE id=:'withdrawal_id';
INSERT INTO seller_ledger_entries(id,tenant_id,account_kind,entry_type,signed_amount_vnd,source_type,
 source_id,component_key,effective_at,posted_at,evidence_ref)
VALUES (gen_random_uuid(),:'seller','OPERATING','PAYOUT',-500,'CASH_WITHDRAWAL',
 :'withdrawal_id','CASH_WITHDRAWAL',now(),now(),:'evidence_key');
SET CONSTRAINTS seller_cash_withdrawal_paid_commit IMMEDIATE;
SELECT orca_test_assert((SELECT count(*)=1 FROM seller_ledger_entries WHERE source_id=:'withdrawal_id'),
 'The paid withdrawal has one matching debit');
SELECT orca_test_assert(NOT (SELECT has_open_statements FROM public.orca_closeout_snapshot(:'seller')),
 'Paid withdrawal and ordinary statement review do not block closeout as open statements');
SELECT orca_test_error(format(
 'INSERT INTO payout_transfers(id,tenant_id,transfer_kind,bank_source_namespace,bank_reference,amount_vnd,status,updated_at) VALUES (gen_random_uuid(),%L,%L,%L,%L,500,%L,now())',
 :'seller','CLOSEOUT','ORCA_MANUAL_BANK','test-cash-reference','PREPARED'),
 '23505','One normalized reference cannot be recorded as a withdrawal and closeout transfer');

RESET SESSION AUTHORIZATION;
ROLLBACK;

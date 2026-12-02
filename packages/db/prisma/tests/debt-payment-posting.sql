-- Synthetic debt payment, from quote through authenticated evidence and reconciliation.
-- Run after orca-invariants.sql on the disposable SQL test database.
BEGIN;
INSERT INTO tenants(id,name,slug,updated_at)
VALUES ('00006600-0000-4000-8000-000000000001','Debt payment fixture','debt-payment-fixture',now());
INSERT INTO users(id,tenant_id,email,password_hash,full_name,updated_at)
VALUES ('00006600-0000-4000-8000-000000000002','00006600-0000-4000-8000-000000000001',
 'debt-owner@example.test','synthetic','Debt Owner',now());
INSERT INTO user_roles(user_id,role_id,tenant_id,created_at,updated_at)
SELECT '00006600-0000-4000-8000-000000000002',id,'00006600-0000-4000-8000-000000000001',now(),now()
FROM roles WHERE code='SELLER_OWNER';
INSERT INTO seller_contracts(id,tenant_id,agreement_version_ref,plan_version_id,service_tariff_version_id,
 freight_tariff_version_id,effective_from,deposit_required_vnd,credit_limit_vnd,claim_cap_vnd,updated_at,
 contract_kind,status)
VALUES ('00006600-0000-4000-8000-000000000003','00006600-0000-4000-8000-000000000001','DEBT-TEST',
 '00000911-0000-0000-0000-000000000001','00000912-0000-0000-0000-000000000001',
 '00000913-0000-0000-0000-000000000001',current_date,3000000,5000000,1000,now(),'STANDARD','DRAFT');
INSERT INTO invoices(id,tenant_id,contract_id,invoice_no,period_key,due_on,total_vnd,updated_at,document_type,status)
VALUES ('00006600-0000-4000-8000-000000000004','00006600-0000-4000-8000-000000000001',
 '00006600-0000-4000-8000-000000000003','SUB-2099-12-DEBTTEST','2099-12',current_date+7,4000000,now(),'PLAN','DRAFT');
INSERT INTO payment_obligations(id,tenant_id,contract_id,invoice_id,period_key,amount_due_vnd,due_on,source_reference,updated_at,purpose,status)
VALUES ('00006600-0000-4000-8000-000000000005','00006600-0000-4000-8000-000000000001',
 '00006600-0000-4000-8000-000000000003','00006600-0000-4000-8000-000000000004','2099-12',4000000,
 current_date+7,'SUBSCRIPTION:DEBTTEST',now(),'PLAN_FEE','OPEN');
UPDATE invoices SET status='ISSUED',issued_at=now() WHERE id='00006600-0000-4000-8000-000000000004';
INSERT INTO seller_ledger_entries(id,tenant_id,account_kind,entry_type,signed_amount_vnd,source_type,
 source_id,component_key,effective_at,posted_at,evidence_ref)
VALUES
 ('00006600-0000-4000-8000-000000000006','00006600-0000-4000-8000-000000000001','OPERATING','FEE',
 -4000000,'SUBSCRIPTION','00006600-0000-4000-8000-000000000004','2099-12',now(),now(),'BILL'),
 ('00006600-0000-4000-8000-000000000007','00006600-0000-4000-8000-000000000001','OPERATING','FEE',
 -187698,'DEBT_TEST_FREIGHT',gen_random_uuid(),'FREIGHT',now(),now(),'FREIGHT'),
 ('00006600-0000-4000-8000-000000000008','00006600-0000-4000-8000-000000000001','OPERATING','COD_CREDIT',
 104000,'DEBT_TEST_COD',gen_random_uuid(),'COD',now(),now(),'COD'),
 ('00006600-0000-4000-8000-000000000009','00006600-0000-4000-8000-000000000001','DEPOSIT','PAYMENT',
 3000000,'DEBT_TEST_DEPOSIT',gen_random_uuid(),'DEPOSIT',now(),now(),'DEPOSIT');

SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','TENANT',true),set_config('app.orca_action','finance.read',true),
 set_config('app.seller_user','00006600-0000-4000-8000-000000000002',true),set_config('app.platform_user','',true),
 set_config('app.current_tenant','00006600-0000-4000-8000-000000000001',true);
SELECT orca_create_debt_payment('00006600-0000-4000-8000-000000000001','00006600-0000-4000-8000-000000000011') AS debt_id \gset
SELECT reference AS debt_ref FROM seller_debt_payments WHERE id=:'debt_id' \gset
SELECT orca_test_assert(orca_create_debt_payment('00006600-0000-4000-8000-000000000001',
 '00006600-0000-4000-8000-000000000012')=:'debt_id'::uuid,'Repeated quote for the same debt reuses its payment reference');
SELECT orca_test_assert(amount_vnd=4083698 AND lines @> '[{"kind":"INVOICE","invoiceNo":"SUB-2099-12-DEBTTEST","amountVnd":"4000000"},{"kind":"LEDGER","amountVnd":"187698"},{"kind":"LEDGER","amountVnd":"-104000"}]'::jsonb
 AND jsonb_array_length(lines)=3,'Bill shows the exact invoice, fee and COD credit without duplicating any entry')
FROM seller_debt_payments WHERE id=:'debt_id';
SELECT orca_test_assert(NOT has_table_privilege(current_user,'seller_debt_payments','UPDATE')
 AND NOT has_table_privilege(current_user,'seller_debt_payment_operations','SELECT'),'Application principals cannot directly change requests or read replay keys');
SELECT set_config('app.seller_user','00000200-0000-0000-0000-000000000003',true),
 set_config('app.current_tenant','00000100-0000-0000-0000-000000000002',true);
SELECT orca_test_assert(NOT EXISTS(SELECT FROM seller_debt_payments WHERE id=:'debt_id'),'A different owner cannot read the bill');

SELECT set_config('app.actor_scope','SEPAY_WEBHOOK',true),set_config('app.orca_action','sepay_webhook.create',true),
 set_config('app.current_tenant','',true),set_config('app.seller_user','',true),
 set_config('app.sepay_environment','SANDBOX',true),set_config('app.sepay_merchant','ACC-DEBT-TEST',true),
 set_config('app.sepay_event_ref','debt-test-first',true);
INSERT INTO payment_notifications(id,provider,environment,merchant_ref,external_notification_ref,authenticated,
 payload_hash,masked_payload,received_at,processing_state)
VALUES ('00006600-0000-4000-8000-000000000010','SEPAY','SANDBOX','ACC-DEBT-TEST','debt-test-first',true,
 repeat('a',64),jsonb_build_object('amountVnd','4083698','content','ORCA'||replace(:'debt_ref','-','')),now(),'VERIFIED');
SELECT orca_test_assert(orca_sepay_post_receipt('00006600-0000-4000-8000-000000000010')='POSTED','Verified exact transfer pays the full debt');
SELECT orca_test_assert(orca_sepay_post_receipt('00006600-0000-4000-8000-000000000010')='POSTED','Verified retry is idempotent');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert(sum(signed_amount_vnd) FILTER (WHERE account_kind='OPERATING')=0
 AND sum(signed_amount_vnd) FILTER (WHERE account_kind='DEPOSIT')=3000000
 AND count(*) FILTER (WHERE entry_type='PAYMENT' AND account_kind='OPERATING')=1,
 'The balance clears with one ledger credit and the deposit remains available')
FROM seller_ledger_entries WHERE tenant_id='00006600-0000-4000-8000-000000000001';
SELECT orca_test_assert(status='SATISFIED','The four million VND invoice is fully allocated')
FROM payment_obligations WHERE id='00006600-0000-4000-8000-000000000005';
SELECT orca_test_assert(status='POSTED' AND posted_lines=lines AND posted_amount_vnd=4083698,
 'The exact posted bill can be reopened') FROM seller_debt_payments WHERE id=:'debt_id';

SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.sepay_event_ref','debt-test-second',true);
INSERT INTO payment_notifications(id,provider,environment,merchant_ref,external_notification_ref,authenticated,
 payload_hash,masked_payload,received_at,processing_state)
VALUES ('00006600-0000-4000-8000-000000000013','SEPAY','SANDBOX','ACC-DEBT-TEST','debt-test-second',true,
 repeat('b',64),jsonb_build_object('amountVnd','1000','content','ORCA'||replace(:'debt_ref','-','')),now(),'VERIFIED');
SELECT orca_test_assert(orca_sepay_post_receipt('00006600-0000-4000-8000-000000000013')='UNMATCHED',
 'A different bank transaction using the same reference awaits accounting review');
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.orca_action','finance.create',true),
 set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true);
SELECT (orca_sepay_match_debt('00006600-0000-4000-8000-000000000013',:'debt_ref')->>'debtPaymentId') AS extra_id \gset
SELECT orca_test_assert(orca_sepay_match_debt('00006600-0000-4000-8000-000000000013',:'debt_ref')->>'debtPaymentId'=:'extra_id',
 'Retry of the second receipt returns the same result');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert(source_payment_id=:'debt_id'::uuid AND posted_amount_vnd=1000
 AND posted_lines @> '[{"sourceType":"OPERATING_OVERPAYMENT","amountVnd":"1000"}]'::jsonb,
 'Second verified receipt is tracked as operating overpayment on the original reference')
FROM seller_debt_payments WHERE id=:'extra_id';

INSERT INTO seller_ledger_entries(id,tenant_id,account_kind,entry_type,signed_amount_vnd,source_type,source_id,
 component_key,effective_at,posted_at,evidence_ref)
VALUES (gen_random_uuid(),'00006600-0000-4000-8000-000000000001','OPERATING','FEE',-1500,'DEBT_TEST_FREIGHT',
 gen_random_uuid(),'FREIGHT',now(),now(),'FREIGHT');
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','TENANT',true),set_config('app.orca_action','finance.read',true),
 set_config('app.current_tenant','00006600-0000-4000-8000-000000000001',true),
 set_config('app.seller_user','00006600-0000-4000-8000-000000000002',true),
 set_config('app.platform_user','',true);
SELECT orca_create_debt_payment('00006600-0000-4000-8000-000000000001','00006600-0000-4000-8000-000000000014') AS partial_id \gset
SELECT reference AS partial_ref FROM seller_debt_payments WHERE id=:'partial_id' \gset
SELECT set_config('app.actor_scope','SEPAY_WEBHOOK',true),set_config('app.orca_action','sepay_webhook.create',true),
 set_config('app.current_tenant','',true),set_config('app.seller_user','',true),set_config('app.sepay_event_ref','debt-test-short',true);
INSERT INTO payment_notifications(id,provider,environment,merchant_ref,external_notification_ref,authenticated,
 payload_hash,masked_payload,received_at,processing_state)
VALUES ('00006600-0000-4000-8000-000000000015','SEPAY','SANDBOX','ACC-DEBT-TEST','debt-test-short',true,
 repeat('c',64),jsonb_build_object('amountVnd','200','content','ORCA'||replace(:'partial_ref','-','')),now(),'VERIFIED');
SELECT orca_test_assert(orca_sepay_post_receipt('00006600-0000-4000-8000-000000000015')='UNMATCHED',
 'The webhook leaves a short transfer to the Accountant');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert(status='REVIEW' AND amount_vnd=500 AND receipt_id IS NULL,
 'A transfer under review does not change balances or offer an active QR')
FROM seller_debt_payments WHERE id=:'partial_id';
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.orca_action','finance.create',true),
 set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true);
SELECT orca_test_assert(orca_sepay_match_debt('00006600-0000-4000-8000-000000000015',:'partial_ref')->>'amountVnd'='200',
 'An Accountant can allocate the verified partial payment when the debt is ledger-only');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert(sum(signed_amount_vnd)=-300,'Partial payment leaves the unpaid amount collectible')
FROM seller_ledger_entries WHERE tenant_id='00006600-0000-4000-8000-000000000001' AND account_kind='OPERATING';
ROLLBACK;

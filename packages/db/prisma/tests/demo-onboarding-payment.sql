-- Reuses only synthetic orca-invariants fixtures in the disposable DB.
BEGIN;
SELECT set_config('app.actor_scope','',true),set_config('app.orca_action','',true);
INSERT INTO seller_contracts(id,tenant_id,agreement_version_ref,plan_version_id,service_tariff_version_id,freight_tariff_version_id,effective_from,deposit_required_vnd,credit_limit_vnd,claim_cap_vnd,updated_at,contract_kind,status,confirmed_by_platform_user_id,confirmed_at,signed_evidence_key)
 VALUES('00000980-0000-0000-0000-000000000001','00000100-0000-0000-0000-000000000001','MOCK-TEST','00000911-0000-0000-0000-000000000001','00000912-0000-0000-0000-000000000001','00000913-0000-0000-0000-000000000001',current_date,300,5000000,1000,now(),'CUSTOM','CONFIRMED','00000300-0000-0000-0000-000000000001',now(),'synthetic-signed.pdf');
UPDATE tenants SET service_status='PENDING_ACTIVATION',current_contract_id='00000980-0000-0000-0000-000000000001' WHERE id='00000100-0000-0000-0000-000000000001';
INSERT INTO invoices(id,tenant_id,contract_id,invoice_no,period_key,due_on,total_vnd,updated_at,document_type,status)
 VALUES('00000980-0000-0000-0000-000000000002','00000100-0000-0000-0000-000000000001','00000980-0000-0000-0000-000000000001','MOCK-TEST','INITIAL:00000980-0000-0000-0000-000000000001',current_date+7,400,now(),'ONBOARDING','DRAFT');
INSERT INTO payment_obligations(id,tenant_id,contract_id,invoice_id,period_key,amount_due_vnd,due_on,source_reference,updated_at,purpose,status) VALUES
 ('00000980-0000-0000-0000-000000000003','00000100-0000-0000-0000-000000000001','00000980-0000-0000-0000-000000000001','00000980-0000-0000-0000-000000000002','INITIAL:00000980-0000-0000-0000-000000000001',100,current_date+7,'MOCK-FEE',now(),'PLAN_FEE','OPEN'),
 ('00000980-0000-0000-0000-000000000004','00000100-0000-0000-0000-000000000001','00000980-0000-0000-0000-000000000001','00000980-0000-0000-0000-000000000002','INITIAL:00000980-0000-0000-0000-000000000001',300,current_date+7,'MOCK-DEPOSIT',now(),'DEPOSIT','OPEN');
UPDATE invoices SET status='ISSUED',issued_at=now() WHERE id='00000980-0000-0000-0000-000000000002';
SET LOCAL ROLE app_user;
SELECT set_config('app.actor_scope','TENANT',true),set_config('app.seller_user','00000200-0000-0000-0000-000000000001',true),set_config('app.platform_user','',true),set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),set_config('app.orca_action','demo_payment.create',true),set_config('app.demo_payment_contract','00000980-0000-0000-0000-000000000001',true);
SELECT orca_test_assert(NOT orca_resource_allowed('finance','00000100-0000-0000-0000-000000000002',NULL,'create'),'Mock payment denies a foreign seller');
SELECT orca_test_error('INSERT INTO payment_transactions(id,tenant_id,provider,environment,merchant_ref,internal_reference,amount_vnd,currency,status,verified_at,provider_transaction_id,evidence_key,updated_at) VALUES(''00000980-0000-0000-0000-000000000005'',''00000100-0000-0000-0000-000000000001'',''BANK'',''PRODUCTION'',''ORCA-DEMO'',''FORGED'',400,''VND'',''VERIFIED'',now(),''FORGED'',''fake'',now())','42501','Mock context cannot produce real bank evidence');
INSERT INTO payment_transactions(id,tenant_id,provider,environment,merchant_ref,internal_reference,amount_vnd,currency,status,verified_at,provider_transaction_id,evidence_key,updated_at)
 VALUES('00000980-0000-0000-0000-000000000005','00000100-0000-0000-0000-000000000001','MOCK','SANDBOX','ORCA-DEMO','MOCK-ONBOARDING:00000980-0000-0000-0000-000000000001',400,'VND','VERIFIED',now(),'MOCK-ONBOARDING:00000980-0000-0000-0000-000000000001','mock:00000980-0000-0000-0000-000000000001',now());
INSERT INTO payment_allocations(id,tenant_id,payment_transaction_id,payment_obligation_id,amount_vnd,allocation_reference)
 VALUES('00000980-0000-0000-0000-000000000006','00000100-0000-0000-0000-000000000001','00000980-0000-0000-0000-000000000005','00000980-0000-0000-0000-000000000003',100,'MOCK-FEE');
SELECT orca_test_error('UPDATE tenants SET service_status=''ACTIVE'',service_version=service_version+1,service_activated_at=now() WHERE id=''00000100-0000-0000-0000-000000000001''','23514','Mock payment still requires the deposit');
INSERT INTO payment_allocations(id,tenant_id,payment_transaction_id,payment_obligation_id,amount_vnd,allocation_reference)
 VALUES('00000980-0000-0000-0000-000000000007','00000100-0000-0000-0000-000000000001','00000980-0000-0000-0000-000000000005','00000980-0000-0000-0000-000000000004',300,'MOCK-DEPOSIT');
UPDATE payment_obligations SET status='SATISFIED' WHERE id IN ('00000980-0000-0000-0000-000000000003','00000980-0000-0000-0000-000000000004');
INSERT INTO seller_ledger_entries(id,tenant_id,account_kind,entry_type,signed_amount_vnd,source_type,source_id,component_key,effective_at,posted_at,evidence_ref) VALUES
 ('00000980-0000-0000-0000-000000000008','00000100-0000-0000-0000-000000000001','OPERATING','PAYMENT',100,'MOCK_ONBOARDING','00000980-0000-0000-0000-000000000005','PLAN_FEE',now(),now(),'mock:00000980-0000-0000-0000-000000000001'),
 ('00000980-0000-0000-0000-000000000009','00000100-0000-0000-0000-000000000001','DEPOSIT','PAYMENT',300,'MOCK_ONBOARDING','00000980-0000-0000-0000-000000000005','DEPOSIT',now(),now(),'mock:00000980-0000-0000-0000-000000000001');
UPDATE tenants SET service_status='ACTIVE',service_version=service_version+1,service_activated_at=now() WHERE id='00000100-0000-0000-0000-000000000001';
SELECT orca_test_assert((SELECT service_status='ACTIVE' FROM tenants WHERE id='00000100-0000-0000-0000-000000000001'),'Mock payment persists ACTIVE through restricted Owner RLS');
SELECT orca_test_error('UPDATE tenants SET name=''Forged'' WHERE id=''00000100-0000-0000-0000-000000000001''','42501','Mock payment cannot edit seller metadata');
SELECT set_config('app.seller_user','00000200-0000-0000-0000-000000000002',true);
SELECT orca_test_assert(NOT orca_resource_allowed('finance','00000100-0000-0000-0000-000000000001',NULL,'create'),'Seller Staff cannot post mock funds');
RESET ROLE;
ROLLBACK;

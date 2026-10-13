-- SS-990 signing isolation. Synthetic fixtures from orca-invariants.sql; disposable DB only.
BEGIN;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000001',true),set_config('app.seller_user','',true),set_config('app.orca_action','tariff.create',true),set_config('app.current_tenant','',true);
SET LOCAL ROLE app_user;
INSERT INTO commercial_agreements(id,version_ref,plan_version_id,service_tariff_version_id,freight_tariff_version_id,template_id,signer_role,provider_owner_email,template_hash,original_pdf_key,deposit_required_vnd,credit_limit_vnd,claim_cap_vnd,published_at,published_by_platform_user_id)
 VALUES('00000990-0000-0000-0000-000000000001','SS990-TEST-V1','00000911-0000-0000-0000-000000000001','00000912-0000-0000-0000-000000000001','00000913-0000-0000-0000-000000000001',repeat('a',40),'Role 1','sender@example.test',repeat('b',64),'synthetic-original.pdf',300,5000000,1000000,now(),'00000300-0000-0000-0000-000000000001');
SELECT orca_test_error('UPDATE commercial_agreements SET credit_limit_vnd=1 WHERE id=''00000990-0000-0000-0000-000000000001''','23514','SS-990 published agreement amounts are immutable');
SELECT set_config('app.actor_scope','TENANT',true),set_config('app.seller_user','00000200-0000-0000-0000-000000000001',true),set_config('app.platform_user','',true),set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),set_config('app.orca_action','contract.create',true);
INSERT INTO seller_contracts(id,tenant_id,agreement_id,agreement_version_ref,plan_version_id,service_tariff_version_id,freight_tariff_version_id,effective_from,deposit_required_vnd,credit_limit_vnd,claim_cap_vnd,updated_at,contract_kind,status)
 VALUES('00000994-0000-0000-0000-000000000001','00000100-0000-0000-0000-000000000001','00000990-0000-0000-0000-000000000001','SS990-TEST-V1','00000911-0000-0000-0000-000000000001','00000912-0000-0000-0000-000000000001','00000913-0000-0000-0000-000000000001',current_date,300,5000000,1000000,now(),'STANDARD','DRAFT');
INSERT INTO contract_signing_requests(id,tenant_id,contract_id,created_by_user_id,operation_key,snapshot,snapshot_hash,signer_email,signer_role,provider_environment,template_id,updated_at)
 VALUES('00000991-0000-0000-0000-000000000001','00000100-0000-0000-0000-000000000001','00000994-0000-0000-0000-000000000001','00000200-0000-0000-0000-000000000001','SS990-TEST-OP','{}',repeat('c',64),'owner@example.test','Role 1','https://api-eval.signnow.com',repeat('a',40),now());
SELECT set_config('app.orca_action','contract.update',true);
SELECT orca_test_error('UPDATE contract_signing_requests SET status=''COMPLETED'',signed_pdf_key=''fake.pdf'',signed_pdf_hash=''fake'',history_key=''fake.json'',history_hash=''fake'',completed_at=now()','42501','SS-990 human cannot forge provider completion');
SELECT orca_test_error('UPDATE seller_contracts SET status=''ACCEPTED'',accepted_by_user_id=''00000200-0000-0000-0000-000000000001'',accepted_at=now(),signed_evidence_key=''fake.pdf'' WHERE id=''00000994-0000-0000-0000-000000000001''','23514','SS-990 acceptance requires verified immutable evidence');
SELECT set_config('app.orca_action','contract.read',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM service_plan_versions),'SS-990 quota plan must use tariff read rather than contract read');
SELECT orca_test_assert(orca_resource_allowed('inventory','00000100-0000-0000-0000-000000000001',NULL,'read'),'SS-990 Owner quota can read own stock aggregates');
SELECT orca_test_assert(NOT orca_resource_allowed('inventory','00000100-0000-0000-0000-000000000002',NULL,'read'),'SS-990 quota read does not include another seller stock');
SELECT orca_test_assert(NOT orca_resource_allowed('orders','00000100-0000-0000-0000-000000000002',NULL,'read'),'SS-990 quota read does not include another seller orders');
SELECT set_config('app.orca_action','tariff.read',true);
SELECT orca_test_assert((SELECT count(*)=1 FROM service_plan_versions WHERE id='00000911-0000-0000-0000-000000000001'),'SS-990 quota resolves its plan under tariff RLS');
SELECT set_config('app.orca_action','contract.read',true),set_config('app.seller_user','00000200-0000-0000-0000-000000000002',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM contract_signing_requests),'SS-990 Seller Staff cannot read signatures or finance');
SELECT set_config('app.seller_user','00000200-0000-0000-0000-000000000003',true),set_config('app.current_tenant','00000100-0000-0000-0000-000000000002',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM contract_signing_requests),'SS-990 foreign seller cannot read by request ID');
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','commercial_signing',true),set_config('app.job_id','00000994-0000-0000-0000-000000000001',true),set_config('app.seller_user','',true),set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),set_config('app.orca_action','contract.update',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM contract_signing_requests),'SS-990 API database role cannot impersonate signing worker');
RESET ROLE;
SET LOCAL ROLE orca_worker_app;
SELECT id FROM tenants WHERE id='00000100-0000-0000-0000-000000000001' FOR UPDATE;
SELECT orca_test_error('UPDATE tenants SET updated_at=now()+interval ''1 second'' WHERE id=''00000100-0000-0000-0000-000000000001''','42501','SS-990 worker row-lock grant cannot mutate tenant metadata');
SELECT orca_test_assert((SELECT count(*)=1 FROM contract_signing_requests),'SS-990 scoped worker sees its signing request');
SELECT set_config('app.job_id','00000994-0000-0000-0000-000000000002',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM contract_signing_requests),'SS-990 wrong contract job ID denies data');
SELECT set_config('app.job_id','00000994-0000-0000-0000-000000000001',true);
UPDATE contract_signing_requests SET status='COMPLETED',stage='VERIFY',document_id=repeat('d',40),invite_id=repeat('e',40),signed_pdf_key='synthetic-signed.pdf',signed_pdf_hash=repeat('d',64),history_key='synthetic-history.json',history_hash=repeat('e',64),completed_at=now()
 WHERE id='00000991-0000-0000-0000-000000000001';
INSERT INTO contract_acceptances(id,tenant_id,contract_id,signing_request_id,user_id,agreement_version_ref,snapshot_hash,signed_pdf_hash,history_hash,accepted_at)
 VALUES('00000992-0000-0000-0000-000000000001','00000100-0000-0000-0000-000000000001','00000994-0000-0000-0000-000000000001','00000991-0000-0000-0000-000000000001','00000200-0000-0000-0000-000000000001','SS990-TEST-V1',repeat('c',64),repeat('d',64),repeat('e',64),now());
UPDATE seller_contracts SET status='ACCEPTED',accepted_by_user_id='00000200-0000-0000-0000-000000000001',accepted_at=now(),signed_evidence_key='synthetic-signed.pdf',version=version+1
 WHERE id='00000994-0000-0000-0000-000000000001';
SELECT orca_test_assert((SELECT status='ACCEPTED' FROM seller_contracts WHERE id='00000994-0000-0000-0000-000000000001'),'SS-990 verifier can accept its verified agreement');
SELECT orca_test_error('UPDATE contract_signing_requests SET signed_pdf_hash=''tampered'' WHERE id=''00000991-0000-0000-0000-000000000001''','23514','SS-990 completed evidence cannot be rewritten');
SELECT set_config('app.system_job','commercial_invoice',true),set_config('app.orca_action','finance.create',true);
INSERT INTO invoices(id,tenant_id,contract_id,invoice_no,period_key,due_on,total_vnd,updated_at,document_type,status)
 VALUES('00000995-0000-0000-0000-000000000001','00000100-0000-0000-0000-000000000001','00000994-0000-0000-0000-000000000001','SS990-TEST-INVOICE','INITIAL:SS990',current_date+7,400,now(),'ONBOARDING','DRAFT');
INSERT INTO invoice_lines(id,tenant_id,invoice_id,line_no,description_snapshot,quantity,unit,unit_price_vnd,amount_vnd,obligation_purpose,updated_at)
 VALUES('00000996-0000-0000-0000-000000000001','00000100-0000-0000-0000-000000000001','00000995-0000-0000-0000-000000000001',1,'PLAN_FEE',1,'MONTH',100,100,'PLAN_FEE',now());
INSERT INTO payment_obligations(id,tenant_id,contract_id,invoice_id,period_key,amount_due_vnd,due_on,source_reference,updated_at,purpose,status)
 VALUES('00000997-0000-0000-0000-000000000001','00000100-0000-0000-0000-000000000001','00000994-0000-0000-0000-000000000001','00000995-0000-0000-0000-000000000001','INITIAL:SS990',100,current_date+7,'SS990-TEST-OBLIGATION',now(),'PLAN_FEE','OPEN');
INSERT INTO seller_ledger_entries(id,tenant_id,signed_amount_vnd,source_type,source_id,component_key,effective_at,posted_at,evidence_ref,account_kind,entry_type)
 VALUES('00000998-0000-0000-0000-000000000001','00000100-0000-0000-0000-000000000001',-100,'ONBOARDING_PLAN_FEE','00000994-0000-0000-0000-000000000001','INITIAL',now(),now(),'00000995-0000-0000-0000-000000000001','OPERATING','FEE');
UPDATE invoices SET status='ISSUED',issued_at=now() WHERE id='00000995-0000-0000-0000-000000000001';
SELECT orca_test_assert((SELECT status='ISSUED' FROM invoices WHERE id='00000995-0000-0000-0000-000000000001'),'SS-990 scoped invoice worker issues one immutable invoice');
SELECT orca_test_error('SELECT id FROM payment_transactions','42501','SS-990 invoice job has no payment receipt read privilege');
SELECT orca_test_error('UPDATE tenants SET service_status=''ACTIVE'' WHERE id=''00000100-0000-0000-0000-000000000001''','42501','SS-990 signing/invoice jobs cannot activate service without payment');
RESET ROLE;
SET LOCAL ROLE app_user;
SELECT set_config('app.actor_scope','SIGNNOW_WEBHOOK',true),set_config('app.orca_action','signnow_event.create',true),set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true),set_config('app.system_job','',true),set_config('app.signnow_environment','https://api-eval.signnow.com',true),set_config('app.signnow_event_ref','synthetic-event-1',true);
INSERT INTO signnow_event_receipts(id,provider_environment,external_event_ref,document_id,event_type,payload_hash)
 VALUES('00000999-0000-0000-0000-000000000001','https://api-eval.signnow.com','synthetic-event-1',repeat('d',40),'document.complete',repeat('f',64));
SELECT orca_test_assert((SELECT count(*)=0 FROM seller_contracts),'SS-990 callback admission has no human contract scope');
SELECT orca_test_error('INSERT INTO signnow_event_receipts(id,provider_environment,external_event_ref,document_id,event_type,payload_hash,status) VALUES(gen_random_uuid(),''https://api-eval.signnow.com'',''synthetic-event-1'',repeat(''d'',40),''document.complete'',repeat(''f'',64),''PROCESSED'')','42501','SS-990 callback cannot insert an already processed completion');
SELECT set_config('app.actor_scope','TENANT',true),set_config('app.seller_user','00000200-0000-0000-0000-000000000001',true),set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),set_config('app.orca_action','contract.read',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM signnow_event_receipts),'SS-990 human cannot browse private provider callbacks');
RESET ROLE;
SET LOCAL ROLE orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true),set_config('app.system_job','commercial_signnow_receipts',true),set_config('app.job_id','00000999-0000-0000-0000-000000000001',true),set_config('app.orca_action','outbox.create',true);
SELECT orca_test_assert((SELECT count(*)=1 FROM contract_signing_requests),'SS-990 callback worker resolves only the document of its durable receipt');
SELECT orca_test_assert((SELECT count(*)=0 FROM seller_contracts),'SS-990 callback discovery cannot browse contract financial terms');
INSERT INTO outbox_events(id,tenant_id,owner_scope,aggregate_type,aggregate_id,type,payload,updated_at)
 VALUES(gen_random_uuid(),'00000100-0000-0000-0000-000000000001','TENANT','contract','00000994-0000-0000-0000-000000000001','commercial.signing_requested','{}',now());
SELECT orca_test_error('INSERT INTO outbox_events(id,tenant_id,owner_scope,aggregate_type,aggregate_id,type,payload,updated_at) VALUES(gen_random_uuid(),''00000100-0000-0000-0000-000000000002'',''TENANT'',''contract'',''00000994-0000-0000-0000-000000000001'',''commercial.signing_requested'',''{}'',now())','42501','SS-990 callback cannot enqueue a different seller scope');
SELECT orca_test_error('INSERT INTO outbox_events(id,tenant_id,owner_scope,aggregate_type,aggregate_id,type,payload,updated_at) VALUES(gen_random_uuid(),''00000100-0000-0000-0000-000000000001'',''TENANT'',''contract'',''00000994-0000-0000-0000-000000000001'',''commercial.invoice_requested'',''{}'',now())','42501','SS-990 callback cannot directly issue an invoice');
SELECT set_config('app.job_id','00000999-0000-0000-0000-000000000002',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM contract_signing_requests),'SS-990 unrelated callback job ID cannot resolve signing documents');
RESET ROLE;
INSERT INTO payment_transactions(id,tenant_id,provider,environment,merchant_ref,internal_reference,amount_vnd,currency,status,verified_at,verified_by_platform_user_id,bank_reference,evidence_key,updated_at)
 VALUES('00000999-0000-0000-0000-000000000010','00000100-0000-0000-0000-000000000001','BANK','SANDBOX','SS990-TEST-BANK','SS990-TEST-RECEIPT',100,'VND','VERIFIED',now(),'00000300-0000-0000-0000-000000000005','SS990-TEST-BANK-REF','synthetic-proof.pdf',now());
SET LOCAL ROLE app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true),set_config('app.seller_user','',true),set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),set_config('app.system_job','',true),set_config('app.orca_action','finance.create',true);
INSERT INTO payment_notifications(id,provider,environment,merchant_ref,external_notification_ref,payment_transaction_id,authenticated,payload_hash,masked_payload,received_at,processing_state)
 VALUES('00000999-0000-0000-0000-000000000011','BANK','SANDBOX','SS990-TEST-BANK','SS990-TEST-NOTIFICATION','00000999-0000-0000-0000-000000000010',true,repeat('a',64),'{}',now(),'PROCESSED');
SELECT orca_test_assert((SELECT count(*)=1 FROM payment_notifications WHERE id='00000999-0000-0000-0000-000000000011'),'SS-990 bank post can persist and read linked immutable replay evidence');
SELECT orca_test_error('INSERT INTO payment_notifications(provider,environment,merchant_ref,external_notification_ref,payment_transaction_id,authenticated,payload_hash,masked_payload,received_at,processing_state) VALUES(''BANK'',''SANDBOX'',''FOREIGN-MERCHANT'',''SS990-FORGED'',''00000999-0000-0000-0000-000000000010'',true,repeat(''a'',64),''{}'',now(),''PROCESSED'')','42501','SS-990 bank notification merchant must match verified parent');
SELECT orca_test_error('INSERT INTO payment_notifications(provider,environment,merchant_ref,external_notification_ref,payment_transaction_id,authenticated,payload_hash,masked_payload,received_at,processing_state) VALUES(''BANK'',''SANDBOX'',''SS990-TEST-BANK'',''SS990-UNAUTHENTICATED'',''00000999-0000-0000-0000-000000000010'',false,repeat(''a'',64),''{}'',now(),''PROCESSED'')','42501','SS-990 bank notification must be authenticated');
SELECT set_config('app.orca_action','reconciliation.update',true);
SELECT orca_test_error('UPDATE payment_notifications SET payload_hash=repeat(''b'',64) WHERE id=''00000999-0000-0000-0000-000000000011''','23514','SS-990 processed bank replay evidence cannot be rewritten');
SELECT set_config('app.orca_action','finance.create',true);
SELECT set_config('app.current_tenant','00000100-0000-0000-0000-000000000002',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM payment_notifications WHERE id='00000999-0000-0000-0000-000000000011'),'SS-990 finance context cannot read a foreign seller bank notification');
SELECT set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000001',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM payment_notifications WHERE id='00000999-0000-0000-0000-000000000011'),'SS-990 Admin finance action cannot browse bank replay evidence');
RESET ROLE;
ROLLBACK;

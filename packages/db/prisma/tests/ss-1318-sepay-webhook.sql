-- Synthetic fixtures only; run after ss-1266-carrier-tracking.sql in the disposable SQL runner.
BEGIN;
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','SEPAY_WEBHOOK',true),set_config('app.orca_action','sepay_webhook.create',true),
 set_config('app.sepay_environment','SANDBOX',true),set_config('app.sepay_merchant','ACC-TEST',true),set_config('app.sepay_event_ref','tx-1',true),
 set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
INSERT INTO payment_notifications(id,provider,environment,merchant_ref,external_notification_ref,authenticated,payload_hash,masked_payload,received_at,processing_state)
 VALUES('00006100-0000-4000-8000-000000000001','SEPAY','SANDBOX','ACC-TEST','tx-1',true,repeat('a',64),'{"version":"1.0"}',now(),'VERIFIED');
INSERT INTO payment_notifications(id,provider,environment,merchant_ref,external_notification_ref,authenticated,payload_hash,masked_payload,received_at,processing_state)
 VALUES(gen_random_uuid(),'SEPAY','SANDBOX','ACC-TEST','tx-1',true,repeat('a',64),'{"version":"1.0"}',now(),'VERIFIED') ON CONFLICT DO NOTHING;
SELECT orca_test_assert((SELECT count(*)=1 FROM payment_notifications WHERE provider='SEPAY'),'SS-1318 SePay retry collapses to one admission row');
SELECT orca_test_error($q$INSERT INTO payment_notifications(id,provider,environment,merchant_ref,external_notification_ref,authenticated,payload_hash,masked_payload,received_at,processing_state)
 VALUES(gen_random_uuid(),'SEPAY','SANDBOX','ACC-TEST','tx-2',true,repeat('b',64),'{}',now(),'VERIFIED')$q$,'42501','SS-1318 SePay scope cannot admit another transaction');
SELECT orca_test_error($q$INSERT INTO payment_notifications(id,provider,environment,merchant_ref,external_notification_ref,authenticated,payload_hash,masked_payload,received_at,processing_state)
 VALUES(gen_random_uuid(),'SEPAY','SANDBOX','OTHER','tx-1',true,repeat('b',64),'{}',now(),'VERIFIED')$q$,'42501','SS-1318 SePay scope cannot admit another merchant account');
SELECT orca_test_error($q$INSERT INTO payment_notifications(id,provider,environment,merchant_ref,external_notification_ref,authenticated,payload_hash,masked_payload,received_at,processing_state)
 VALUES(gen_random_uuid(),'BANK','SANDBOX','ACC-TEST','tx-1',true,repeat('b',64),'{}',now(),'PROCESSED')$q$,'42501','SS-1318 SePay scope cannot write BANK evidence');
SELECT orca_test_error($q$INSERT INTO payment_notifications(id,provider,environment,merchant_ref,external_notification_ref,authenticated,payload_hash,masked_payload,received_at,processing_state)
 VALUES(gen_random_uuid(),'SEPAY','SANDBOX','ACC-TEST','tx-1x',false,repeat('b',64),'{}',now(),'VERIFIED')$q$,'42501','SS-1318 SePay scope cannot record unauthenticated evidence');
UPDATE payment_notifications SET payload_hash=repeat('c',64) WHERE provider='SEPAY';
SELECT orca_test_assert((SELECT payload_hash=repeat('a',64) FROM payment_notifications WHERE external_notification_ref='tx-1'),'SS-1318 SePay scope has no update path');
SELECT set_config('app.sepay_event_ref','tx-other',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM payment_notifications),'SS-1318 SePay scope reads only the row it is admitting');
RESET SESSION AUTHORIZATION;
SELECT orca_test_error($q$UPDATE payment_notifications SET payload_hash=repeat('c',64) WHERE provider='SEPAY'$q$,'23514','SS-1318 SePay evidence is immutable even for the owner');
-- Matching and posting: fixtures are written as the owner, evidence arrives as the webhook API role.
INSERT INTO seller_contracts(id,tenant_id,agreement_version_ref,plan_version_id,service_tariff_version_id,freight_tariff_version_id,effective_from,deposit_required_vnd,credit_limit_vnd,claim_cap_vnd,updated_at,contract_kind,status,confirmed_by_platform_user_id,confirmed_at,signed_evidence_key)
 VALUES('00006200-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','S6-SEPAY','00000911-0000-0000-0000-000000000001','00000912-0000-0000-0000-000000000001','00000913-0000-0000-0000-000000000001',current_date,300,5000000,1000,now(),'CUSTOM','CONFIRMED','00000300-0000-0000-0000-000000000001',now(),'synthetic-signed.pdf');
INSERT INTO invoices(id,tenant_id,contract_id,invoice_no,period_key,due_on,total_vnd,updated_at,document_type,status) VALUES
 ('00006200-0000-4000-8000-000000000002','00000100-0000-0000-0000-000000000001','00006200-0000-4000-8000-000000000001','ONB-S6SEPAY-1','INITIAL:00006200-0000-4000-8000-000000000001',current_date+7,400,now(),'ONBOARDING','DRAFT'),
 ('00006200-0000-4000-8000-000000000003','00000100-0000-0000-0000-000000000001','00006200-0000-4000-8000-000000000001','ONB-S6SEPAY-2','INITIAL:S6B',current_date+7,400,now(),'ONBOARDING','DRAFT');
INSERT INTO payment_obligations(id,tenant_id,contract_id,invoice_id,period_key,amount_due_vnd,due_on,source_reference,updated_at,purpose,status) VALUES
 ('00006200-0000-4000-8000-000000000011','00000100-0000-0000-0000-000000000001','00006200-0000-4000-8000-000000000001','00006200-0000-4000-8000-000000000002','INITIAL:00006200-0000-4000-8000-000000000001',100,current_date+7,'S6A-FEE',now(),'PLAN_FEE','OPEN'),
 ('00006200-0000-4000-8000-000000000012','00000100-0000-0000-0000-000000000001','00006200-0000-4000-8000-000000000001','00006200-0000-4000-8000-000000000002','INITIAL:00006200-0000-4000-8000-000000000001',300,current_date+7,'S6A-DEPOSIT',now(),'DEPOSIT','OPEN'),
 ('00006200-0000-4000-8000-000000000013','00000100-0000-0000-0000-000000000001','00006200-0000-4000-8000-000000000001','00006200-0000-4000-8000-000000000003','INITIAL:S6B',100,current_date+7,'S6B-FEE',now(),'PLAN_FEE','OPEN'),
 ('00006200-0000-4000-8000-000000000014','00000100-0000-0000-0000-000000000001','00006200-0000-4000-8000-000000000001','00006200-0000-4000-8000-000000000003','INITIAL:S6B',300,current_date+7,'S6B-DEPOSIT',now(),'DEPOSIT','OPEN');
UPDATE invoices SET status='ISSUED',issued_at=now() WHERE id IN ('00006200-0000-4000-8000-000000000002','00006200-0000-4000-8000-000000000003');

CREATE FUNCTION pg_temp.tmp_sepay(ref text, amount text, content text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE nid uuid:=gen_random_uuid(); result text;
BEGIN
 PERFORM set_config('app.sepay_event_ref',ref,true);
 INSERT INTO payment_notifications(id,provider,environment,merchant_ref,external_notification_ref,authenticated,payload_hash,masked_payload,received_at,processing_state)
  VALUES(nid,'SEPAY','SANDBOX','ACC-TEST',ref,true,md5(ref)||md5(amount),jsonb_build_object('version','1.0','amountVnd',amount,'content',content),now(),'VERIFIED')
  ON CONFLICT DO NOTHING;
 SELECT id INTO nid FROM payment_notifications WHERE provider='SEPAY' AND external_notification_ref=ref;
 SELECT orca_sepay_post_receipt(nid) INTO result;
 RETURN result;
END $$;
-- The disposable DB creates app_user after migrations; production grants it in the migration.
GRANT EXECUTE ON FUNCTION orca_sepay_post_receipt(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION pg_temp.tmp_sepay(text,text,text) TO app_user;

SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','SEPAY_WEBHOOK',true),set_config('app.orca_action','sepay_webhook.create',true),
 set_config('app.sepay_environment','SANDBOX',true),set_config('app.sepay_merchant','ACC-TEST',true),
 set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
SELECT orca_test_assert(pg_temp.tmp_sepay('post-short','399','ORCA ONB-S6SEPAY-2')='UNMATCHED','SS-1318 SePay underpayment is UNMATCHED');
SELECT orca_test_assert(pg_temp.tmp_sepay('post-over','401','ORCA ONB-S6SEPAY-2')='UNMATCHED','SS-1318 SePay overpayment is UNMATCHED');
SELECT orca_test_assert(pg_temp.tmp_sepay('post-nocode','400','chuyen khoan thang 10')='UNMATCHED','SS-1318 SePay transfer without an invoice code is UNMATCHED');
SELECT orca_test_assert(pg_temp.tmp_sepay('post-unknown','400','ORCA ONB-S6SEPAY-9')='UNMATCHED','SS-1318 SePay unknown invoice code is UNMATCHED');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT count(*)=0 FROM payment_transactions WHERE provider='SEPAY') AND (SELECT count(*)=0 FROM seller_ledger_entries WHERE source_type='SEPAY_RECEIPT'),'SS-1318 SePay unmatched transfers post nothing');
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','SEPAY_WEBHOOK',true),set_config('app.orca_action','sepay_webhook.create',true),
 set_config('app.sepay_environment','SANDBOX',true),set_config('app.sepay_merchant','ACC-TEST',true),
 set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
SELECT orca_test_assert(pg_temp.tmp_sepay('post-ok','400','thanh toan orca onb s6sepay 1 cam on')='POSTED','SS-1318 SePay exact code and amount posts the receipt');
SELECT orca_test_assert(pg_temp.tmp_sepay('post-ok','400','thanh toan orca onb s6sepay 1 cam on')='POSTED','SS-1318 SePay replay of the same transaction id stays POSTED');
SELECT orca_test_assert(pg_temp.tmp_sepay('post-dup','400','ORCA ONB-S6SEPAY-1')='UNMATCHED','SS-1318 SePay second payment for a settled invoice is UNMATCHED');
SELECT orca_test_error($q$SELECT orca_sepay_post_receipt((SELECT id FROM payment_notifications WHERE external_notification_ref='post-short'))$q$,'42501','SS-1318 SePay posting rejects a notification outside the admitted event');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT count(*)=1 FROM payment_transactions WHERE provider='SEPAY' AND status='VERIFIED' AND amount_vnd=400),'SS-1318 SePay creates exactly one receipt');
SELECT orca_test_assert((SELECT count(*)=2 FROM payment_allocations WHERE payment_transaction_id IN (SELECT id FROM payment_transactions WHERE provider='SEPAY')),'SS-1318 SePay allocates each obligation once');
SELECT orca_test_assert((SELECT count(*)=2 AND bool_and(status='SATISFIED') FROM payment_obligations WHERE invoice_id='00006200-0000-4000-8000-000000000002'),'SS-1318 SePay satisfies the invoice obligations');
SELECT orca_test_assert((SELECT sum(signed_amount_vnd)=400 AND count(*)=2 FROM seller_ledger_entries WHERE source_type='SEPAY_RECEIPT'),'SS-1318 SePay appends one ledger entry per account kind');
SELECT orca_test_assert((SELECT signed_amount_vnd=300 FROM seller_ledger_entries WHERE source_type='SEPAY_RECEIPT' AND account_kind='DEPOSIT'),'SS-1318 SePay credits the deposit account separately');
SELECT orca_test_assert((SELECT processing_state='PROCESSED' AND payment_transaction_id IS NOT NULL FROM payment_notifications WHERE external_notification_ref='post-ok'),'SS-1318 SePay links evidence to its receipt');
SELECT orca_test_assert((SELECT count(*)=1 FROM outbox_events WHERE type='commercial.sepay_receipt_posted'),'SS-1318 SePay emits one outbox event for the posted receipt');
SELECT orca_test_assert((SELECT bool_and(processing_state='VERIFIED' AND payment_transaction_id IS NULL) FROM payment_notifications WHERE external_notification_ref IN ('post-short','post-over','post-nocode','post-unknown','post-dup')),'SS-1318 SePay UNMATCHED evidence stays VERIFIED without a receipt for the Accountant');
-- Seller activation worker: only a funded, verified-Owner seller moves PENDING_ACTIVATION -> ACTIVE, once.
UPDATE users SET email_verified_at=NULL WHERE id='00000200-0000-0000-0000-000000000001';
UPDATE tenants SET service_status='PENDING_ACTIVATION',current_contract_id='00006200-0000-4000-8000-000000000001' WHERE id='00000100-0000-0000-0000-000000000001';
SELECT orca_test_error($q$SELECT orca_commercial_activate_next()$q$,'42501','SS-1318 activation requires the worker context');
SET SESSION AUTHORIZATION app_user;
SELECT orca_test_error($q$SELECT orca_commercial_activate_next()$q$,'42501','SS-1318 activation is not callable by the API role');
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','commercial_outbox',true),set_config('app.job_id','tick',true),set_config('app.orca_action','outbox.update',true),
 set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
SELECT orca_test_error($q$SELECT orca_commercial_activate_next()$q$,'42501','SS-1318 activation rejects another system job');
SELECT set_config('app.system_job','commercial_activation',true);
SELECT orca_test_assert((orca_commercial_activate_next())->>'status'='WAITING','SS-1318 activation waits while the Owner email is unverified');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT service_status::text='PENDING_ACTIVATION' FROM tenants WHERE id='00000100-0000-0000-0000-000000000001'),'SS-1318 unverified Owner keeps the seller PENDING_ACTIVATION');
SELECT orca_test_assert((SELECT status::text='PENDING' AND attempts=1 FROM outbox_events WHERE type='commercial.sepay_receipt_posted'),'SS-1318 waiting activation retries later without losing the event');
UPDATE outbox_events SET available_at=now() WHERE type='commercial.sepay_receipt_posted';
UPDATE users SET email_verified_at=now() WHERE id='00000200-0000-0000-0000-000000000001';
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','commercial_activation',true),set_config('app.job_id','tick',true),set_config('app.orca_action','outbox.update',true),
 set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
SELECT orca_test_assert((orca_commercial_activate_next())->>'status'='ACTIVATED','SS-1318 funded seller with a verified Owner is activated');
SELECT orca_test_assert((orca_commercial_activate_next())->>'status'='IDLE','SS-1318 a closed activation event is not processed twice');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT service_status::text='ACTIVE' AND service_activated_at IS NOT NULL FROM tenants WHERE id='00000100-0000-0000-0000-000000000001'),'SS-1318 activation sets ACTIVE with an activation time');
SELECT orca_test_assert((SELECT count(*)=1 FROM outbox_events WHERE type='commercial.service_activated'),'SS-1318 activation emits exactly one service_activated event');
SELECT orca_test_assert((SELECT status::text='PUBLISHED' FROM outbox_events WHERE type='commercial.sepay_receipt_posted'),'SS-1318 activation closes its source event');
INSERT INTO outbox_events(id,tenant_id,owner_scope,aggregate_type,aggregate_id,type,payload,updated_at)
 VALUES(gen_random_uuid(),'00000100-0000-0000-0000-000000000001','TENANT','invoice','00006200-0000-4000-8000-000000000002','commercial.sepay_receipt_posted','{}',now());
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','commercial_activation',true),set_config('app.job_id','tick',true),set_config('app.orca_action','outbox.update',true),
 set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
SELECT orca_test_assert((orca_commercial_activate_next())->>'status'='ALREADY_ACTIVE','SS-1318 a repeated event for an active seller is idempotent');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT count(*)=1 FROM outbox_events WHERE type='commercial.service_activated'),'SS-1318 repeated event does not activate twice');
-- UC-127 manual match of UNMATCHED SePay evidence by the Accountant.
GRANT EXECUTE ON FUNCTION orca_sepay_unmatched(integer,timestamptz) TO app_user;
GRANT EXECUTE ON FUNCTION orca_sepay_manual_match(uuid,text) TO app_user;
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000002',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','finance.read',true),
 set_config('app.system_job','',true),set_config('app.job_id','',true);
SELECT orca_test_error($q$SELECT * FROM orca_sepay_unmatched(20,NULL)$q$,'42501','SS-1318 only the Accountant lists unmatched payments');
SELECT set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true);
SELECT orca_test_assert((SELECT count(*)=6 FROM orca_sepay_unmatched(20,NULL)),'SS-1318 Accountant sees every UNMATCHED SePay transfer');
SELECT orca_test_error($q$SELECT * FROM orca_sepay_unmatched(101,NULL)$q$,'42501','SS-1318 unmatched listing is bounded');
SELECT orca_test_error($q$SELECT orca_sepay_manual_match((SELECT id FROM orca_sepay_unmatched(20,NULL) WHERE external_ref='post-short'),'onb-s6sepay-2')$q$,'42501','SS-1318 manual match requires finance.create');
RESET SESSION AUTHORIZATION;
CREATE TEMP TABLE tmp_refs ON COMMIT DROP AS SELECT external_notification_ref AS ref,id FROM payment_notifications WHERE provider='SEPAY';
GRANT SELECT ON tmp_refs TO app_user;
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','finance.create',true);
SELECT orca_test_assert((orca_sepay_manual_match((SELECT id FROM tmp_refs WHERE ref='post-short'),'onb-s6sepay-2')->>'unallocatedVnd')='0','SS-1318 underpayment is matched as a partial payment');
SELECT orca_test_error($q$SELECT orca_sepay_manual_match((SELECT id FROM tmp_refs WHERE ref='post-short'),'onb-s6sepay-2')$q$,'23505','SS-1318 the same SePay transfer cannot be matched twice');
SELECT orca_test_assert((orca_sepay_manual_match((SELECT id FROM tmp_refs WHERE ref='post-over'),'onb-s6sepay-2')->>'unallocatedVnd')='400','SS-1318 overpayment keeps the excess unallocated');
SELECT orca_test_error($q$SELECT orca_sepay_manual_match((SELECT id FROM tmp_refs WHERE ref='post-nocode'),'ONB-NOPE')$q$,'P0002','SS-1318 manual match requires an issued invoice');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT bool_and(status::text='SATISFIED') FROM payment_obligations WHERE invoice_id='00006200-0000-4000-8000-000000000003'),'SS-1318 two partial transfers satisfy the invoice');
SELECT orca_test_assert((SELECT sum(signed_amount_vnd)=800 FROM seller_ledger_entries WHERE source_type='SEPAY_RECEIPT' AND source_id IN (SELECT payment_transaction_id FROM payment_notifications WHERE external_notification_ref IN ('post-short','post-over'))),'SS-1318 manual matches post the full received amounts to the ledger');
SELECT orca_test_assert((SELECT verified_by_platform_user_id='00000300-0000-0000-0000-000000000005' FROM payment_transactions WHERE provider_transaction_id='post-short'),'SS-1318 manual match records the Accountant');
SELECT orca_test_assert((SELECT count(*)=4 FROM payment_notifications WHERE provider='SEPAY' AND processing_state='VERIFIED' AND payment_transaction_id IS NULL),'SS-1318 matched evidence leaves the UNMATCHED queue');
-- Monthly subscription (PLAN, "SUB-") invoices are auto-matched like ONBOARDING; SERVICE ("FUL-") is not.
INSERT INTO invoices(id,tenant_id,contract_id,invoice_no,period_key,due_on,total_vnd,updated_at,document_type,status) VALUES
 ('00006200-0000-4000-8000-000000000004','00000100-0000-0000-0000-000000000001','00006200-0000-4000-8000-000000000001','SUB-2099-01-S6SEPAY','2099-01',current_date+7,250,now(),'PLAN','DRAFT'),
 ('00006200-0000-4000-8000-000000000005','00000100-0000-0000-0000-000000000001','00006200-0000-4000-8000-000000000001','FUL-2099-01-S6SEPAY','2099-01',current_date+7,250,now(),'SERVICE','DRAFT');
INSERT INTO payment_obligations(id,tenant_id,contract_id,invoice_id,period_key,amount_due_vnd,due_on,source_reference,updated_at,purpose,status) VALUES
 ('00006200-0000-4000-8000-000000000015','00000100-0000-0000-0000-000000000001','00006200-0000-4000-8000-000000000001','00006200-0000-4000-8000-000000000004','2099-01',250,current_date+7,'S6-SUB-FEE',now(),'PLAN_FEE','OPEN');
UPDATE invoices SET status='ISSUED',issued_at=now() WHERE id IN ('00006200-0000-4000-8000-000000000004','00006200-0000-4000-8000-000000000005');
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','SEPAY_WEBHOOK',true),set_config('app.orca_action','sepay_webhook.create',true),
 set_config('app.sepay_environment','SANDBOX',true),set_config('app.sepay_merchant','ACC-TEST',true),
 set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
SELECT orca_test_assert(pg_temp.tmp_sepay('post-ful','250','ORCA FUL-2099-01-S6SEPAY')='UNMATCHED','SS-1318 SePay never auto-matches a SERVICE statement');
SELECT orca_test_assert(pg_temp.tmp_sepay('post-sub','250','ORCASUB209901S6SEPAY')='POSTED','SS-1318 SePay auto-matches a PLAN subscription invoice');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT status::text='SATISFIED' FROM payment_obligations WHERE id='00006200-0000-4000-8000-000000000015'),'SS-1318 SePay satisfies the PLAN_FEE obligation');
SELECT orca_test_assert((SELECT count(*)=1 AND sum(signed_amount_vnd)=250 AND bool_and(account_kind::text='OPERATING') FROM seller_ledger_entries WHERE source_type='SEPAY_RECEIPT' AND source_id=(SELECT payment_transaction_id FROM payment_notifications WHERE external_notification_ref='post-sub')),'SS-1318 PLAN receipt credits OPERATING only');
ROLLBACK;

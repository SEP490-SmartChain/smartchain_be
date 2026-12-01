-- SePay auto-match for monthly subscription (PLAN, invoice no "SUB-...") invoices.
-- PLAN issuance already debits OPERATING (subscription FEE) and opens one PLAN_FEE obligation
-- (SS-1022), and the Accountant manual match already accepts any ISSUED invoice; the webhook
-- matcher alone still only looked at ONBOARDING, so a seller paying the PLAN QR stayed UNMATCHED.
-- Only the document-type filter changes; the exact-code + exact-outstanding rule is unchanged.
-- SERVICE (FUL-) statements stay excluded: their fees are settled through the ledger, not paid.
BEGIN;

CREATE OR REPLACE FUNCTION orca_sepay_post_receipt(p_notification_id uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE n public.payment_notifications%ROWTYPE; compact text; inv public.invoices%ROWTYPE; matches integer;
 received numeric; expected numeric:=0; receipt_id uuid; ob record; operating numeric:=0; deposit numeric:=0;
BEGIN
 SELECT * INTO n FROM public.payment_notifications WHERE id=p_notification_id FOR UPDATE;
 IF NOT FOUND OR n.provider<>'SEPAY' OR NOT n.authenticated
  OR session_user NOT IN ('app_user','orca_app')
  OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'SEPAY_WEBHOOK'
  OR current_setting('app.orca_action',true) IS DISTINCT FROM 'sepay_webhook.create'
  OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL
  OR nullif(current_setting('app.current_tenant',true),'') IS NOT NULL
  OR current_setting('app.sepay_environment',true) IS DISTINCT FROM n.environment::text
  OR current_setting('app.sepay_merchant',true) IS DISTINCT FROM n.merchant_ref
  OR current_setting('app.sepay_event_ref',true) IS DISTINCT FROM n.external_notification_ref THEN
  RAISE EXCEPTION 'Invalid SePay posting context' USING ERRCODE='42501';
 END IF;
 IF n.payment_transaction_id IS NOT NULL THEN RETURN 'POSTED'; END IF;
 IF n.processing_state<>'VERIFIED' THEN RETURN 'UNMATCHED'; END IF;
 received:=(n.masked_payload->>'amountVnd')::numeric;
 compact:=upper(regexp_replace(coalesce(n.masked_payload->>'content',''),'[^A-Za-z0-9]','','g'));
 SELECT count(*) INTO matches FROM public.invoices i WHERE i.status='ISSUED' AND i.document_type IN ('ONBOARDING','PLAN')
  AND strpos(compact,'ORCA'||upper(regexp_replace(i.invoice_no,'[^A-Za-z0-9]','','g')))>0;
 IF matches<>1 THEN RETURN 'UNMATCHED'; END IF;
 SELECT i.* INTO inv FROM public.invoices i WHERE i.status='ISSUED' AND i.document_type IN ('ONBOARDING','PLAN')
  AND strpos(compact,'ORCA'||upper(regexp_replace(i.invoice_no,'[^A-Za-z0-9]','','g')))>0;
 PERFORM 1 FROM public.tenants WHERE id=inv.tenant_id FOR UPDATE;
 SELECT coalesce(sum(greatest(o.amount_due_vnd-coalesce((SELECT sum(a.amount_vnd) FROM public.payment_allocations a
   JOIN public.payment_transactions t ON t.id=a.payment_transaction_id AND t.tenant_id=a.tenant_id AND t.status='VERIFIED'
   WHERE a.payment_obligation_id=o.id AND a.tenant_id=o.tenant_id),0),0)),0) INTO expected
  FROM public.payment_obligations o WHERE o.tenant_id=inv.tenant_id AND o.invoice_id=inv.id AND o.status<>'CANCELLED';
 IF expected<=0 OR received<>expected THEN RETURN 'UNMATCHED'; END IF;
 receipt_id:=gen_random_uuid();
 INSERT INTO public.payment_transactions(id,tenant_id,provider,environment,merchant_ref,internal_reference,provider_transaction_id,
   amount_vnd,currency,status,verified_at,evidence_key,updated_at)
  VALUES(receipt_id,inv.tenant_id,'SEPAY',n.environment,n.merchant_ref,'SEPAY:'||n.external_notification_ref,n.external_notification_ref,
   received,'VND','VERIFIED',now(),'sepay:'||n.external_notification_ref,now());
 FOR ob IN SELECT o.id,o.purpose,
   greatest(o.amount_due_vnd-coalesce((SELECT sum(a.amount_vnd) FROM public.payment_allocations a
    JOIN public.payment_transactions t ON t.id=a.payment_transaction_id AND t.tenant_id=a.tenant_id AND t.status='VERIFIED'
    WHERE a.payment_obligation_id=o.id AND a.tenant_id=o.tenant_id AND a.payment_transaction_id<>receipt_id),0),0) AS outstanding
   FROM public.payment_obligations o WHERE o.tenant_id=inv.tenant_id AND o.invoice_id=inv.id AND o.status<>'CANCELLED'
   ORDER BY (o.purpose='DEPOSIT'),o.id LOOP
  IF ob.outstanding<=0 THEN CONTINUE; END IF;
  INSERT INTO public.payment_allocations(id,tenant_id,payment_transaction_id,payment_obligation_id,amount_vnd,allocation_reference)
   VALUES(gen_random_uuid(),inv.tenant_id,receipt_id,ob.id,ob.outstanding,receipt_id::text||':'||ob.id::text);
  UPDATE public.payment_obligations SET status='SATISFIED',updated_at=now() WHERE id=ob.id AND tenant_id=inv.tenant_id;
  IF ob.purpose='DEPOSIT' THEN deposit:=deposit+ob.outstanding; ELSE operating:=operating+ob.outstanding; END IF;
 END LOOP;
 IF operating>0 THEN
  INSERT INTO public.seller_ledger_entries(id,tenant_id,account_kind,entry_type,signed_amount_vnd,source_type,source_id,component_key,effective_at,posted_at,evidence_ref)
   VALUES(gen_random_uuid(),inv.tenant_id,'OPERATING','PAYMENT',operating,'SEPAY_RECEIPT',receipt_id,'RECEIPT',now(),now(),'sepay:'||n.external_notification_ref);
 END IF;
 IF deposit>0 THEN
  INSERT INTO public.seller_ledger_entries(id,tenant_id,account_kind,entry_type,signed_amount_vnd,source_type,source_id,component_key,effective_at,posted_at,evidence_ref)
   VALUES(gen_random_uuid(),inv.tenant_id,'DEPOSIT','PAYMENT',deposit,'SEPAY_RECEIPT',receipt_id,'RECEIPT',now(),now(),'sepay:'||n.external_notification_ref);
 END IF;
 UPDATE public.payment_notifications SET payment_transaction_id=receipt_id,processing_state='PROCESSED' WHERE id=n.id;
 INSERT INTO public.outbox_events(id,tenant_id,owner_scope,aggregate_type,aggregate_id,type,payload,updated_at)
  VALUES(gen_random_uuid(),inv.tenant_id,'TENANT','invoice',inv.id,'commercial.sepay_receipt_posted',
   jsonb_build_object('version','1.0','receiptId',receipt_id,'invoiceId',inv.id,'tenantId',inv.tenant_id),now());
 RETURN 'POSTED';
END $$;

COMMIT;

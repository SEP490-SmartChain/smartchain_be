-- SS-1318/SS-1277: durable, append-only admission evidence for authenticated SePay bank webhooks.
-- The webhook scope may only insert/read the single row it is admitting; it cannot touch payment
-- transactions, allocations or ledger. Posting money stays a separate, verified step.
BEGIN;

CREATE FUNCTION orca_sepay_notification_admission(provider_name text, provider_environment text,
 merchant text, event_ref text) RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT current_user IN ('app_user','orca_app') AND current_setting('app.actor_scope',true)='SEPAY_WEBHOOK'
  AND current_setting('app.orca_action',true)='sepay_webhook.create'
  AND nullif(current_setting('app.seller_user',true),'') IS NULL
  AND nullif(current_setting('app.platform_user',true),'') IS NULL
  AND nullif(current_setting('app.current_tenant',true),'') IS NULL
  AND provider_name='SEPAY'
  AND provider_environment=current_setting('app.sepay_environment',true)
  AND merchant=current_setting('app.sepay_merchant',true)
  AND event_ref=current_setting('app.sepay_event_ref',true);
$$;

CREATE POLICY sepay_notification_read ON payment_notifications FOR SELECT
 USING(orca_sepay_notification_admission(provider,environment::text,merchant_ref,external_notification_ref));
ALTER POLICY orca_read_guard ON payment_notifications USING(
 orca_resource_allowed('reconciliation',NULL::uuid,NULL::uuid,'read')
 OR orca_bank_notification_allowed(provider,environment::text,merchant_ref,payment_transaction_id,'read')
 OR orca_sepay_notification_admission(provider,environment::text,merchant_ref,external_notification_ref));

CREATE POLICY sepay_notification_create ON payment_notifications FOR INSERT WITH CHECK(
 authenticated AND processing_state='VERIFIED' AND payment_transaction_id IS NULL
 AND orca_sepay_notification_admission(provider,environment::text,merchant_ref,external_notification_ref));
ALTER POLICY orca_create_guard ON payment_notifications WITH CHECK(
 orca_resource_allowed('reconciliation',NULL::uuid,NULL::uuid,'create')
 OR (authenticated AND processing_state='PROCESSED'
   AND orca_bank_notification_allowed(provider,environment::text,merchant_ref,payment_transaction_id,'create'))
 OR (authenticated AND processing_state='VERIFIED' AND payment_transaction_id IS NULL
   AND orca_sepay_notification_admission(provider,environment::text,merchant_ref,external_notification_ref)));

-- Evidence is append-only; the single permitted change links it to the receipt it produced.
CREATE FUNCTION orca_sepay_notification_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.provider='SEPAY' THEN
  IF TG_OP='UPDATE' AND OLD.processing_state='VERIFIED' AND OLD.payment_transaction_id IS NULL
   AND NEW.processing_state='PROCESSED' AND NEW.payment_transaction_id IS NOT NULL
   AND (to_jsonb(NEW)-ARRAY['processing_state','payment_transaction_id'])
     =(to_jsonb(OLD)-ARRAY['processing_state','payment_transaction_id']) THEN
   RETURN NEW;
  END IF;
  RAISE EXCEPTION 'SePay admission evidence is immutable' USING ERRCODE='23514';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_sepay_notification_immutable BEFORE UPDATE OR DELETE ON payment_notifications
 FOR EACH ROW EXECUTE FUNCTION orca_sepay_notification_immutable();

-- Convention (owner decision): the transfer content carries "ORCA <invoice no>", case-insensitive,
-- ignoring spaces/punctuation that banks strip. Only an exact code + exact outstanding amount posts
-- money, once; everything else stays VERIFIED without a payment transaction (UNMATCHED) for the
-- Accountant (UC-127). SECURITY DEFINER because the webhook scope has no finance write policies.
CREATE FUNCTION orca_sepay_post_receipt(p_notification_id uuid) RETURNS text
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
 SELECT count(*) INTO matches FROM public.invoices i WHERE i.status='ISSUED' AND i.document_type='ONBOARDING'
  AND strpos(compact,'ORCA'||upper(regexp_replace(i.invoice_no,'[^A-Za-z0-9]','','g')))>0;
 IF matches<>1 THEN RETURN 'UNMATCHED'; END IF;
 SELECT i.* INTO inv FROM public.invoices i WHERE i.status='ISSUED' AND i.document_type='ONBOARDING'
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
REVOKE ALL ON FUNCTION orca_sepay_post_receipt(uuid) FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN GRANT EXECUTE ON FUNCTION orca_sepay_post_receipt(uuid) TO app_user; END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='orca_app') THEN GRANT EXECUTE ON FUNCTION orca_sepay_post_receipt(uuid) TO orca_app; END IF;
END $$;

COMMIT;

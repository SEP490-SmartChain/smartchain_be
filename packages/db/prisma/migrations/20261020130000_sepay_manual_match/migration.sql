-- UC-127: the ORCA Accountant reviews UNMATCHED SePay evidence (verified, no receipt) and matches it
-- to an issued invoice. Posting follows the manual bank-receipt rules (BankReceiptService): allocate up
-- to each obligation's outstanding amount (non-deposit first), credit the deposit portion to DEPOSIT
-- and the remainder (including any overpayment) to OPERATING, exactly once per SePay transaction.
-- The evidence row is then linked and PROCESSED, and the activation worker is notified.
BEGIN;

CREATE FUNCTION orca_sepay_accountant_context() RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT session_user IN ('app_user','orca_app')
  AND current_setting('app.actor_scope',true)='PLATFORM'
  AND nullif(current_setting('app.platform_user',true),'') IS NOT NULL
  AND nullif(current_setting('app.seller_user',true),'') IS NULL
  AND public.orca_has_platform_role(ARRAY['ORCA_ACCOUNTANT']);
$$;

CREATE FUNCTION orca_sepay_unmatched(p_limit integer, p_before timestamptz)
RETURNS TABLE(id uuid, environment text, external_ref text, amount_vnd text, content text, code text,
 gateway text, transaction_date text, received_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT public.orca_sepay_accountant_context()
  OR current_setting('app.orca_action',true) IS DISTINCT FROM 'finance.read'
  OR p_limit IS NULL OR p_limit<1 OR p_limit>100 THEN
  RAISE EXCEPTION 'Invalid unmatched payment context' USING ERRCODE='42501';
 END IF;
 RETURN QUERY
  SELECT n.id,n.environment::text,n.external_notification_ref,n.masked_payload->>'amountVnd',
   n.masked_payload->>'content',n.masked_payload->>'code',n.masked_payload->>'gateway',
   n.masked_payload->>'transactionDate',n.received_at
  FROM public.payment_notifications n
  WHERE n.provider='SEPAY' AND n.authenticated AND n.processing_state='VERIFIED'
   AND n.payment_transaction_id IS NULL AND (p_before IS NULL OR n.received_at<p_before)
  ORDER BY n.received_at DESC, n.id DESC
  LIMIT p_limit;
END $$;

CREATE FUNCTION orca_sepay_manual_match(p_notification_id uuid, p_invoice_no text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE n public.payment_notifications%ROWTYPE; inv public.invoices%ROWTYPE; ob record;
 received numeric; remaining numeric; alloc numeric; deposit numeric:=0; receipt_id uuid;
 actor uuid:=nullif(current_setting('app.platform_user',true),'')::uuid;
BEGIN
 IF NOT public.orca_sepay_accountant_context()
  OR current_setting('app.orca_action',true) IS DISTINCT FROM 'finance.create' THEN
  RAISE EXCEPTION 'Invalid manual payment match context' USING ERRCODE='42501';
 END IF;
 SELECT * INTO n FROM public.payment_notifications WHERE id=p_notification_id AND provider='SEPAY' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'PAYMENT_EVIDENCE_NOT_FOUND' USING ERRCODE='P0002'; END IF;
 IF n.payment_transaction_id IS NOT NULL THEN
  RAISE EXCEPTION 'PAYMENT_EVIDENCE_ALREADY_POSTED' USING ERRCODE='23505';
 END IF;
 IF NOT n.authenticated OR n.processing_state<>'VERIFIED' THEN
  RAISE EXCEPTION 'PAYMENT_EVIDENCE_NOT_VERIFIED' USING ERRCODE='23514';
 END IF;
 SELECT * INTO inv FROM public.invoices WHERE upper(invoice_no)=upper(btrim(p_invoice_no)) AND status='ISSUED';
 IF NOT FOUND THEN RAISE EXCEPTION 'INVOICE_NOT_FOUND' USING ERRCODE='P0002'; END IF;
 PERFORM 1 FROM public.tenants WHERE id=inv.tenant_id FOR UPDATE;
 received:=(n.masked_payload->>'amountVnd')::numeric;
 remaining:=received;
 receipt_id:=gen_random_uuid();
 INSERT INTO public.payment_transactions(id,tenant_id,provider,environment,merchant_ref,internal_reference,provider_transaction_id,
   amount_vnd,currency,status,verified_at,verified_by_platform_user_id,evidence_key,updated_at)
  VALUES(receipt_id,inv.tenant_id,'SEPAY',n.environment,n.merchant_ref,'SEPAY:'||n.external_notification_ref,n.external_notification_ref,
   received,'VND','VERIFIED',now(),actor,'sepay:'||n.external_notification_ref,now());
 FOR ob IN SELECT o.id,o.purpose,o.amount_due_vnd,
   greatest(o.amount_due_vnd-coalesce((SELECT sum(a.amount_vnd) FROM public.payment_allocations a
    JOIN public.payment_transactions t ON t.id=a.payment_transaction_id AND t.tenant_id=a.tenant_id AND t.status='VERIFIED'
    WHERE a.payment_obligation_id=o.id AND a.tenant_id=o.tenant_id),0),0) AS outstanding
   FROM public.payment_obligations o WHERE o.tenant_id=inv.tenant_id AND o.invoice_id=inv.id AND o.status<>'CANCELLED'
   ORDER BY (o.purpose='DEPOSIT'),o.id FOR UPDATE OF o LOOP
  alloc:=least(remaining,ob.outstanding);
  IF alloc<=0 THEN CONTINUE; END IF;
  INSERT INTO public.payment_allocations(id,tenant_id,payment_transaction_id,payment_obligation_id,amount_vnd,allocation_reference)
   VALUES(gen_random_uuid(),inv.tenant_id,receipt_id,ob.id,alloc,receipt_id::text||':'||ob.id::text);
  UPDATE public.payment_obligations SET status=CASE WHEN alloc>=ob.outstanding THEN 'SATISFIED' ELSE 'PARTIAL' END::public."PaymentObligationStatus",
   updated_at=now() WHERE id=ob.id AND tenant_id=inv.tenant_id;
  IF ob.purpose='DEPOSIT' THEN deposit:=deposit+alloc; END IF;
  remaining:=remaining-alloc;
 END LOOP;
 IF received-deposit>0 THEN
  INSERT INTO public.seller_ledger_entries(id,tenant_id,account_kind,entry_type,signed_amount_vnd,source_type,source_id,component_key,effective_at,posted_at,evidence_ref)
   VALUES(gen_random_uuid(),inv.tenant_id,'OPERATING','PAYMENT',received-deposit,'SEPAY_RECEIPT',receipt_id,'RECEIPT',now(),now(),'sepay:'||n.external_notification_ref);
 END IF;
 IF deposit>0 THEN
  INSERT INTO public.seller_ledger_entries(id,tenant_id,account_kind,entry_type,signed_amount_vnd,source_type,source_id,component_key,effective_at,posted_at,evidence_ref)
   VALUES(gen_random_uuid(),inv.tenant_id,'DEPOSIT','PAYMENT',deposit,'SEPAY_RECEIPT',receipt_id,'RECEIPT',now(),now(),'sepay:'||n.external_notification_ref);
 END IF;
 UPDATE public.payment_notifications SET payment_transaction_id=receipt_id,processing_state='PROCESSED' WHERE id=n.id;
 INSERT INTO public.outbox_events(id,tenant_id,owner_scope,aggregate_type,aggregate_id,type,payload,updated_at)
  VALUES(gen_random_uuid(),inv.tenant_id,'TENANT','invoice',inv.id,'commercial.sepay_receipt_posted',
   jsonb_build_object('version','1.0','receiptId',receipt_id,'invoiceId',inv.id,'tenantId',inv.tenant_id,'matchedByPlatformUserId',actor),now());
 RETURN jsonb_build_object('receiptId',receipt_id,'tenantId',inv.tenant_id,'invoiceId',inv.id,
  'amountVnd',received::text,'unallocatedVnd',remaining::text);
END $$;

REVOKE ALL ON FUNCTION orca_sepay_unmatched(integer,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION orca_sepay_manual_match(uuid,text) FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['app_user','orca_app'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION orca_sepay_unmatched(integer,timestamptz) TO %I',r);
   EXECUTE format('GRANT EXECUTE ON FUNCTION orca_sepay_manual_match(uuid,text) TO %I',r);
  END IF;
 END LOOP;
END $$;

COMMIT;

BEGIN;

-- Dispatch only debt remittances into this path. Retain the existing invoice
-- matcher, including its authorization checks, behind a private function.
ALTER FUNCTION public.orca_sepay_post_receipt(uuid) RENAME TO orca_sepay_post_invoice_receipt;
ALTER FUNCTION public.orca_sepay_manual_match(uuid,text) RENAME TO orca_sepay_match_invoice_evidence;

-- A slash separates the two independently reported bank fields. Never form a
-- new reference by concatenating a suffix from one with a prefix from the other.
CREATE FUNCTION public.orca_sepay_reference_text(payload jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT regexp_replace(upper(coalesce(payload->>'content','')), '[^A-Z0-9]', '', 'g')
        || '/' || regexp_replace(upper(coalesce(payload->>'code','')), '[^A-Z0-9]', '', 'g')
$$;

CREATE FUNCTION public.orca_sepay_debt_refs(compact text) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT coalesce(array_agg(DISTINCT 'DBT-' || parts[1]), '{}'::text[])
 FROM regexp_matches(compact, '(?:ORCA)?DBT([0-9A-F]{32})(?![0-9A-F])', 'g') AS parts
$$;

-- Retain invoice attribution first. A partial payment that reaches operating
-- fees covers their net amount after the identified ledger credits. Every
-- posted line retains its original source and the signed lines sum to receipt.
CREATE FUNCTION public.orca_debt_received_lines(snapshot jsonb, received numeric, evidence_id uuid)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE
  debt numeric := (snapshot->>'amountVnd')::numeric;
  result jsonb := '[]';
  line jsonb;
  available numeric := received;
  applied numeric;
BEGIN
  IF received >= debt THEN
    result := snapshot->'lines';
    IF received > debt THEN
      result := result || jsonb_build_array(jsonb_build_object(
        'lineId',evidence_id, 'kind','LEDGER', 'sourceType','OPERATING_OVERPAYMENT', 'sourceId',evidence_id,
        'description','OPERATING_OVERPAYMENT', 'amountVnd',(received-debt)::text));
    END IF;
    RETURN result;
  END IF;

  FOR line IN SELECT value FROM jsonb_array_elements(snapshot->'lines') WHERE value->>'kind'='INVOICE' LOOP
    applied := least(available,(line->>'amountVnd')::numeric);
    IF applied > 0 THEN
      result := result || jsonb_build_array(line || jsonb_build_object('amountVnd',applied::text));
      available := available-applied;
    END IF;
  END LOOP;
  IF available=0 THEN RETURN result; END IF;

  FOR line IN SELECT value FROM jsonb_array_elements(snapshot->'lines')
              WHERE value->>'kind'='LEDGER' AND (value->>'amountVnd')::numeric<0 LOOP
    result := result || jsonb_build_array(line);
    available := available-(line->>'amountVnd')::numeric;
  END LOOP;
  FOR line IN SELECT value FROM jsonb_array_elements(snapshot->'lines')
              WHERE value->>'kind'='LEDGER' AND (value->>'amountVnd')::numeric>0 LOOP
    applied := least(available,(line->>'amountVnd')::numeric);
    IF applied > 0 THEN
      result := result || jsonb_build_array(line || jsonb_build_object('amountVnd',applied::text));
      available := available-applied;
    END IF;
  END LOOP;
  RETURN result;
END $$;

-- Called only by the two authenticated entry points, with the evidence row
-- locked. Lock order for financial writes: tenant, finance lock, request.
CREATE FUNCTION public.orca_sepay_apply_debt(n public.payment_notifications, debt_reference text, accountant uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  quote public.seller_debt_payments;
  seller uuid;
  snapshot jsonb;
  bill jsonb;
  line jsonb;
  received numeric;
  allocated numeric;
  obligation uuid;
  receipt uuid := gen_random_uuid();
  posted_request_id uuid;
  duplicate_reference boolean;
  excess numeric;
BEGIN
  SELECT tenant_id INTO seller FROM public.seller_debt_payments WHERE reference=debt_reference;
  IF NOT FOUND THEN RAISE EXCEPTION 'DEBT_PAYMENT_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  PERFORM 1 FROM public.tenants WHERE id=seller FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtextextended('seller-finance:'||seller::text,0));
  SELECT * INTO STRICT quote FROM public.seller_debt_payments WHERE reference=debt_reference FOR UPDATE;

  IF n.payment_transaction_id IS NOT NULL THEN
    SELECT * INTO quote FROM public.seller_debt_payments p
      WHERE p.tenant_id=seller AND p.receipt_id=n.payment_transaction_id
        AND (p.id=quote.id OR p.source_payment_id=quote.id);
    IF FOUND THEN
      SELECT coalesce(sum((value->>'amountVnd')::numeric),0) INTO excess
        FROM jsonb_array_elements(quote.posted_lines) WHERE value->>'sourceType'='OPERATING_OVERPAYMENT';
      RETURN jsonb_build_object('receiptId',quote.receipt_id,'tenantId',seller,'debtPaymentId',quote.id,
        'amountVnd',quote.posted_amount_vnd::text,'unallocatedVnd',excess::text);
    END IF;
    RAISE EXCEPTION 'PAYMENT_EVIDENCE_ALREADY_POSTED' USING ERRCODE='23505';
  END IF;
  IF n.processing_state<>'VERIFIED' OR coalesce(n.masked_payload->>'amountVnd','') !~ '^[1-9][0-9]{0,17}$'
     OR EXISTS (SELECT FROM public.reconciliation_batch_remittances WHERE payment_notification_id=n.id) THEN
    RAISE EXCEPTION 'PAYMENT_EVIDENCE_NOT_VERIFIED' USING ERRCODE='23514';
  END IF;
  duplicate_reference := quote.status='POSTED';
  IF duplicate_reference AND accountant IS NULL THEN RETURN NULL; END IF;
  received := (n.masked_payload->>'amountVnd')::numeric;
  snapshot := public.orca_debt_payment_snapshot(seller);
  IF accountant IS NULL AND (quote.status<>'PENDING' OR quote.amount_vnd<>received
     OR quote.amount_vnd<>(snapshot->>'amountVnd')::numeric OR quote.lines IS DISTINCT FROM snapshot->'lines') THEN
    UPDATE public.seller_debt_payments SET status='REVIEW' WHERE id=quote.id;
    RETURN NULL;
  END IF;

  bill := public.orca_debt_received_lines(snapshot,received,n.id);
  IF coalesce((SELECT sum((value->>'amountVnd')::numeric) FROM jsonb_array_elements(bill)),0)<>received THEN
    RAISE EXCEPTION 'Debt receipt lines do not balance' USING ERRCODE='23514';
  END IF;
  INSERT INTO public.payment_transactions(id,tenant_id,provider,environment,merchant_ref,internal_reference,
      provider_transaction_id,amount_vnd,currency,status,verified_at,verified_by_platform_user_id,evidence_key,updated_at)
    VALUES(receipt,seller,'SEPAY',n.environment,n.merchant_ref,'SEPAY:'||n.external_notification_ref,
      n.external_notification_ref,received,'VND','VERIFIED',now(),accountant,'sepay:'||n.external_notification_ref,now());

  FOR line IN SELECT value FROM jsonb_array_elements(bill) WHERE value->>'kind'='INVOICE' LOOP
    obligation := (line->>'obligationId')::uuid;
    allocated := (line->>'amountVnd')::numeric;
    INSERT INTO public.payment_allocations(id,tenant_id,payment_transaction_id,payment_obligation_id,amount_vnd,allocation_reference)
      VALUES(gen_random_uuid(),seller,receipt,obligation,allocated,receipt::text||':'||obligation::text);
    UPDATE public.payment_obligations o SET updated_at=now(), status=CASE WHEN o.amount_due_vnd<=
      coalesce((SELECT sum(a.amount_vnd) FROM public.payment_allocations a JOIN public.payment_transactions t
        ON t.id=a.payment_transaction_id AND t.tenant_id=a.tenant_id AND t.status='VERIFIED'
        WHERE a.tenant_id=seller AND a.payment_obligation_id=o.id),0)
      +coalesce((SELECT sum(f.amount_vnd) FROM public.ledger_obligation_offsets f
        WHERE f.tenant_id=seller AND f.payment_obligation_id=o.id),0)
      THEN 'SATISFIED' ELSE 'PARTIAL' END::public."PaymentObligationStatus"
      WHERE o.id=obligation AND o.tenant_id=seller AND o.purpose<>'DEPOSIT' AND o.status<>'CANCELLED';
    IF NOT FOUND THEN RAISE EXCEPTION 'Invalid debt bill obligation' USING ERRCODE='23514'; END IF;
  END LOOP;

  INSERT INTO public.seller_ledger_entries(id,tenant_id,account_kind,entry_type,signed_amount_vnd,
      source_type,source_id,component_key,effective_at,posted_at,evidence_ref)
    VALUES(gen_random_uuid(),seller,'OPERATING','PAYMENT',received,'SEPAY_RECEIPT',receipt,
      'RECEIPT',now(),now(),'sepay:'||n.external_notification_ref);
  UPDATE public.payment_notifications SET payment_transaction_id=receipt,processing_state='PROCESSED' WHERE id=n.id;
  posted_request_id := quote.id;
  IF duplicate_reference THEN
    -- This is a different bank transaction. Preserve the first receipt and
    -- explicitly attach a new receipt to the reference the seller actually used.
    posted_request_id := gen_random_uuid();
    INSERT INTO public.seller_debt_payments (id,tenant_id,reference,amount_vnd,lines,status,
        receipt_id,source_payment_id,posted_amount_vnd,posted_lines)
      VALUES (posted_request_id,seller,'DBT-'||upper(replace(posted_request_id::text,'-','')),
        received,bill,'POSTED',receipt,coalesce(quote.source_payment_id,quote.id),received,bill);
  ELSE
    UPDATE public.seller_debt_payments SET receipt_id=receipt,status='POSTED',
      posted_amount_vnd=received,posted_lines=bill WHERE id=quote.id;
  END IF;
  -- A transfer against a replaced request can make its replacement stale.
  UPDATE public.seller_debt_payments SET status='SUPERSEDED' WHERE tenant_id=seller AND status='PENDING';
  INSERT INTO public.outbox_events(id,tenant_id,owner_scope,aggregate_type,aggregate_id,type,payload,updated_at)
    VALUES(gen_random_uuid(),seller,'TENANT','debt_payment',posted_request_id,'commercial.debt_payment_posted',
      jsonb_build_object('version','1.0','receiptId',receipt,'debtPaymentId',posted_request_id,'tenantId',seller,
        'amountVnd',received::text,'matchedByPlatformUserId',accountant),now());
  excess := greatest(0,received-(snapshot->>'amountVnd')::numeric);
  RETURN jsonb_build_object('receiptId',receipt,'tenantId',seller,'debtPaymentId',posted_request_id,
    'amountVnd',received::text,'unallocatedVnd',excess::text);
END $$;

CREATE FUNCTION public.orca_sepay_post_receipt(p_notification_id uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  n public.payment_notifications;
  compact text;
  refs text[];
BEGIN
  SELECT * INTO n FROM public.payment_notifications WHERE id=p_notification_id FOR UPDATE;
  IF NOT FOUND OR n.provider<>'SEPAY' OR NOT n.authenticated
    OR session_user NOT IN ('app_user','orca_app')
    OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'SEPAY_WEBHOOK'
    OR current_setting('app.orca_action',true) IS DISTINCT FROM 'sepay_webhook.create'
    OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
    OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL
    OR nullif(current_setting('app.current_tenant',true),'') IS NOT NULL
    OR current_setting('app.sepay_environment',true) IS DISTINCT FROM n.environment::text
    OR current_setting('app.sepay_merchant',true) IS DISTINCT FROM n.merchant_ref
    OR current_setting('app.sepay_event_ref',true) IS DISTINCT FROM n.external_notification_ref THEN
    RAISE EXCEPTION 'Invalid SePay posting context' USING ERRCODE='42501';
  END IF;
  IF n.payment_transaction_id IS NOT NULL THEN RETURN 'POSTED'; END IF;
  compact := public.orca_sepay_reference_text(n.masked_payload);
  refs := public.orca_sepay_debt_refs(compact);
  IF cardinality(refs)=0 AND strpos(compact,'ORCADBT')=0 THEN
    RETURN public.orca_sepay_post_invoice_receipt(n.id);
  END IF;
  IF cardinality(refs)<>1 OR compact ~ 'ORCA(SUB|ONB|FUL)' OR n.processing_state<>'VERIFIED'
     OR NOT EXISTS(SELECT FROM public.seller_debt_payments WHERE reference=refs[1])
     OR EXISTS(SELECT FROM public.reconciliation_batch_remittances WHERE payment_notification_id=n.id) THEN
    RETURN 'UNMATCHED';
  END IF;
  IF public.orca_sepay_apply_debt(n,refs[1],NULL) IS NULL THEN RETURN 'UNMATCHED'; END IF;
  RETURN 'POSTED';
END $$;

CREATE FUNCTION public.orca_sepay_match_debt(p_notification_id uuid,p_reference text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE n public.payment_notifications; compact text; refs text[]; requested text:=upper(btrim(p_reference));
BEGIN
  IF public.orca_sepay_accountant_context() IS NOT TRUE OR current_setting('app.orca_action',true) IS DISTINCT FROM 'finance.create' THEN
    RAISE EXCEPTION 'Invalid manual debt match context' USING ERRCODE='42501';
  END IF;
  SELECT * INTO n FROM public.payment_notifications WHERE id=p_notification_id AND provider='SEPAY' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PAYMENT_EVIDENCE_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF NOT n.authenticated THEN RAISE EXCEPTION 'PAYMENT_EVIDENCE_NOT_VERIFIED' USING ERRCODE='23514'; END IF;
  compact:=public.orca_sepay_reference_text(n.masked_payload);
  refs:=public.orca_sepay_debt_refs(compact);
  IF compact ~ 'ORCA(SUB|ONB|FUL)' OR cardinality(refs)>1
     OR (cardinality(refs)=1 AND refs[1]<>requested
         AND EXISTS (SELECT FROM public.seller_debt_payments WHERE reference=refs[1])) THEN
    RAISE EXCEPTION 'DEBT_PAYMENT_REFERENCE_CONFLICT' USING ERRCODE='23514';
  END IF;
  RETURN public.orca_sepay_apply_debt(n,requested,current_setting('app.platform_user')::uuid);
END $$;

CREATE FUNCTION public.orca_sepay_manual_match(p_notification_id uuid,p_invoice_no text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.orca_sepay_accountant_context() IS NOT TRUE OR current_setting('app.orca_action',true) IS DISTINCT FROM 'finance.create' THEN
    RAISE EXCEPTION 'Invalid manual payment match context' USING ERRCODE='42501';
  END IF;
  IF EXISTS(SELECT FROM public.payment_notifications n WHERE n.id=p_notification_id
      AND (strpos(public.orca_sepay_reference_text(n.masked_payload),'ORCADBT')>0
       OR cardinality(public.orca_sepay_debt_refs(public.orca_sepay_reference_text(n.masked_payload)))>0)) THEN
    RAISE EXCEPTION 'DEBT_PAYMENT_REFERENCE_CONFLICT' USING ERRCODE='23514';
  END IF;
  RETURN public.orca_sepay_match_invoice_evidence(p_notification_id,p_invoice_no);
END $$;

-- The carrier collection screen shares verified bank evidence with seller
-- accounting. A seller's debt transfer cannot fund a carrier remittance.
CREATE FUNCTION public.orca_recon_protect_debt_evidence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF EXISTS(SELECT FROM public.payment_notifications n WHERE n.id=NEW.payment_notification_id
      AND (strpos(public.orca_sepay_reference_text(n.masked_payload),'ORCADBT')>0
       OR cardinality(public.orca_sepay_debt_refs(public.orca_sepay_reference_text(n.masked_payload)))>0)) THEN
    RAISE EXCEPTION 'REMITTANCE_INVALID' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER protect_debt_evidence BEFORE INSERT ON public.reconciliation_batch_remittances
FOR EACH ROW WHEN (NEW.payment_notification_id IS NOT NULL) EXECUTE FUNCTION public.orca_recon_protect_debt_evidence();

-- A debt receipt can fund several invoices and therefore has no single invoice id.
CREATE OR REPLACE FUNCTION public.orca_sepay_posted_context(p_notification_id uuid)
RETURNS TABLE ("tenantId" uuid, "invoiceId" uuid, "receiptId" uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT pt.tenant_id,CASE WHEN d.id IS NULL THEN po.invoice_id END,pt.id
 FROM public.payment_notifications n
 JOIN public.payment_transactions pt ON pt.id=n.payment_transaction_id
 LEFT JOIN public.seller_debt_payments d ON d.receipt_id=pt.id AND d.tenant_id=pt.tenant_id
 LEFT JOIN public.payment_allocations pa ON d.id IS NULL AND pa.payment_transaction_id=pt.id AND pa.tenant_id=pt.tenant_id
 LEFT JOIN public.payment_obligations po ON po.id=pa.payment_obligation_id AND po.tenant_id=pt.tenant_id
 WHERE n.id=p_notification_id AND n.provider='SEPAY' AND n.authenticated AND n.processing_state='PROCESSED'
   AND session_user IN ('app_user','orca_app')
   AND current_setting('app.actor_scope',true)='SEPAY_WEBHOOK' AND current_setting('app.orca_action',true)='sepay_webhook.create'
   AND current_setting('app.sepay_environment',true)=n.environment::text
   AND current_setting('app.sepay_merchant',true)=n.merchant_ref
   AND current_setting('app.sepay_event_ref',true)=n.external_notification_ref
 LIMIT 1
$$;

REVOKE ALL ON FUNCTION public.orca_sepay_post_invoice_receipt(uuid), public.orca_sepay_match_invoice_evidence(uuid,text),
 public.orca_sepay_reference_text(jsonb),public.orca_sepay_debt_refs(text),public.orca_debt_received_lines(jsonb,numeric,uuid),
 public.orca_sepay_apply_debt(public.payment_notifications,text,uuid),public.orca_recon_protect_debt_evidence(),
 public.orca_sepay_post_receipt(uuid),public.orca_sepay_manual_match(uuid,text),public.orca_sepay_match_debt(uuid,text) FROM PUBLIC;

DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['app_user','orca_app'] LOOP
   IF EXISTS(SELECT FROM pg_roles WHERE rolname=r) THEN
     EXECUTE format('REVOKE ALL ON FUNCTION public.orca_sepay_post_invoice_receipt(uuid),public.orca_sepay_match_invoice_evidence(uuid,text) FROM %I',r);
     EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_sepay_post_receipt(uuid),public.orca_sepay_manual_match(uuid,text),public.orca_sepay_match_debt(uuid,text) TO %I',r);
   END IF;
 END LOOP;
END $$;
COMMIT;

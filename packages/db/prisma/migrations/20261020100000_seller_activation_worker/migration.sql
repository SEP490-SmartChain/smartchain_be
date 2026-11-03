-- SS-1277: activate a funded seller after a SePay receipt is posted.
-- The worker role may not mutate tenants (orca_commercial_worker_tenant_guard), so activation is one
-- narrowly-scoped SECURITY DEFINER function: it claims only 'commercial.sepay_receipt_posted' events,
-- repeats the funding check of currentContractFunded (commercial-activation.ts) and only ever moves
-- PENDING_ACTIVATION -> ACTIVE. It is idempotent: an already-ACTIVE seller just closes the event.
BEGIN;

CREATE FUNCTION orca_commercial_activate_next() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE ev public.outbox_events%ROWTYPE; t public.tenants%ROWTYPE; c public.seller_contracts%ROWTYPE;
 monthly numeric; paid_fee numeric; paid_deposit numeric; eligible boolean:=false; outcome text; now_ts timestamptz:=now();
BEGIN
 IF session_user<>'orca_worker_app'
  OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'SYSTEM'
  OR current_setting('app.system_job',true) IS DISTINCT FROM 'commercial_activation'
  OR nullif(current_setting('app.job_id',true),'') IS NULL
  OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
  OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL THEN
  RAISE EXCEPTION 'Invalid seller activation context' USING ERRCODE='42501';
 END IF;
 SELECT * INTO ev FROM public.outbox_events
  WHERE type='commercial.sepay_receipt_posted' AND aggregate_type='invoice' AND status='PENDING'
   AND available_at<=now_ts AND tenant_id IS NOT NULL
  ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','IDLE'); END IF;
 SELECT * INTO t FROM public.tenants WHERE id=ev.tenant_id FOR UPDATE;
 IF t.service_status::text='ACTIVE' THEN
  outcome:='ALREADY_ACTIVE';
 ELSE
  IF t.status::text='ACTIVE' AND t.deleted_at IS NULL AND t.service_status::text='PENDING_ACTIVATION'
   AND t.current_contract_id IS NOT NULL THEN
   SELECT * INTO c FROM public.seller_contracts WHERE id=t.current_contract_id AND tenant_id=t.id
    AND status::text IN ('ACCEPTED','CONFIRMED') AND effective_from<=now_ts AND (effective_to IS NULL OR effective_to>now_ts);
   IF FOUND THEN
    SELECT monthly_fee_vnd INTO monthly FROM public.service_plan_versions WHERE id=c.plan_version_id;
    SELECT coalesce(sum(a.amount_vnd) FILTER (WHERE o.purpose::text='PLAN_FEE'),0),
           coalesce(sum(a.amount_vnd) FILTER (WHERE o.purpose::text='DEPOSIT'),0)
     INTO paid_fee, paid_deposit
     FROM public.payment_obligations o
     JOIN public.payment_allocations a ON a.payment_obligation_id=o.id AND a.tenant_id=o.tenant_id
     JOIN public.payment_transactions p ON p.id=a.payment_transaction_id AND p.tenant_id=a.tenant_id AND p.status::text='VERIFIED'
     WHERE o.tenant_id=t.id AND o.contract_id=c.id AND o.period_key='INITIAL:'||c.id::text
      AND o.purpose::text IN ('PLAN_FEE','DEPOSIT');
    eligible:=monthly IS NOT NULL AND paid_fee>=monthly AND paid_deposit>=c.deposit_required_vnd
     AND EXISTS(SELECT 1 FROM public.users u
      WHERE u.tenant_id=t.id AND u.status::text='ACTIVE' AND u.deleted_at IS NULL AND u.email_verified_at IS NOT NULL
       AND EXISTS(SELECT 1 FROM public.user_roles ur JOIN public.roles r ON r.id=ur.role_id
         WHERE ur.user_id=u.id AND ur.tenant_id=t.id AND r.deleted_at IS NULL AND r.code='SELLER_OWNER')
       AND NOT EXISTS(SELECT 1 FROM public.user_roles ur JOIN public.roles r ON r.id=ur.role_id
         WHERE ur.user_id=u.id AND ur.tenant_id=t.id AND r.deleted_at IS NULL AND r.code NOT IN ('SELLER_OWNER','SELLER_STAFF')));
   END IF;
  END IF;
  IF eligible THEN
   UPDATE public.tenants SET service_status='ACTIVE',service_activated_at=now_ts,service_version=service_version+1,updated_at=now_ts WHERE id=t.id;
   INSERT INTO public.outbox_events(id,tenant_id,owner_scope,aggregate_type,aggregate_id,type,payload,updated_at)
    VALUES(gen_random_uuid(),t.id,'TENANT','contract',t.current_contract_id,'commercial.service_activated',
     jsonb_build_object('version','1.0','tenantId',t.id,'contractId',t.current_contract_id,'activatedAt',now_ts),now_ts);
   outcome:='ACTIVATED';
  ELSE
   outcome:='WAITING';
  END IF;
 END IF;
 IF outcome='WAITING' THEN
  UPDATE public.outbox_events SET attempts=attempts+1,available_at=now_ts+interval '1 minute',
   status=CASE WHEN attempts>=4 THEN 'FAILED'::public."OutboxStatus" ELSE 'PENDING'::public."OutboxStatus" END,
   last_error='COMMERCIAL.ACTIVATION_NOT_ELIGIBLE',updated_at=now_ts WHERE id=ev.id;
 ELSE
  UPDATE public.outbox_events SET status='PUBLISHED',published_at=now_ts,last_error=NULL,updated_at=now_ts WHERE id=ev.id;
 END IF;
 RETURN jsonb_build_object('status',outcome,'tenantId',t.id);
END $$;
REVOKE ALL ON FUNCTION orca_commercial_activate_next() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_commercial_activate_next() TO orca_worker_app;

COMMIT;

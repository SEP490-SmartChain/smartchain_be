-- SS-1301: opening a line dispute changes the reviewed revision, never money.
-- Existing Owner confirmation and Accountant/worker transitions remain guarded.
BEGIN;
SET LOCAL lock_timeout='5s';
-- Both the permissive policy and restrictive guard must allow this exact
-- metadata path. No generic finance or resource helper is broadened.
ALTER POLICY orca_update ON payout_statements
 USING(public.orca_resource_allowed('statement_review',tenant_id,NULL::uuid,'update') OR (current_setting('app.actor_scope',true)='TENANT'
  AND current_setting('app.orca_action',true)='payout_review.create'
  AND tenant_id::text=current_setting('app.current_tenant',true)
  AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
  AND public.orca_resource_allowed('payout_review',tenant_id,NULL::uuid,'create')))
 WITH CHECK(public.orca_resource_allowed('statement_review',tenant_id,NULL::uuid,'update') OR (current_setting('app.actor_scope',true)='TENANT'
  AND current_setting('app.orca_action',true)='payout_review.create'
  AND tenant_id::text=current_setting('app.current_tenant',true)
  AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
  AND public.orca_resource_allowed('payout_review',tenant_id,NULL::uuid,'create')));
ALTER POLICY orca_update_guard ON payout_statements
 USING(public.orca_resource_allowed('statement_review',tenant_id,NULL::uuid,'update') OR (current_setting('app.actor_scope',true)='TENANT'
  AND current_setting('app.orca_action',true)='payout_review.create'
  AND tenant_id::text=current_setting('app.current_tenant',true)
  AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
  AND public.orca_resource_allowed('payout_review',tenant_id,NULL::uuid,'create')))
 WITH CHECK(public.orca_resource_allowed('statement_review',tenant_id,NULL::uuid,'update') OR (current_setting('app.actor_scope',true)='TENANT'
  AND current_setting('app.orca_action',true)='payout_review.create'
  AND tenant_id::text=current_setting('app.current_tenant',true)
  AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
  AND public.orca_resource_allowed('payout_review',tenant_id,NULL::uuid,'create')));
CREATE OR REPLACE FUNCTION orca_owner_statement_review_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN

 IF TG_OP='UPDATE' AND OLD.cutoff_at IS NOT NULL AND OLD.status='SENT' AND NEW.status='SENT'
  AND NEW.version=OLD.version+1
  AND (to_jsonb(NEW)-ARRAY['version','updated_at']) IS NOT DISTINCT FROM (to_jsonb(OLD)-ARRAY['version','updated_at'])
  AND current_setting('app.actor_scope',true)='TENANT'
  AND current_setting('app.orca_action',true)='payout_review.create'
  AND NEW.tenant_id::text=current_setting('app.current_tenant',true)
  AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
  AND public.orca_resource_allowed('payout_review',NEW.tenant_id,NULL::uuid,'create')
  AND EXISTS(SELECT 1 FROM public.payout_disputes d JOIN public.payout_lines l ON l.id=d.payout_line_id AND l.tenant_id=d.tenant_id
    WHERE l.statement_id=NEW.id AND l.tenant_id=NEW.tenant_id AND d.status='OPEN') THEN
  RETURN NEW;
 END IF;
 IF current_setting('app.actor_scope',true)='TENANT' THEN
  IF OLD.status<>'SENT' OR NEW.status<>'CONFIRMED'
   OR NEW.confirmed_by_user_id IS DISTINCT FROM nullif(current_setting('app.seller_user',true),'')::uuid OR NEW.confirmed_at IS NULL
   OR (to_jsonb(NEW)-ARRAY['status','confirmed_by_user_id','confirmed_at','updated_at','version']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','confirmed_by_user_id','confirmed_at','updated_at','version'])
   OR (OLD.cutoff_at IS NOT NULL AND (NEW.version<>OLD.version+1 OR NEW.confirmed_at>=OLD.review_deadline_at)) THEN
   RAISE EXCEPTION 'Seller can only confirm an open sent statement' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION orca_payout_snapshot_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN

 IF TG_OP='UPDATE' AND OLD.cutoff_at IS NOT NULL AND OLD.status='SENT' AND NEW.status='SENT'
  AND NEW.version=OLD.version+1
  AND (to_jsonb(NEW)-ARRAY['version','updated_at']) IS NOT DISTINCT FROM (to_jsonb(OLD)-ARRAY['version','updated_at'])
  AND current_setting('app.actor_scope',true)='TENANT'
  AND current_setting('app.orca_action',true)='payout_review.create'
  AND NEW.tenant_id::text=current_setting('app.current_tenant',true)
  AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
  AND public.orca_resource_allowed('payout_review',NEW.tenant_id,NULL::uuid,'create')
  AND EXISTS(SELECT 1 FROM public.payout_disputes d JOIN public.payout_lines l ON l.id=d.payout_line_id AND l.tenant_id=d.tenant_id
    WHERE l.statement_id=NEW.id AND l.tenant_id=NEW.tenant_id AND d.status='OPEN') THEN
  RETURN NEW;
 END IF;
 IF OLD.cutoff_at IS NULL THEN IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END IF;
 IF TG_OP='DELETE' OR OLD.status IN ('PAID','CLOSED') THEN RAISE EXCEPTION 'Reviewed payout evidence is immutable' USING ERRCODE='23514'; END IF;
 IF NEW.status IN ('SENT','APPROVED','CLOSED','PAID') AND NOT (OLD.status='DRAFT' AND NEW.status='CLOSED' AND current_setting('app.system_job',true)='billing_payout_review' AND public.orca_payout_worker_scope(NEW.tenant_id)) AND
  (current_setting('app.actor_scope',true) IS DISTINCT FROM 'PLATFORM' OR NOT public.orca_has_platform_role(ARRAY['ORCA_ACCOUNTANT'])) THEN
  RAISE EXCEPTION 'Payout send, approval and remittance require Accountant' USING ERRCODE='42501'; END IF;
 IF (NEW.status='APPROVED' OR (NEW.status='CLOSED' AND OLD.status<>'DRAFT')) AND NEW.approved_by_platform_user_id::text IS DISTINCT FROM current_setting('app.platform_user',true) THEN
  RAISE EXCEPTION 'Payout approval actor must match current Accountant' USING ERRCODE='42501'; END IF;
 IF NEW.status='CONFIRMED' AND current_setting('app.actor_scope',true) IS DISTINCT FROM 'TENANT' THEN
  RAISE EXCEPTION 'Only Owner confirms reviewed lines' USING ERRCODE='42501'; END IF;
 IF NEW.status='AUTO_CONFIRMED' AND (current_setting('app.system_job',true) IS DISTINCT FROM 'billing_payout_review' OR NOT public.orca_payout_worker_scope(NEW.tenant_id)) THEN
  RAISE EXCEPTION 'Scoped deadline worker required' USING ERRCODE='42501'; END IF;
 IF (to_jsonb(NEW)-ARRAY['status','version','confirmed_by_user_id','confirmed_at','approved_by_platform_user_id','approved_at','approved_amount_vnd','sent_at','closed_at','updated_at'])
  IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version','confirmed_by_user_id','confirmed_at','approved_by_platform_user_id','approved_at','approved_amount_vnd','sent_at','closed_at','updated_at'])
  OR NEW.version<>OLD.version+1 THEN RAISE EXCEPTION 'Payout snapshot or version changed' USING ERRCODE='23514'; END IF;
 IF NOT ((OLD.status='DRAFT' AND NEW.status='SENT' AND NEW.sent_at IS NOT NULL AND NEW.sent_at<OLD.review_deadline_at)
  OR (OLD.status='SENT' AND NEW.status='CONFIRMED' AND NEW.confirmed_at<OLD.review_deadline_at)
  OR (OLD.status='SENT' AND NEW.status='AUTO_CONFIRMED' AND NEW.confirmed_at>=OLD.review_deadline_at)
  OR (OLD.status='DRAFT' AND NEW.status='CLOSED' AND NEW.closed_at>=OLD.review_deadline_at AND NEW.approved_at IS NULL AND NEW.approved_amount_vnd IS NULL)
  OR (OLD.status IN ('CONFIRMED','AUTO_CONFIRMED') AND NEW.status IN ('APPROVED','CLOSED') AND NEW.approved_by_platform_user_id IS NOT NULL AND NEW.approved_at IS NOT NULL
   AND extract(isodow FROM NEW.approved_at AT TIME ZONE 'Asia/Ho_Chi_Minh')=3
   AND ((NEW.status='APPROVED' AND NEW.approved_amount_vnd>0) OR (NEW.status='CLOSED' AND NEW.approved_amount_vnd=0 AND NEW.closed_at IS NOT NULL)))
  OR (OLD.status='APPROVED' AND NEW.status='PAID' AND NEW.closed_at IS NOT NULL)) THEN
  RAISE EXCEPTION 'Invalid payout transition' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
COMMIT;

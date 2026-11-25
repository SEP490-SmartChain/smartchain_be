-- On-demand payout statement: an Accountant settles a chosen period without waiting for the
-- BR-60 weekly calendar (product decision 2026-11-24, docs/ON-DEMAND-PAYOUT.md). Every money guard
-- still applies: verified COD only, one allocation per ledger entry, Seller confirmation, Accountant
-- approval and an evidenced transfer that cannot precede approval or be in the future.
BEGIN;
SET LOCAL lock_timeout='10s';
CREATE TYPE "PayoutCycleKind" AS ENUM ('WEEKLY', 'ON_DEMAND');
ALTER TABLE payout_statements ADD COLUMN cycle_kind "PayoutCycleKind" NOT NULL DEFAULT 'WEEKLY';

-- Weekly transitions are unchanged. ON_DEMAND is approved after the Seller's own confirmation
-- (never auto-confirmed or auto-closed) instead of after the Tuesday review deadline.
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
 IF NEW.status IN ('SENT','APPROVED','CLOSED','PAID') AND NOT (OLD.status='DRAFT' AND NEW.status='SENT' AND current_setting('app.system_job',true)='billing_payout' AND public.orca_payout_worker_scope(NEW.tenant_id)) AND NOT (OLD.status='DRAFT' AND NEW.status='CLOSED' AND current_setting('app.system_job',true)='billing_payout_review' AND public.orca_payout_worker_scope(NEW.tenant_id)) AND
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
  OR (OLD.cycle_kind='WEEKLY' AND OLD.status='SENT' AND NEW.status='AUTO_CONFIRMED' AND NEW.confirmed_at>=OLD.review_deadline_at)
  OR (OLD.cycle_kind='WEEKLY' AND OLD.status='DRAFT' AND NEW.status='CLOSED' AND NEW.closed_at>=OLD.review_deadline_at AND NEW.approved_at IS NULL AND NEW.approved_amount_vnd IS NULL)
  OR (OLD.status IN ('CONFIRMED','AUTO_CONFIRMED') AND NEW.status IN ('APPROVED','CLOSED') AND NEW.approved_by_platform_user_id IS NOT NULL AND NEW.approved_at IS NOT NULL
   AND ((OLD.cycle_kind='WEEKLY' AND NEW.approved_at>=OLD.review_deadline_at AND NEW.approved_at<OLD.cutoff_at+interval '7 days')
    OR (OLD.cycle_kind='ON_DEMAND' AND OLD.status='CONFIRMED' AND NEW.approved_at>=OLD.confirmed_at AND NEW.approved_at<=now()))
   AND ((NEW.status='APPROVED' AND NEW.approved_amount_vnd>0) OR (NEW.status='CLOSED' AND NEW.approved_amount_vnd=0 AND NEW.closed_at IS NOT NULL)))
  OR (OLD.status='APPROVED' AND NEW.status='PAID' AND NEW.closed_at IS NOT NULL)) THEN
  RAISE EXCEPTION 'Invalid payout transition' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION orca_weekly_transfer_window_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE p public.payout_statements;
BEGIN
 IF NEW.transfer_kind<>'WEEKLY' THEN RETURN NEW; END IF;
 SELECT * INTO p FROM public.payout_statements WHERE id=NEW.statement_id;
 IF p.cutoff_at IS NULL THEN RETURN NEW; END IF;
 IF NEW.status='CONFIRMED' THEN
  IF p.approved_at IS NULL OR NEW.confirmed_at IS NULL OR NEW.confirmed_at<p.approved_at OR NEW.confirmed_at>now() THEN
   RAISE EXCEPTION 'PAYOUT_TRANSFER_INVALID' USING ERRCODE='23514'; END IF;
  IF p.cycle_kind='ON_DEMAND' THEN
   NEW.is_late:=false;
  ELSE
   IF NEW.confirmed_at<p.review_deadline_at OR NEW.confirmed_at>=p.cutoff_at+interval '7 days' THEN
    RAISE EXCEPTION 'PAYOUT_TRANSFER_INVALID' USING ERRCODE='23514'; END IF;
   NEW.is_late:=(NEW.confirmed_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date<>(p.review_deadline_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION orca_weekly_transfer_window_guard() FROM PUBLIC;
COMMIT;

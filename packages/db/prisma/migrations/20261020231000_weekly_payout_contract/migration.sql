-- SS-1012. Additive columns preserve legacy statements; newly generated statements
-- have cutoff_at and participate in the complete frozen review/payment contract.
ALTER TYPE "PayoutStatementStatus" ADD VALUE IF NOT EXISTS 'CLOSED';
BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE payout_statements ADD COLUMN version integer NOT NULL DEFAULT 1,
 ADD COLUMN cutoff_at timestamptz, ADD COLUMN opening_balance_vnd numeric(20,0) NOT NULL DEFAULT 0,
 ADD COLUMN closing_balance_vnd numeric(20,0) NOT NULL DEFAULT 0,
 ADD COLUMN approved_amount_vnd numeric(20,0), ADD COLUMN sent_at timestamptz, ADD COLUMN closed_at timestamptz;
ALTER TABLE payout_transfers ADD COLUMN request_hash text;
ALTER TABLE payout_disputes ADD COLUMN resolution_reason text;
ALTER TABLE payout_statements ADD CONSTRAINT payout_review_snapshot_check CHECK(cutoff_at IS NULL OR
 (version>0 AND eligible_amount_vnd>=0 AND period_start<period_end AND cutoff_at<review_deadline_at
  AND (approved_amount_vnd IS NULL OR approved_amount_vnd BETWEEN 0 AND eligible_amount_vnd)));
CREATE UNIQUE INDEX payout_frozen_period_once ON payout_statements(tenant_id,period_start,period_end) WHERE cutoff_at IS NOT NULL;
CREATE TABLE payout_operations(
 id uuid PRIMARY KEY,tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 reference uuid NOT NULL,kind text NOT NULL CHECK(kind IN ('SEND','CONFIRM','DISPUTE','RESOLVE','APPROVE','PAY','OFFSET','REFUND')),
 request_hash text NOT NULL,result jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(tenant_id,reference));
ALTER TABLE payout_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE payout_operations FORCE ROW LEVEL SECURITY;

CREATE FUNCTION orca_payout_worker_scope(seller uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT session_user='orca_worker_app' AND current_setting('app.actor_scope',true)='SYSTEM'
 AND current_setting('app.system_job',true) IN ('billing_payout','billing_payout_review','ledger_credit')
 AND current_setting('app.orca_action',true)='finance.create'
 AND nullif(current_setting('app.seller_user',true),'') IS NULL
 AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND nullif(current_setting('app.job_id',true),'') IS NOT NULL
 AND nullif(current_setting('app.current_tenant',true),'') IS NOT NULL
 AND (seller IS NULL OR seller::text=current_setting('app.current_tenant',true))
$$;
REVOKE ALL ON FUNCTION orca_payout_worker_scope(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_payout_worker_scope(uuid) TO PUBLIC;

ALTER FUNCTION orca_resource_allowed(text,uuid,uuid,text) RENAME TO orca_resource_allowed_before_ss1012;
CREATE FUNCTION orca_resource_allowed(resource text,seller uuid,warehouse uuid,operation text) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE job text:=current_setting('app.system_job',true); action text:=current_setting('app.orca_action',true);
BEGIN
 IF job IN ('billing_payout','billing_payout_review','ledger_credit') THEN
  IF NOT public.orca_payout_worker_scope(seller) THEN RETURN false; END IF;
  RETURN (resource='finance' AND (operation IN ('read','create') OR (job<>'ledger_credit' AND operation='update')))
   OR (job<>'ledger_credit' AND resource IN ('statement_review','payout_review') AND operation IN ('read','create','update'))
   OR (resource='outbox' AND operation='create');
 END IF;
 IF seller::text=current_setting('app.current_tenant',true) AND warehouse IS NULL THEN
  IF operation='read' AND action='finance.read' AND resource IN ('statement_review','payout_review') AND
   ((current_setting('app.actor_scope',true)='TENANT' AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])) OR
    (current_setting('app.actor_scope',true)='PLATFORM' AND public.orca_has_platform_role(ARRAY['ORCA_ADMIN','ORCA_ACCOUNTANT']))) THEN RETURN true; END IF;
  IF current_setting('app.actor_scope',true)='TENANT' AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
   AND resource='finance' AND operation='read' AND action IN ('statement_review.update','payout_review.create') THEN RETURN true; END IF;
  IF current_setting('app.actor_scope',true)='TENANT' AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
   AND resource='statement_review' AND operation='read' AND action='payout_review.create' THEN RETURN true; END IF;
  IF current_setting('app.actor_scope',true)='PLATFORM' AND public.orca_has_platform_role(ARRAY['ORCA_ACCOUNTANT'])
   AND action='finance.create' AND resource IN ('statement_review','payout_review')
   AND operation IN ('read','create','update') THEN RETURN true; END IF;
 END IF;
 RETURN public.orca_resource_allowed_before_ss1012(resource,seller,warehouse,operation);
END $$;
DO $$ DECLARE p record; q text; c text; BEGIN
 FOR p IN SELECT t.relname,pol.polname,pg_get_expr(pol.polqual,pol.polrelid) q,pg_get_expr(pol.polwithcheck,pol.polrelid) c
  FROM pg_policy pol JOIN pg_class t ON t.oid=pol.polrelid WHERE t.relnamespace='public'::regnamespace LOOP
  q=replace(p.q,'orca_resource_allowed_before_ss1012(','orca_resource_allowed(');
  c=replace(p.c,'orca_resource_allowed_before_ss1012(','orca_resource_allowed(');
  IF p.q IS DISTINCT FROM q THEN EXECUTE format('ALTER POLICY %I ON %I USING (%s)',p.polname,p.relname,q); END IF;
  IF p.c IS DISTINCT FROM c THEN EXECUTE format('ALTER POLICY %I ON %I WITH CHECK (%s)',p.polname,p.relname,c); END IF;
 END LOOP;
END $$;

CREATE POLICY payout_operation_read ON payout_operations FOR SELECT USING(
 orca_resource_allowed('finance',tenant_id,NULL::uuid,'read') OR orca_resource_allowed('statement_review',tenant_id,NULL::uuid,'read'));
CREATE POLICY payout_operation_create ON payout_operations FOR INSERT WITH CHECK(
 (current_setting('app.actor_scope',true)='PLATFORM' AND orca_has_platform_role(ARRAY['ORCA_ACCOUNTANT']) AND orca_resource_allowed('finance',tenant_id,NULL::uuid,'create')) OR
 (current_setting('app.actor_scope',true)='TENANT' AND tenant_id::text=current_setting('app.current_tenant',true) AND orca_has_seller_role(ARRAY['SELLER_OWNER'])
  AND ((kind='CONFIRM' AND orca_resource_allowed('statement_review',tenant_id,NULL::uuid,'update')) OR (kind='DISPUTE' AND orca_resource_allowed('payout_review',tenant_id,NULL::uuid,'create')))));
REVOKE UPDATE,DELETE ON payout_operations FROM orca_worker_app;
DO $$ DECLARE r text; BEGIN FOREACH r IN ARRAY ARRAY['app_user','orca_app'] LOOP
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('GRANT SELECT,INSERT ON payout_operations TO %I',r); END IF;
END LOOP; END $$;
CREATE TRIGGER payout_operation_immutable BEFORE UPDATE OR DELETE ON payout_operations FOR EACH ROW EXECUTE FUNCTION orca_billing_run_immutable();

-- Scoped workers cannot inherit broad finance access to private receipt data.
DO $$ DECLARE r record; predicate text; BEGIN
 FOR r IN SELECT c.relname FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relrowsecurity LOOP
  predicate:=format('coalesce(current_setting(''app.system_job'',true),'''') NOT IN (''billing_payout'',''billing_payout_review'',''ledger_credit'') OR ((%L IN (''seller_ledger_entries'',''outbox_events'') OR (current_setting(''app.system_job'',true)<>''ledger_credit'' AND %L IN (''payout_statements'',''payout_lines'',''payout_disputes''))) AND public.orca_payout_worker_scope(nullif(current_setting(''app.current_tenant'',true),'''')::uuid))',r.relname,r.relname);
  EXECUTE format('CREATE POLICY ss1012_worker_table_guard ON %I AS RESTRICTIVE FOR ALL USING (%s) WITH CHECK (%s)',r.relname,predicate,predicate);
 END LOOP;
END $$;
GRANT SELECT,INSERT,UPDATE ON payout_statements,payout_lines,payout_disputes TO orca_worker_app;
GRANT SELECT ON payout_transfers,seller_ledger_entries TO orca_worker_app;
CREATE POLICY payout_worker_legacy_guard ON payout_statements AS RESTRICTIVE FOR ALL
 USING(coalesce(current_setting('app.system_job',true),'') NOT IN ('billing_payout','billing_payout_review') OR cutoff_at IS NOT NULL)
 WITH CHECK(coalesce(current_setting('app.system_job',true),'') NOT IN ('billing_payout','billing_payout_review') OR cutoff_at IS NOT NULL);

CREATE FUNCTION orca_payout_pending(seller uuid,cutoff timestamptz) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT public.orca_payout_worker_scope(seller) OR current_setting('app.system_job',true) IS DISTINCT FROM 'billing_payout' THEN
  RAISE EXCEPTION 'Scoped payout generation required' USING ERRCODE='42501'; END IF;
 RETURN EXISTS(SELECT 1 FROM public.outbox_events e WHERE e.tenant_id=seller AND e.created_at<cutoff AND e.status<>'PUBLISHED'
   AND (e.type IN ('billing.service_requested','ledger.credit_requested') OR (e.type='inbound.cartons_confirmed'
    AND EXISTS(SELECT 1 FROM public.receipt_carton_confirmations c WHERE c.source_event_id=e.id AND c.actual_carton_count>0))))
  OR EXISTS(SELECT 1 FROM public.reconciliation_postings p WHERE p.tenant_id=seller AND p.created_at<cutoff AND p.effect_kind='COD_CREDIT' AND p.effect_version=1 AND p.amount_vnd>0
   AND NOT EXISTS(SELECT 1 FROM public.seller_ledger_entries e WHERE e.tenant_id=seller AND e.source_type='RECONCILIATION_POSTING' AND e.source_id=p.id AND e.component_key='COD'))
  OR EXISTS(SELECT 1 FROM public.claims c WHERE c.tenant_id=seller AND c.status='APPROVED' AND c.updated_at<cutoff AND c.approved_amount_vnd>0);
END $$;
REVOKE ALL ON FUNCTION orca_payout_pending(uuid,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_payout_pending(uuid,timestamptz) TO orca_worker_app;

CREATE OR REPLACE FUNCTION orca_owner_statement_review_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF current_setting('app.actor_scope',true)='TENANT' THEN
  IF OLD.status<>'SENT' OR NEW.status<>'CONFIRMED'
   OR NEW.confirmed_by_user_id IS DISTINCT FROM nullif(current_setting('app.seller_user',true),'')::uuid OR NEW.confirmed_at IS NULL
   OR (to_jsonb(NEW)-ARRAY['status','confirmed_by_user_id','confirmed_at','updated_at','version']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','confirmed_by_user_id','confirmed_at','updated_at','version'])
   OR (OLD.cutoff_at IS NOT NULL AND (NEW.version<>OLD.version+1 OR NEW.confirmed_at>=OLD.review_deadline_at)) THEN
   RAISE EXCEPTION 'Seller can only confirm an open sent statement' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION orca_payout_snapshot_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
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
CREATE TRIGGER payout_snapshot_guard BEFORE UPDATE OR DELETE ON payout_statements FOR EACH ROW EXECUTE FUNCTION orca_payout_snapshot_guard();

CREATE UNIQUE INDEX payout_one_open_dispute_per_line ON payout_disputes(payout_line_id) WHERE status='OPEN';
CREATE UNIQUE INDEX payout_one_confirmed_weekly_transfer ON payout_transfers(statement_id) WHERE transfer_kind='WEEKLY' AND status='CONFIRMED';

CREATE FUNCTION orca_payout_line_snapshot_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE parent public.payout_statements;
BEGIN
 SELECT * INTO parent FROM public.payout_statements WHERE id=coalesce(NEW.statement_id,OLD.statement_id);
 IF parent.cutoff_at IS NULL THEN IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END IF;
 IF TG_OP='INSERT' THEN
  IF parent.status<>'DRAFT' OR NEW.line_status<>'ELIGIBLE' THEN RAISE EXCEPTION 'New payout lines require draft snapshot' USING ERRCODE='23514'; END IF;
 ELSIF TG_OP='DELETE' OR parent.status IN ('PAID','CLOSED') OR
  (to_jsonb(NEW)-'line_status') IS DISTINCT FROM (to_jsonb(OLD)-'line_status') OR
  NOT ((OLD.line_status='ELIGIBLE' AND NEW.line_status IN ('CONFIRMED','DISPUTED','DEFERRED')) OR (OLD.line_status='CONFIRMED' AND NEW.line_status IN ('PAID','DEFERRED')) OR (OLD.line_status='DISPUTED' AND NEW.line_status='DEFERRED')) THEN
  RAISE EXCEPTION 'Payout source snapshot cannot be rewritten' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER payout_line_snapshot_guard BEFORE INSERT OR UPDATE OR DELETE ON payout_lines FOR EACH ROW EXECUTE FUNCTION orca_payout_line_snapshot_guard();

CREATE FUNCTION orca_payout_dispute_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE line public.payout_lines; parent public.payout_statements;
BEGIN
 SELECT * INTO line FROM public.payout_lines WHERE id=coalesce(NEW.payout_line_id,OLD.payout_line_id);
 SELECT * INTO parent FROM public.payout_statements WHERE id=line.statement_id;
 IF parent.cutoff_at IS NULL THEN IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END IF;
 IF TG_OP='INSERT' THEN
  IF parent.status<>'SENT' OR NEW.status<>'OPEN' OR NEW.created_at>=parent.review_deadline_at
   OR NEW.disputed_amount_vnd<>abs(line.included_amount_vnd) OR NEW.tenant_id<>line.tenant_id
   OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'TENANT' OR NOT public.orca_has_seller_role(ARRAY['SELLER_OWNER']) THEN
   RAISE EXCEPTION 'Only an open own-seller sent line can be disputed' USING ERRCODE='23514'; END IF;
 ELSIF TG_OP='DELETE' OR OLD.status<>'OPEN' OR NEW.status NOT IN ('RESOLVED','REJECTED')
  OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'PLATFORM' OR NOT public.orca_has_platform_role(ARRAY['ORCA_ACCOUNTANT'])
  OR NEW.resolved_by_platform_user_id::text IS DISTINCT FROM current_setting('app.platform_user',true) OR NEW.resolved_at IS NULL
  OR length(coalesce(NEW.resolution_reason,''))<5
  OR (to_jsonb(NEW)-ARRAY['status','resolved_by_platform_user_id','adjustment_entry_id','resolved_at','resolution_reason','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','resolved_by_platform_user_id','adjustment_entry_id','resolved_at','resolution_reason','updated_at']) THEN
  RAISE EXCEPTION 'Dispute resolution requires immutable Accountant evidence' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER payout_dispute_guard BEFORE INSERT OR UPDATE OR DELETE ON payout_disputes FOR EACH ROW EXECUTE FUNCTION orca_payout_dispute_guard();

CREATE FUNCTION orca_payout_paid_commit_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE parent public.payout_statements; transfer public.payout_transfers;
BEGIN
 IF TG_TABLE_NAME='payout_statements' THEN
  SELECT * INTO parent FROM public.payout_statements WHERE id=NEW.id;
  IF parent.cutoff_at IS NULL OR parent.status<>'PAID' THEN RETURN NULL; END IF;
  SELECT * INTO transfer FROM public.payout_transfers WHERE statement_id=parent.id AND transfer_kind='WEEKLY' AND status='CONFIRMED';
 ELSE
  SELECT * INTO transfer FROM public.payout_transfers WHERE id=NEW.id;
  IF transfer.transfer_kind<>'WEEKLY' OR transfer.status<>'CONFIRMED' THEN RETURN NULL; END IF;
  SELECT * INTO parent FROM public.payout_statements WHERE id=transfer.statement_id;
  IF parent.cutoff_at IS NULL THEN RETURN NULL; END IF;
 END IF;
 IF parent.status<>'PAID' OR transfer.id IS NULL OR transfer.tenant_id<>parent.tenant_id OR transfer.amount_vnd IS DISTINCT FROM parent.approved_amount_vnd
  OR NOT EXISTS(SELECT 1 FROM public.seller_ledger_entries e WHERE e.tenant_id=parent.tenant_id AND e.account_kind='OPERATING' AND e.entry_type='PAYOUT'
    AND e.source_type='PAYOUT_TRANSFER' AND e.source_id=transfer.id AND e.component_key='WEEKLY' AND e.signed_amount_vnd=-transfer.amount_vnd)
  OR EXISTS(SELECT 1 FROM public.payout_lines l WHERE l.statement_id=parent.id AND l.line_status NOT IN ('PAID','DEFERRED')) THEN
  RAISE EXCEPTION 'Transfer, payout debit and paid reviewed lines must commit together' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION orca_payout_paid_commit_guard() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER payout_paid_commit_guard AFTER UPDATE ON payout_statements DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION orca_payout_paid_commit_guard();
CREATE CONSTRAINT TRIGGER payout_transfer_commit_guard AFTER INSERT OR UPDATE ON payout_transfers DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION orca_payout_paid_commit_guard();
COMMIT;

-- SS-1012: allocating a read-only ledger source must not require UPDATE grants.
-- Every allocation writer takes the same seller-finance advisory lock. Keep the
-- source read and allocation sum under the caller's seller RLS scope.
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE OR REPLACE FUNCTION orca_payout_allocation_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE source public.seller_ledger_entries; allocated numeric;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('seller-finance:'||NEW.tenant_id::text,0));
  SELECT * INTO source FROM public.seller_ledger_entries WHERE id=NEW.ledger_entry_id AND tenant_id=NEW.tenant_id;
  IF source.id IS NULL OR source.account_kind<>'OPERATING' OR source.entry_type IN ('PAYOUT','DEPOSIT_REFUND','DEPOSIT_OFFSET')
    OR sign(NEW.included_amount_vnd)<>sign(source.signed_amount_vnd) THEN
    RAISE EXCEPTION 'Invalid payout source or financial sign' USING ERRCODE='23514';
  END IF;
  SELECT coalesce(sum(abs(included_amount_vnd)),0) INTO allocated FROM public.payout_lines
    WHERE tenant_id=NEW.tenant_id AND ledger_entry_id=source.id AND id<>NEW.id AND line_status<>'DEFERRED';
  IF NEW.line_status<>'DEFERRED' AND allocated+abs(NEW.included_amount_vnd)>abs(source.signed_amount_vnd) THEN
    RAISE EXCEPTION 'Payout source already allocated' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
-- Prisma advances updated_at during a legal status change. Source, amount,
-- allocation and carry-forward fields remain immutable.
CREATE OR REPLACE FUNCTION orca_payout_line_snapshot_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE parent public.payout_statements;
BEGIN
 SELECT * INTO parent FROM public.payout_statements WHERE id=coalesce(NEW.statement_id,OLD.statement_id);
 IF parent.cutoff_at IS NULL THEN
  IF current_setting('app.system_job',true) IN ('billing_payout','billing_payout_review') THEN
   RAISE EXCEPTION 'Legacy payout requires explicit reconciliation' USING ERRCODE='42501'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
 END IF;
 IF TG_OP='INSERT' THEN
  IF parent.status<>'DRAFT' OR NEW.line_status<>'ELIGIBLE' THEN RAISE EXCEPTION 'New payout lines require draft snapshot' USING ERRCODE='23514'; END IF;
 ELSIF TG_OP='DELETE' OR parent.status IN ('PAID','CLOSED') OR
  (to_jsonb(NEW)-ARRAY['line_status','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['line_status','updated_at']) OR
  NOT ((OLD.line_status='ELIGIBLE' AND NEW.line_status IN ('CONFIRMED','DISPUTED','DEFERRED')) OR (OLD.line_status='CONFIRMED' AND NEW.line_status IN ('PAID','DEFERRED')) OR (OLD.line_status='DISPUTED' AND NEW.line_status='DEFERRED')) THEN
  RAISE EXCEPTION 'Payout source snapshot cannot be rewritten' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
COMMIT;

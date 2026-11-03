ALTER TYPE "PayoutTransferKind" ADD VALUE IF NOT EXISTS 'CLOSEOUT';
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE ledger_obligation_offsets (
 id uuid PRIMARY KEY,tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 payment_obligation_id uuid NOT NULL,ledger_entry_id uuid NOT NULL,amount_vnd numeric(20,0) NOT NULL CHECK(amount_vnd>0),
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,payment_obligation_id) REFERENCES payment_obligations(tenant_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,ledger_entry_id) REFERENCES seller_ledger_entries(tenant_id,id) ON DELETE RESTRICT,
 UNIQUE(tenant_id,payment_obligation_id,ledger_entry_id));
CREATE INDEX ledger_offset_source_idx ON ledger_obligation_offsets(tenant_id,ledger_entry_id);
ALTER TABLE ledger_obligation_offsets ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger_obligation_offsets FORCE ROW LEVEL SECURITY;
CREATE POLICY ledger_offset_read ON ledger_obligation_offsets FOR SELECT USING(orca_resource_allowed('finance',tenant_id,NULL::uuid,'read'));
CREATE POLICY ledger_offset_create ON ledger_obligation_offsets FOR INSERT WITH CHECK(
 current_setting('app.actor_scope',true)='PLATFORM' AND orca_has_platform_role(ARRAY['ORCA_ACCOUNTANT']) AND orca_resource_allowed('finance',tenant_id,NULL::uuid,'create'));
DO $$ DECLARE r text; BEGIN FOREACH r IN ARRAY ARRAY['app_user','orca_app'] LOOP
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('GRANT SELECT,INSERT ON ledger_obligation_offsets TO %I',r); END IF;
END LOOP; END $$;
GRANT SELECT ON ledger_obligation_offsets TO orca_worker_app;
CREATE TRIGGER ledger_offset_immutable BEFORE UPDATE OR DELETE ON ledger_obligation_offsets FOR EACH ROW EXECUTE FUNCTION orca_billing_run_immutable();

-- Narrow cross-module closeout read model: only balances and blocking facts.
-- Restricted financial users do not get raw stock, claims or recipient rows.
CREATE FUNCTION orca_closeout_snapshot(seller uuid)
RETURNS TABLE(has_stock boolean,has_work boolean,has_disputes boolean,has_pending_finance boolean,has_unpaid_obligations boolean,has_open_statements boolean,operating_vnd numeric,deposit_vnd numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF session_user NOT IN ('app_user','orca_app') OR seller::text IS DISTINCT FROM current_setting('app.current_tenant',true) OR NOT (
  (current_setting('app.orca_action',true) IN ('finance.read','finance.create') AND public.orca_resource_allowed('finance',seller,NULL::uuid,'read')) OR
  (current_setting('app.orca_action',true)='contract.update' AND current_setting('app.actor_scope',true)='PLATFORM' AND public.orca_has_platform_role(ARRAY['ORCA_ADMIN']))) THEN
  RAISE EXCEPTION 'Authorized closeout resource required' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT
  EXISTS(SELECT 1 FROM public.inventory_stocks s WHERE s.tenant_id=seller AND (s.on_hand_qty>0 OR s.reserved_qty>0))
   OR EXISTS(SELECT 1 FROM public.inventory_reservations r WHERE r.tenant_id=seller AND r.status IN ('ACTIVE','PICK_ASSIGNED')),
  EXISTS(SELECT 1 FROM public.orders o WHERE o.tenant_id=seller AND o.status NOT IN ('DELIVERED','RETURNED','CANCELLED','FAILED'))
   OR EXISTS(SELECT 1 FROM public.inbound_shipments i WHERE i.tenant_id=seller AND i.status NOT IN ('COMPLETED','CANCELLED'))
   OR EXISTS(SELECT 1 FROM public.return_orders r WHERE r.tenant_id=seller AND r.status<>'COMPLETED'),
  EXISTS(SELECT 1 FROM public.claims c WHERE c.tenant_id=seller AND c.status IN ('OPEN','INVESTIGATING','APPROVED'))
   OR EXISTS(SELECT 1 FROM public.payout_disputes d WHERE d.tenant_id=seller AND d.status='OPEN')
   OR EXISTS(SELECT 1 FROM public.dispute_tickets d WHERE d.tenant_id=seller AND d.status IN ('OPEN','IN_PROGRESS')),
  EXISTS(SELECT 1 FROM public.invoices i WHERE i.tenant_id=seller AND i.status='DRAFT')
   OR EXISTS(SELECT 1 FROM public.billable_events b WHERE b.tenant_id=seller AND NOT EXISTS(SELECT 1 FROM public.invoice_lines l WHERE l.tenant_id=seller AND l.billable_event_id=b.id))
   OR EXISTS(SELECT 1 FROM public.seller_ledger_entries e WHERE e.tenant_id=seller AND e.entry_type='ADJUST' AND NOT EXISTS(SELECT 1 FROM public.invoice_lines l WHERE l.tenant_id=seller AND l.ledger_entry_id=e.id))
   OR EXISTS(SELECT 1 FROM public.payment_transactions p WHERE p.tenant_id=seller AND p.status IN ('PENDING','VERIFYING'))
   OR EXISTS(SELECT 1 FROM public.payout_transfers p WHERE p.tenant_id=seller AND p.status='PREPARED')
   OR EXISTS(SELECT 1 FROM public.outbox_events e WHERE e.tenant_id=seller AND e.type IN ('billing.service_requested','ledger.credit_requested') AND e.status<>'PUBLISHED')
   OR EXISTS(SELECT 1 FROM public.outbox_events e WHERE e.tenant_id=seller AND e.type='inbound.cartons_confirmed' AND e.status<>'PUBLISHED' AND EXISTS(SELECT 1 FROM public.receipt_carton_confirmations c WHERE c.source_event_id=e.id AND c.actual_carton_count>0))
   OR EXISTS(SELECT 1 FROM public.reconciliation_postings p WHERE p.tenant_id=seller AND p.effect_kind='COD_CREDIT' AND p.effect_version=1 AND p.amount_vnd>0 AND NOT EXISTS(SELECT 1 FROM public.seller_ledger_entries e WHERE e.tenant_id=seller AND e.source_type='RECONCILIATION_POSTING' AND e.source_id=p.id AND e.component_key='COD')),
  EXISTS(SELECT 1 FROM public.payment_obligations o WHERE o.tenant_id=seller AND o.status<>'CANCELLED' AND o.amount_due_vnd>
   coalesce((SELECT sum(a.amount_vnd) FROM public.payment_allocations a JOIN public.payment_transactions p ON p.id=a.payment_transaction_id AND p.tenant_id=a.tenant_id WHERE a.tenant_id=seller AND a.payment_obligation_id=o.id AND p.status='VERIFIED'),0)
   +coalesce((SELECT sum(a.amount_vnd) FROM public.ledger_obligation_offsets a WHERE a.tenant_id=seller AND a.payment_obligation_id=o.id),0)),
  EXISTS(SELECT 1 FROM public.payout_statements s WHERE s.tenant_id=seller AND s.status NOT IN ('PAID','CLOSED')),
  coalesce((SELECT sum(e.signed_amount_vnd) FROM public.seller_ledger_entries e WHERE e.tenant_id=seller AND e.account_kind='OPERATING'),0),
  coalesce((SELECT sum(e.signed_amount_vnd) FROM public.seller_ledger_entries e WHERE e.tenant_id=seller AND e.account_kind='DEPOSIT'),0);
END $$;
REVOKE ALL ON FUNCTION orca_closeout_snapshot(uuid) FROM PUBLIC;
DO $$ DECLARE r text; BEGIN FOREACH r IN ARRAY ARRAY['app_user','orca_app'] LOOP
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('GRANT EXECUTE ON FUNCTION orca_closeout_snapshot(uuid) TO %I',r); END IF;
END LOOP; END $$;

CREATE FUNCTION orca_ledger_offset_allocation_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE source public.seller_ledger_entries; obligation public.payment_obligations; used numeric;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('seller-finance:'||NEW.tenant_id::text,0));
 SELECT * INTO source FROM public.seller_ledger_entries WHERE id=NEW.ledger_entry_id AND tenant_id=NEW.tenant_id;
 SELECT * INTO obligation FROM public.payment_obligations WHERE id=NEW.payment_obligation_id AND tenant_id=NEW.tenant_id FOR UPDATE;
 IF source.id IS NULL OR source.source_type<>'CLOSEOUT_OFFSET' OR source.entry_type<>'DEPOSIT_OFFSET' OR source.account_kind<>'OPERATING' OR source.signed_amount_vnd<=0 OR obligation.id IS NULL OR obligation.purpose='DEPOSIT' OR obligation.status='CANCELLED' THEN
  RAISE EXCEPTION 'Invalid evidenced closeout offset allocation' USING ERRCODE='23514'; END IF;
 SELECT coalesce(sum(amount_vnd),0) INTO used FROM public.ledger_obligation_offsets WHERE tenant_id=NEW.tenant_id AND ledger_entry_id=source.id;
 IF used+NEW.amount_vnd>source.signed_amount_vnd THEN RAISE EXCEPTION 'Offset exceeds approved source amount' USING ERRCODE='23514'; END IF;
 SELECT coalesce(sum(amount_vnd),0) INTO used FROM public.ledger_obligation_offsets WHERE tenant_id=NEW.tenant_id AND payment_obligation_id=obligation.id;
 used:=used+coalesce((SELECT sum(a.amount_vnd) FROM public.payment_allocations a JOIN public.payment_transactions p ON p.id=a.payment_transaction_id AND p.tenant_id=a.tenant_id WHERE a.tenant_id=NEW.tenant_id AND a.payment_obligation_id=obligation.id AND p.status='VERIFIED'),0);
 IF used+NEW.amount_vnd>obligation.amount_due_vnd THEN RAISE EXCEPTION 'Offset exceeds unpaid obligation' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER ledger_offset_allocation_guard BEFORE INSERT ON ledger_obligation_offsets FOR EACH ROW EXECUTE FUNCTION orca_ledger_offset_allocation_guard();

-- Preserve receipt validation and both caps; offsets also settle an obligation.
CREATE OR REPLACE FUNCTION orca_payment_allocation_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE receipt public.payment_transactions; obligation public.payment_obligations; allocated numeric;
BEGIN
 SELECT * INTO receipt FROM public.payment_transactions WHERE id=NEW.payment_transaction_id FOR UPDATE;
 SELECT * INTO obligation FROM public.payment_obligations WHERE id=NEW.payment_obligation_id FOR UPDATE;
 IF receipt.id IS NULL OR obligation.id IS NULL OR receipt.status<>'VERIFIED' OR receipt.tenant_id<>NEW.tenant_id OR obligation.tenant_id<>NEW.tenant_id THEN RAISE EXCEPTION 'Only own verified receipts can be allocated' USING ERRCODE='23514'; END IF;
 SELECT coalesce(sum(amount_vnd),0) INTO allocated FROM public.payment_allocations WHERE payment_transaction_id=receipt.id;
 IF allocated+NEW.amount_vnd>receipt.amount_vnd THEN RAISE EXCEPTION 'Receipt allocation exceeds verified amount' USING ERRCODE='23514'; END IF;
 SELECT coalesce(sum(amount_vnd),0) INTO allocated FROM public.payment_allocations WHERE payment_obligation_id=obligation.id;
 allocated:=allocated+coalesce((SELECT sum(amount_vnd) FROM public.ledger_obligation_offsets WHERE tenant_id=NEW.tenant_id AND payment_obligation_id=obligation.id),0);
 IF allocated+NEW.amount_vnd>obligation.amount_due_vnd THEN RAISE EXCEPTION 'Obligation allocation exceeds amount due' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

ALTER TABLE seller_ledger_entries ADD CONSTRAINT closeout_ledger_shape CHECK(
 (source_type<>'CLOSEOUT_OFFSET' OR (entry_type='DEPOSIT_OFFSET' AND ((account_kind='OPERATING' AND component_key='OPERATING' AND signed_amount_vnd>0) OR (account_kind='DEPOSIT' AND component_key='DEPOSIT' AND signed_amount_vnd<0)))) AND
 (source_type<>'CLOSEOUT_TRANSFER' OR (signed_amount_vnd<0 AND ((account_kind='OPERATING' AND entry_type='PAYOUT' AND component_key='OPERATING') OR (account_kind='DEPOSIT' AND entry_type='DEPOSIT_REFUND' AND component_key='DEPOSIT')))));
CREATE FUNCTION orca_closeout_commit_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE seller uuid; effect_ref uuid; receipt public.payout_operations; transfer public.payout_transfers; op numeric; dep numeric; readiness record; is_offset boolean:=false;
BEGIN
 IF TG_TABLE_NAME='payout_transfers' THEN
  IF NEW.transfer_kind<>'CLOSEOUT' OR NEW.status<>'CONFIRMED' THEN RETURN NULL; END IF;
  seller:=NEW.tenant_id;effect_ref:=NEW.id;
 ELSE
  IF NEW.source_type NOT IN ('CLOSEOUT_OFFSET','CLOSEOUT_TRANSFER') THEN RETURN NULL; END IF;
  seller:=NEW.tenant_id;effect_ref:=NEW.source_id;is_offset:=NEW.source_type='CLOSEOUT_OFFSET';
 END IF;
 IF is_offset THEN
  SELECT * INTO receipt FROM public.payout_operations o WHERE o.tenant_id=seller AND o.reference=effect_ref AND o.kind='OFFSET';
  SELECT coalesce(sum(signed_amount_vnd) FILTER(WHERE account_kind='OPERATING'),0),coalesce(sum(signed_amount_vnd) FILTER(WHERE account_kind='DEPOSIT'),0) INTO op,dep FROM public.seller_ledger_entries WHERE tenant_id=seller AND source_type='CLOSEOUT_OFFSET' AND source_id=effect_ref;
  IF receipt.id IS NULL OR op<=0 OR dep<>-op OR NOT EXISTS(SELECT 1 FROM public.seller_contracts c JOIN public.tenants t ON t.current_contract_id=c.id AND t.id=c.tenant_id WHERE c.tenant_id=seller AND c.status='TERMINATING' AND c.closure_requested_at IS NOT NULL AND t.service_status='SUSPENDED') THEN RAISE EXCEPTION 'Deposit offset requires paired approved closeout evidence' USING ERRCODE='23514'; END IF;
  SELECT * INTO readiness FROM public.orca_closeout_snapshot(seller);
  IF readiness.operating_vnd>0 OR readiness.deposit_vnd<0 THEN RAISE EXCEPTION 'Offset exceeds blocking debt or deposit' USING ERRCODE='23514'; END IF;
 ELSE
  SELECT * INTO transfer FROM public.payout_transfers WHERE id=effect_ref AND tenant_id=seller;
  SELECT * INTO receipt FROM public.payout_operations o WHERE o.tenant_id=seller AND o.kind='REFUND' AND o.result->>'transferId'=effect_ref::text;
  SELECT coalesce(sum(signed_amount_vnd),0) INTO op FROM public.seller_ledger_entries WHERE tenant_id=seller AND source_type='CLOSEOUT_TRANSFER' AND source_id=effect_ref;
  SELECT * INTO readiness FROM public.orca_closeout_snapshot(seller);
  IF transfer.id IS NULL OR transfer.transfer_kind<>'CLOSEOUT' OR transfer.status<>'CONFIRMED' OR transfer.confirmed_by_platform_user_id IS NULL OR transfer.confirmed_at IS NULL OR length(coalesce(transfer.evidence_key,''))=0 OR receipt.id IS NULL OR op<>-transfer.amount_vnd OR readiness.operating_vnd<>0 OR readiness.deposit_vnd<>0 OR readiness.has_stock OR readiness.has_work OR readiness.has_disputes OR readiness.has_pending_finance OR readiness.has_unpaid_obligations OR readiness.has_open_statements THEN
   RAISE EXCEPTION 'Final refund requires actual transfer, zero balances and completed obligations' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION orca_closeout_commit_guard() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER closeout_ledger_commit AFTER INSERT ON seller_ledger_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION orca_closeout_commit_guard();
CREATE CONSTRAINT TRIGGER closeout_transfer_commit AFTER INSERT OR UPDATE ON payout_transfers DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION orca_closeout_commit_guard();
COMMIT;

-- ORCA invariants not expressible in Prisma. No application workflow is executed here.
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE warehouses ADD CONSTRAINT warehouses_ownership_check CHECK (
  (ownership_scope = 'PLATFORM' AND tenant_id IS NULL)
  OR (ownership_scope = 'LEGACY_TENANT' AND tenant_id IS NOT NULL));
CREATE UNIQUE INDEX warehouses_platform_code_key ON warehouses(code)
  WHERE ownership_scope = 'PLATFORM' AND deleted_at IS NULL;
ALTER TABLE warehouses ADD CONSTRAINT warehouses_cutoff_check CHECK (cutoff_minute BETWEEN 0 AND 1439);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['warehouse_blackouts','routing_rules','routing_rule_versions',
    'rule_simulation_logs','fallback_chains','reconciliation_batches'] LOOP
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((ownership_scope = ''PLATFORM'' AND tenant_id IS NULL) OR (ownership_scope = ''LEGACY_TENANT'' AND tenant_id IS NOT NULL))', t, t || '_ownership_check');
  END LOOP;
END $$;
ALTER TABLE warehouse_blackouts ADD CONSTRAINT warehouse_blackouts_interval_check CHECK (end_at > start_at);
ALTER TABLE routing_rule_versions ADD CONSTRAINT rule_version_actor_check CHECK (
  (ownership_scope = 'PLATFORM' AND created_by IS NULL AND created_by_platform_user_id IS NOT NULL)
  OR (ownership_scope = 'LEGACY_TENANT' AND created_by IS NOT NULL AND created_by_platform_user_id IS NULL));
ALTER TABLE rule_simulation_logs ADD CONSTRAINT rule_simulation_actor_check CHECK (
  (ownership_scope = 'PLATFORM' AND created_by IS NULL AND created_by_platform_user_id IS NOT NULL)
  OR (ownership_scope = 'LEGACY_TENANT' AND created_by IS NOT NULL AND created_by_platform_user_id IS NULL));
ALTER TABLE reconciliation_batches ADD CONSTRAINT reconciliation_batch_actor_check CHECK (
  (ownership_scope = 'PLATFORM' AND uploaded_by IS NULL AND uploaded_by_platform_user_id IS NOT NULL)
  OR (ownership_scope = 'LEGACY_TENANT' AND uploaded_by IS NOT NULL AND uploaded_by_platform_user_id IS NULL));

ALTER TABLE products ADD CONSTRAINT products_shelf_life_check CHECK (
  min_inbound_shelf_life_pct BETWEEN 0 AND 100 AND min_outbound_days >= 0
  AND (shelf_life_days IS NULL OR shelf_life_days > 0)
  AND (declared_cost_vnd IS NULL OR declared_cost_vnd >= 0));
ALTER TABLE inventory_stocks ADD CONSTRAINT inventory_stock_position_check CHECK (
  (position_kind = 'LOT_BIN' AND lot_id IS NOT NULL AND bin_id IS NOT NULL AND unit_weight_g > 0 AND unit_volume_m3 > 0 AND unit_weight_g IS NOT NULL AND unit_volume_m3 IS NOT NULL)
  OR (position_kind = 'LEGACY_UNMAPPED' AND lot_id IS NULL AND bin_id IS NULL AND stock_state = 'RECEIVING'));
ALTER TABLE inventory_stocks ADD CONSTRAINT inventory_stock_nonnegative_check CHECK (
  on_hand_qty >= 0 AND reserved_qty >= 0 AND reserved_qty <= on_hand_qty);
CREATE UNIQUE INDEX inventory_stocks_legacy_position_key ON inventory_stocks(tenant_id,warehouse_id,product_id)
  WHERE position_kind = 'LEGACY_UNMAPPED';
ALTER TABLE inventory_reservations ADD CONSTRAINT reservation_quantity_check CHECK (qty > 0 AND consumed_qty BETWEEN 0 AND qty);
ALTER TABLE inventory_reservations ADD CONSTRAINT reservation_assignment_check CHECK (
  (status = 'PICK_ASSIGNED' AND assigned_at IS NOT NULL)
  OR (status <> 'PICK_ASSIGNED' AND (status <> 'ACTIVE' OR expires_at IS NOT NULL)));
ALTER TABLE inventory_reservations ADD CONSTRAINT reservation_provenance_pair_check CHECK (
  (stock_id IS NULL) = (fulfillment_item_lot_id IS NULL));
CREATE UNIQUE INDEX inventory_reservations_operation_key ON inventory_reservations(tenant_id,operation_key) WHERE operation_key IS NOT NULL;
CREATE INDEX reservation_expiry_candidates ON inventory_reservations(expires_at) WHERE status = 'ACTIVE' AND assigned_at IS NULL;
CREATE UNIQUE INDEX inventory_transactions_operation_key ON inventory_transactions(tenant_id,operation_key) WHERE operation_key IS NOT NULL;
ALTER TABLE inventory_transactions ADD CONSTRAINT inventory_transaction_actor_check CHECK (coalesce(
  (actor_scope IS NULL AND actor_user_id IS NULL AND actor_platform_user_id IS NULL AND system_reference IS NULL)
  OR (actor_scope = 'TENANT' AND actor_user_id IS NOT NULL AND actor_platform_user_id IS NULL AND system_reference IS NULL)
  OR (actor_scope = 'PLATFORM' AND actor_platform_user_id IS NOT NULL AND actor_user_id IS NULL AND system_reference IS NULL)
  OR (actor_scope = 'SYSTEM' AND system_reference IS NOT NULL AND actor_user_id IS NULL AND actor_platform_user_id IS NULL),false));
ALTER TABLE outbox_events ADD CONSTRAINT outbox_owner_check CHECK (
  (owner_scope = 'TENANT' AND tenant_id IS NOT NULL) OR (owner_scope IN ('PLATFORM','SYSTEM') AND tenant_id IS NULL));
ALTER TABLE orders ADD CONSTRAINT withdrawal_cod_check CHECK (kind <> 'WITHDRAWAL' OR (cod_amount = 0 AND requested_warehouse_id IS NOT NULL));
ALTER TABLE idempotency_keys ADD CONSTRAINT idempotency_completion_check CHECK (
  processing_state <> 'COMPLETED' OR (response_status IS NOT NULL AND response_body IS NOT NULL));

CREATE UNIQUE INDEX shipment_active_outbound_key ON shipments(fulfillment_order_id)
  WHERE direction = 'OUTBOUND' AND active;
CREATE UNIQUE INDEX shipment_active_return_key ON shipments(return_order_id)
  WHERE direction = 'RETURN' AND active;
CREATE UNIQUE INDEX shipment_booking_reference_key ON shipments(carrier_id,booking_ref) WHERE booking_ref IS NOT NULL;
ALTER TABLE shipments ADD CONSTRAINT shipment_direction_check CHECK (
  (direction = 'OUTBOUND' AND return_order_id IS NULL) OR (direction = 'RETURN' AND return_order_id IS NOT NULL));
ALTER TABLE shipments ADD CONSTRAINT shipment_credential_check CHECK (
  (credential_id IS NOT NULL AND carrier_account_id IS NULL)
  OR (credential_id IS NULL AND carrier_account_id IS NOT NULL));
ALTER TABLE shipments ADD CONSTRAINT shipment_uncertain_active_check CHECK (
  booking_state NOT IN ('INTENT','REQUESTED','UNKNOWN','CANCEL_REQUESTED','CANCEL_UNKNOWN') OR active);
CREATE UNIQUE INDEX carrier_account_active_key ON carrier_accounts(warehouse_id,carrier_id,environment)
  WHERE status <> 'REVOKED';

ALTER TABLE service_plan_versions ADD CONSTRAINT service_plan_amount_check CHECK (
  monthly_fee_vnd >= 0 AND sales_order_allowance >= 0 AND storage_allowance_m3 >= 0 AND warehouse_allowance > 0
  AND (effective_to IS NULL OR effective_to > effective_from));
ALTER TABLE seller_contracts ADD CONSTRAINT seller_contract_amount_check CHECK (
  deposit_required_vnd >= 0 AND credit_limit_vnd >= 0 AND claim_cap_vnd >= 0 AND (effective_to IS NULL OR effective_to > effective_from));
ALTER TABLE seller_contracts ADD CONSTRAINT seller_contract_acceptance_check CHECK (
  status = 'DRAFT' OR (contract_kind = 'STANDARD' AND accepted_by_user_id IS NOT NULL AND accepted_at IS NOT NULL)
  OR (contract_kind = 'CUSTOM' AND confirmed_by_platform_user_id IS NOT NULL AND confirmed_at IS NOT NULL AND signed_evidence_key IS NOT NULL));
ALTER TABLE service_tariff_versions ADD CONSTRAINT service_tariff_interval_check CHECK (effective_to IS NULL OR effective_to > effective_from);
ALTER TABLE seller_freight_tariff_versions ADD CONSTRAINT freight_tariff_interval_check CHECK (effective_to IS NULL OR effective_to > effective_from);
ALTER TABLE service_tariff_lines ADD CONSTRAINT service_tariff_tier_check CHECK (lower_bound >= 0 AND (upper_bound IS NULL OR upper_bound > lower_bound) AND unit_price_vnd >= 0);
ALTER TABLE seller_freight_tariff_lines ADD CONSTRAINT freight_tariff_band_check CHECK (
  min_weight_g >= 0 AND (max_weight_g IS NULL OR max_weight_g > min_weight_g) AND step_weight_g > 0 AND base_price_vnd >= 0 AND step_price_vnd >= 0);
ALTER TABLE bin_locations ADD CONSTRAINT bin_capacity_check CHECK (max_volume_m3 > 0 AND max_weight_g > 0);
ALTER TABLE product_lots ADD CONSTRAINT lot_dates_check CHECK (manufactured_on IS NULL OR expires_on IS NULL OR expires_on > manufactured_on);
CREATE INDEX product_lots_fefo_lookup ON product_lots(tenant_id,product_id,status,expires_on,first_received_at);
ALTER TABLE inbound_lines ADD CONSTRAINT inbound_line_qty_check CHECK (declared_qty > 0 AND line_no > 0);
ALTER TABLE receiving_records ADD CONSTRAINT receiving_classification_check CHECK (
  received_qty >= 0 AND accepted_qty >= 0 AND quarantined_qty >= 0 AND rejected_qty >= 0
  AND accepted_qty + quarantined_qty + rejected_qty <= received_qty
  AND (qc_state <> 'APPROVED' OR accepted_qty + quarantined_qty + rejected_qty = received_qty));
ALTER TABLE qc_results ADD CONSTRAINT qc_qty_check CHECK (qty > 0 AND inspection_version > 0);
ALTER TABLE putaway_tasks ADD CONSTRAINT putaway_qty_check CHECK (qty > 0 AND confirmed_qty BETWEEN 0 AND qty);
ALTER TABLE putaway_tasks ADD CONSTRAINT putaway_source_check CHECK (
  (task_kind = 'INBOUND' AND receiving_record_id IS NOT NULL AND pick_confirmation_id IS NULL AND return_line_id IS NULL AND source_stock_id IS NULL)
  OR (task_kind = 'PUTBACK' AND pick_confirmation_id IS NOT NULL AND receiving_record_id IS NULL AND return_line_id IS NULL AND source_stock_id IS NULL)
  OR (task_kind = 'RETURN' AND return_line_id IS NOT NULL AND receiving_record_id IS NULL AND pick_confirmation_id IS NULL AND source_stock_id IS NULL)
  OR (task_kind = 'RELOCATION' AND source_stock_id IS NOT NULL AND receiving_record_id IS NULL AND pick_confirmation_id IS NULL AND return_line_id IS NULL));
ALTER TABLE fulfillment_item_lots ADD CONSTRAINT fulfillment_lot_quantity_check CHECK (
  allocated_qty > 0 AND picked_qty BETWEEN 0 AND allocated_qty AND returned_qty BETWEEN 0 AND picked_qty);
CREATE INDEX fulfillment_item_lot_trace ON fulfillment_item_lots(tenant_id,lot_id,fulfillment_item_id);
ALTER TABLE pick_confirmations ADD CONSTRAINT pick_confirmation_qty_check CHECK (qty > 0);
ALTER TABLE packing_records ADD CONSTRAINT packing_measurement_check CHECK (
  actual_weight_g > 0 AND actual_length_cm > 0 AND actual_width_cm > 0 AND actual_height_cm > 0
  AND (packed_at IS NULL OR content_verified_at IS NOT NULL));
ALTER TABLE packing_material_usages ADD CONSTRAINT packing_material_qty_check CHECK (qty > 0);
ALTER TABLE manifests ADD CONSTRAINT manifest_signed_evidence_check CHECK (
  parcel_count >= 0 AND (status <> 'SIGNED' OR (signed_at IS NOT NULL AND signed_by_platform_user_id IS NOT NULL AND evidence_key IS NOT NULL)));
ALTER TABLE return_orders ADD CONSTRAINT return_qc_deadline_check CHECK (
  (arrived_at IS NULL AND inspection_due_at IS NULL) OR (arrived_at IS NOT NULL AND inspection_due_at IS NOT NULL AND inspection_due_at > arrived_at));
ALTER TABLE return_lines ADD CONSTRAINT return_qty_check CHECK (
  requested_qty > 0 AND received_qty >= 0 AND restocked_qty >= 0 AND quarantined_qty >= 0 AND disposed_qty >= 0
  AND restocked_qty + quarantined_qty + disposed_qty <= received_qty
  AND (restocked_qty = 0 OR (reviewed_by_platform_user_id IS NOT NULL AND reviewed_at IS NOT NULL)));
ALTER TABLE stock_disposition_requests ADD CONSTRAINT disposition_authority_check CHECK (coalesce(
  requested_qty > 0 AND executed_qty BETWEEN 0 AND requested_qty
  AND (executed_qty = 0 OR action <> 'DESTROY' OR (approved_by_platform_user_id IS NOT NULL AND evidence_key IS NOT NULL
    AND ((consented_by_user_id IS NOT NULL AND consented_at IS NOT NULL) OR policy_exception_code IN ('EXPIRED','RECALLED')))),false));
ALTER TABLE cycle_count_lines ADD CONSTRAINT count_qty_check CHECK (expected_qty >= 0 AND (observed_qty IS NULL OR observed_qty >= 0));
ALTER TABLE claims ADD CONSTRAINT claim_amount_check CHECK (
  affected_qty > 0 AND declared_cost_snapshot_vnd >= 0 AND contract_cap_snapshot_vnd >= 0
  AND (approved_amount_vnd IS NULL OR (approved_amount_vnd >= 0 AND approved_amount_vnd <= least(affected_qty * declared_cost_snapshot_vnd,contract_cap_snapshot_vnd)))
  AND (responsibility <> 'SELLER' OR coalesce(approved_amount_vnd,0) = 0));
ALTER TABLE billable_events ADD CONSTRAINT billable_tariff_check CHECK (
  (service_tariff_version_id IS NOT NULL AND freight_tariff_version_id IS NULL AND tariff_version_ref = service_tariff_version_id)
  OR (service_tariff_version_id IS NULL AND freight_tariff_version_id IS NOT NULL AND tariff_version_ref = freight_tariff_version_id));
ALTER TABLE billable_events ADD CONSTRAINT billable_amount_check CHECK (quantity >= 0 AND unit_price_vnd >= 0 AND amount_vnd >= 0);
ALTER TABLE payment_obligations ADD CONSTRAINT payment_obligation_amount_check CHECK (amount_due_vnd > 0 AND (contract_id IS NOT NULL OR invoice_id IS NOT NULL));
ALTER TABLE payment_transactions ADD CONSTRAINT payment_currency_check CHECK (amount_vnd > 0 AND currency = 'VND');
ALTER TABLE payment_transactions ADD CONSTRAINT payment_verification_evidence_check CHECK (
  status <> 'VERIFIED' OR (verified_at IS NOT NULL AND evidence_key IS NOT NULL AND (provider_transaction_id IS NOT NULL OR bank_reference IS NOT NULL)));
ALTER TABLE payment_allocations ADD CONSTRAINT payment_allocation_amount_check CHECK (amount_vnd > 0);
ALTER TABLE payout_lines ADD CONSTRAINT payout_line_amount_check CHECK (included_amount_vnd <> 0);
ALTER TABLE payout_disputes ADD CONSTRAINT payout_dispute_amount_check CHECK (disputed_amount_vnd > 0);
ALTER TABLE payout_transfers ADD CONSTRAINT payout_transfer_evidence_check CHECK (
  amount_vnd > 0 AND (transfer_kind <> 'WEEKLY' OR statement_id IS NOT NULL)
  AND (status <> 'CONFIRMED' OR (confirmed_by_platform_user_id IS NOT NULL AND confirmed_at IS NOT NULL AND evidence_key IS NOT NULL)));
ALTER TABLE inventory_daily_snapshots ADD CONSTRAINT inventory_snapshot_check CHECK (accountable_qty >= 0 AND sku_volume_m3 >= 0 AND accountable_volume_m3 >= 0);
ALTER TABLE reconciliation_postings ADD CONSTRAINT reconciliation_effect_check CHECK (
  effect_kind IN ('COD_CREDIT','PURCHASE_FEE','ADJUSTMENT') AND effect_version > 0 AND withheld_freight_vnd >= 0
  AND ((effect_version = 1 AND reverses_posting_id IS NULL) OR (effect_version > 1 AND reverses_posting_id IS NOT NULL)));

-- Lock the parent bin even when its occupancy row has not been created yet.
CREATE FUNCTION orca_stock_bin_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner uuid; w_scope "OwnershipScope"; zone_kind "WarehouseZoneType"; lot_status "LotStatus";
  bin_limit bin_locations; used_weight numeric; used_volume numeric;
BEGIN
  IF NEW.position_kind = 'LEGACY_UNMAPPED' THEN RETURN NEW; END IF;
  SELECT w.ownership_scope,z.zone_type INTO w_scope,zone_kind FROM bin_locations b
    JOIN warehouse_zones z ON z.id=b.zone_id JOIN warehouses w ON w.id=b.warehouse_id
    WHERE b.id=NEW.bin_id FOR UPDATE OF b;
  IF w_scope IS DISTINCT FROM 'PLATFORM' THEN RAISE EXCEPTION 'ORCA stock requires a platform warehouse' USING ERRCODE='23514'; END IF;
  SELECT status INTO lot_status FROM product_lots WHERE id=NEW.lot_id;
  IF NEW.stock_state='SELLABLE' AND zone_kind <> 'STORAGE' THEN RAISE EXCEPTION 'Sellable stock requires a storage zone' USING ERRCODE='23514'; END IF;
  IF NEW.reserved_qty > 0 AND (NEW.stock_state <> 'SELLABLE' OR lot_status NOT IN ('SELLABLE','NEAR_EXPIRY')) THEN
    RAISE EXCEPTION 'Blocked stock cannot hold reservations' USING ERRCODE='23514';
  END IF;
  IF NEW.on_hand_qty > 0 OR NEW.reserved_qty > 0 THEN
    INSERT INTO bin_occupancies(bin_id,tenant_id,warehouse_id,claimed_at,version,created_at,updated_at)
      VALUES (NEW.bin_id,NEW.tenant_id,NEW.warehouse_id,now(),1,now(),now()) ON CONFLICT (bin_id) DO NOTHING;
    SELECT tenant_id INTO owner FROM bin_occupancies WHERE bin_id=NEW.bin_id FOR UPDATE;
    IF owner IS DISTINCT FROM NEW.tenant_id THEN RAISE EXCEPTION 'Bin already belongs to another seller' USING ERRCODE='23514'; END IF;
  END IF;
  SELECT * INTO bin_limit FROM bin_locations WHERE id=NEW.bin_id;
  SELECT coalesce(sum(on_hand_qty::numeric*unit_weight_g),0),coalesce(sum(on_hand_qty::numeric*unit_volume_m3),0)
    INTO used_weight,used_volume FROM inventory_stocks WHERE bin_id=NEW.bin_id AND id<>NEW.id;
  IF used_weight+NEW.on_hand_qty::numeric*NEW.unit_weight_g>bin_limit.max_weight_g
    OR used_volume+NEW.on_hand_qty::numeric*NEW.unit_volume_m3>bin_limit.max_volume_m3 THEN
    RAISE EXCEPTION 'Bin capacity exceeded' USING ERRCODE='23514';
  END IF;
  IF TG_OP='UPDATE' AND OLD.on_hand_qty>0 AND (NEW.unit_weight_g IS DISTINCT FROM OLD.unit_weight_g OR NEW.unit_volume_m3 IS DISTINCT FROM OLD.unit_volume_m3) THEN
    RAISE EXCEPTION 'Physical unit snapshot cannot change while stock remains' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER orca_stock_bin_guard BEFORE INSERT OR UPDATE ON inventory_stocks FOR EACH ROW EXECUTE FUNCTION orca_stock_bin_guard();

CREATE FUNCTION orca_bin_occupancy_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE bin uuid := coalesce(NEW.bin_id,OLD.bin_id);
BEGIN
  PERFORM 1 FROM bin_locations WHERE id=bin FOR UPDATE;
  IF TG_OP='UPDATE' AND NEW.tenant_id=OLD.tenant_id AND NEW.bin_id=OLD.bin_id THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM inventory_stocks WHERE bin_id=bin AND (on_hand_qty>0 OR reserved_qty>0))
    OR EXISTS (SELECT 1 FROM putaway_tasks WHERE to_bin_id=bin AND status IN ('OPEN','ASSIGNED') AND confirmed_qty<qty) THEN
    RAISE EXCEPTION 'Occupied bin cannot be released or reassigned' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER orca_bin_occupancy_guard BEFORE UPDATE OR DELETE ON bin_occupancies FOR EACH ROW EXECUTE FUNCTION orca_bin_occupancy_guard();

CREATE FUNCTION orca_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% is append-only; use an explicit correction',TG_TABLE_NAME USING ERRCODE='23514'; END $$;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['inventory_transactions','pick_confirmations','billable_events',
    'seller_ledger_entries','payment_allocations','reconciliation_postings','inventory_daily_snapshots'] LOOP
    EXECUTE format('CREATE TRIGGER orca_append_only BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION orca_append_only()',t);
  END LOOP;
END $$;

CREATE FUNCTION orca_frozen_status() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF to_jsonb(OLD)->>TG_ARGV[0] = TG_ARGV[1] THEN
    RAISE EXCEPTION '% is frozen after %',TG_TABLE_NAME,TG_ARGV[1] USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER orca_invoice_frozen BEFORE UPDATE OR DELETE ON invoices FOR EACH ROW EXECUTE FUNCTION orca_frozen_status('status','ISSUED');
CREATE TRIGGER orca_manifest_frozen BEFORE UPDATE OR DELETE ON manifests FOR EACH ROW EXECUTE FUNCTION orca_frozen_status('status','SIGNED');
CREATE TRIGGER orca_verified_payment_frozen BEFORE UPDATE OR DELETE ON payment_transactions FOR EACH ROW EXECUTE FUNCTION orca_frozen_status('status','VERIFIED');
CREATE TRIGGER orca_confirmed_transfer_frozen BEFORE UPDATE OR DELETE ON payout_transfers FOR EACH ROW EXECUTE FUNCTION orca_frozen_status('status','CONFIRMED');

CREATE FUNCTION orca_document_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_id uuid; state text;
BEGIN
  IF TG_TABLE_NAME='invoice_lines' THEN
    parent_id=coalesce(NEW.invoice_id,OLD.invoice_id); SELECT status::text INTO state FROM invoices WHERE id=parent_id FOR UPDATE;
    IF state='ISSUED' THEN RAISE EXCEPTION 'Issued invoice lines are immutable' USING ERRCODE='23514'; END IF;
  ELSE
    parent_id=coalesce(NEW.manifest_id,OLD.manifest_id); SELECT status::text INTO state FROM manifests WHERE id=parent_id FOR UPDATE;
    IF state='SIGNED' THEN RAISE EXCEPTION 'Signed manifest membership is immutable' USING ERRCODE='23514'; END IF;
  END IF;
  IF TG_OP='UPDATE' AND ((TG_TABLE_NAME='invoice_lines' AND to_jsonb(OLD)->>'invoice_id' <> to_jsonb(NEW)->>'invoice_id')
    OR (TG_TABLE_NAME='manifest_shipments' AND to_jsonb(OLD)->>'manifest_id' <> to_jsonb(NEW)->>'manifest_id')) THEN
    RAISE EXCEPTION 'Document lines cannot move between parents' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
CREATE TRIGGER orca_invoice_line_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice_lines FOR EACH ROW EXECUTE FUNCTION orca_document_line_guard();
CREATE TRIGGER orca_manifest_line_guard BEFORE INSERT OR UPDATE OR DELETE ON manifest_shipments FOR EACH ROW EXECUTE FUNCTION orca_document_line_guard();

CREATE FUNCTION orca_payment_allocation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE receipt payment_transactions; obligation payment_obligations; allocated numeric;
BEGIN
  SELECT * INTO receipt FROM payment_transactions WHERE id=NEW.payment_transaction_id FOR UPDATE;
  SELECT * INTO obligation FROM payment_obligations WHERE id=NEW.payment_obligation_id FOR UPDATE;
  IF receipt.status <> 'VERIFIED' THEN RAISE EXCEPTION 'Only verified receipts can be allocated' USING ERRCODE='23514'; END IF;
  SELECT coalesce(sum(amount_vnd),0) INTO allocated FROM payment_allocations WHERE payment_transaction_id=receipt.id;
  IF allocated+NEW.amount_vnd>receipt.amount_vnd THEN RAISE EXCEPTION 'Receipt allocation exceeds verified amount' USING ERRCODE='23514'; END IF;
  SELECT coalesce(sum(amount_vnd),0) INTO allocated FROM payment_allocations WHERE payment_obligation_id=obligation.id;
  IF allocated+NEW.amount_vnd>obligation.amount_due_vnd THEN RAISE EXCEPTION 'Obligation allocation exceeds amount due' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER orca_payment_allocation_guard BEFORE INSERT ON payment_allocations FOR EACH ROW EXECUTE FUNCTION orca_payment_allocation_guard();

CREATE FUNCTION orca_booking_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE fo fulfillment_orders;
BEGIN
  IF NEW.carrier_account_id IS NULL THEN
    IF TG_OP='INSERT' THEN RAISE EXCEPTION 'New booking requires an ORCA carrier account' USING ERRCODE='23514'; END IF;
    RETURN NEW; -- Existing historical BYOA booking only.
  END IF;
  SELECT * INTO fo FROM fulfillment_orders WHERE id=NEW.fulfillment_order_id FOR UPDATE;
  -- Account/carrier/warehouse identity is checked by the composite FK, so Ops
  -- does not need SELECT access to the encrypted credential row.
  IF NEW.warehouse_id IS DISTINCT FROM fo.warehouse_id THEN RAISE EXCEPTION 'Carrier account does not match parcel warehouse' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' AND NEW.direction='OUTBOUND' AND (fo.status NOT IN ('PACKED','LABEL_VERIFYING','LABEL_CREATED')
    OR NOT EXISTS (SELECT 1 FROM packing_records WHERE fulfillment_order_id=fo.id AND packed_at IS NOT NULL AND content_verified_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'Outbound booking requires confirmed packing' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER orca_booking_guard BEFORE INSERT OR UPDATE ON shipments FOR EACH ROW EXECUTE FUNCTION orca_booking_guard();

CREATE FUNCTION orca_payout_allocation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE source seller_ledger_entries; allocated numeric;
BEGIN
  SELECT * INTO source FROM seller_ledger_entries WHERE id=NEW.ledger_entry_id FOR UPDATE;
  IF source.account_kind<>'OPERATING' OR source.entry_type IN ('PAYOUT','DEPOSIT_REFUND','DEPOSIT_OFFSET')
    OR sign(NEW.included_amount_vnd)<>sign(source.signed_amount_vnd) THEN
    RAISE EXCEPTION 'Invalid payout source or financial sign' USING ERRCODE='23514';
  END IF;
  SELECT coalesce(sum(abs(included_amount_vnd)),0) INTO allocated FROM payout_lines
    WHERE ledger_entry_id=source.id AND id<>NEW.id AND line_status<>'DEFERRED';
  IF NEW.line_status<>'DEFERRED' AND allocated+abs(NEW.included_amount_vnd)>abs(source.signed_amount_vnd) THEN
    RAISE EXCEPTION 'Payout source already allocated' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER orca_payout_allocation_guard BEFORE INSERT OR UPDATE ON payout_lines FOR EACH ROW EXECUTE FUNCTION orca_payout_allocation_guard();

CREATE FUNCTION orca_owner_statement_review_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('app.actor_scope',true)='TENANT' THEN
    IF OLD.status<>'SENT' OR NEW.status<>'CONFIRMED'
      OR NEW.confirmed_by_user_id IS DISTINCT FROM nullif(current_setting('app.seller_user',true),'')::uuid
      OR NEW.confirmed_at IS NULL
      OR (to_jsonb(NEW)-ARRAY['status','confirmed_by_user_id','confirmed_at','updated_at'])
        IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','confirmed_by_user_id','confirmed_at','updated_at']) THEN
      RAISE EXCEPTION 'Seller can only confirm the issued statement' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER orca_owner_statement_review_guard BEFORE UPDATE ON payout_statements FOR EACH ROW EXECUTE FUNCTION orca_owner_statement_review_guard();

CREATE FUNCTION orca_reconciliation_posting_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE evidence reconciliation_records; carrier uuid;
BEGIN
  SELECT * INTO evidence FROM reconciliation_records WHERE id=NEW.reconciliation_record_id FOR UPDATE;
  SELECT carrier_id INTO carrier FROM reconciliation_batches WHERE id=evidence.batch_id;
  IF evidence.verified_at IS NULL OR evidence.shipment_id IS DISTINCT FROM NEW.shipment_id
    OR evidence.tenant_id IS DISTINCT FROM NEW.tenant_id OR evidence.match_status NOT IN ('AUTO_MATCHED','MANUALLY_MATCHED')
    OR carrier IS DISTINCT FROM (SELECT carrier_id FROM shipments WHERE id=NEW.shipment_id) THEN
    RAISE EXCEPTION 'Reconciliation posting requires verified matching evidence' USING ERRCODE='23514';
  END IF;
  IF NEW.reverses_posting_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM reconciliation_postings
    WHERE id=NEW.reverses_posting_id AND shipment_id=NEW.shipment_id AND effect_kind=NEW.effect_kind) THEN
    RAISE EXCEPTION 'Correction must reference the same original effect' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER orca_reconciliation_posting_guard BEFORE INSERT ON reconciliation_postings FOR EACH ROW EXECUTE FUNCTION orca_reconciliation_posting_guard();

CREATE FUNCTION orca_service_activation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE contract seller_contracts; plan_fee numeric; required_purpose text; required numeric; verified numeric;
BEGIN
  IF NEW.service_status <> 'ACTIVE' OR (TG_OP='UPDATE' AND OLD.service_status='ACTIVE' AND NEW.current_contract_id IS NOT DISTINCT FROM OLD.current_contract_id) THEN RETURN NEW; END IF;
  SELECT * INTO contract FROM seller_contracts WHERE id=NEW.current_contract_id AND tenant_id=NEW.id FOR UPDATE;
  IF NOT FOUND OR contract.status NOT IN ('ACCEPTED','CONFIRMED') OR contract.effective_from>current_date
    OR (contract.effective_to IS NOT NULL AND contract.effective_to<=current_date) THEN
    RAISE EXCEPTION 'Activation requires a current accepted/confirmed contract' USING ERRCODE='23514';
  END IF;
  SELECT monthly_fee_vnd INTO plan_fee FROM service_plan_versions WHERE id=contract.plan_version_id;
  FOREACH required_purpose IN ARRAY ARRAY['PLAN_FEE','DEPOSIT'] LOOP
    required=CASE required_purpose WHEN 'PLAN_FEE' THEN plan_fee ELSE contract.deposit_required_vnd END;
    IF required<=0 THEN CONTINUE; END IF;
    SELECT coalesce(sum(a.amount_vnd),0) INTO verified FROM payment_allocations a
      JOIN payment_obligations o ON o.id=a.payment_obligation_id
      JOIN payment_transactions p ON p.id=a.payment_transaction_id
      WHERE o.tenant_id=NEW.id AND o.contract_id=contract.id AND o.purpose::text=required_purpose
        AND p.status='VERIFIED';
    IF verified<required THEN RAISE EXCEPTION 'Initial % not fully paid with verified evidence',required_purpose USING ERRCODE='23514'; END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER orca_service_activation_guard BEFORE INSERT OR UPDATE ON tenants FOR EACH ROW EXECUTE FUNCTION orca_service_activation_guard();

CREATE FUNCTION orca_price_version_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME='service_plan_versions' OR to_jsonb(OLD)->>'status' IN ('PUBLISHED','RETIRED') THEN
    IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Published price versions cannot be deleted' USING ERRCODE='23514'; END IF;
    IF TG_TABLE_NAME='service_plan_versions' THEN
      IF (to_jsonb(NEW)-ARRAY['effective_to','updated_at'])<>(to_jsonb(OLD)-ARRAY['effective_to','updated_at']) THEN
        RAISE EXCEPTION 'Plan price content requires a new version' USING ERRCODE='23514';
      END IF;
    ELSIF (to_jsonb(NEW)-ARRAY['effective_to','status','updated_at'])<>(to_jsonb(OLD)-ARRAY['effective_to','status','updated_at'])
      OR to_jsonb(NEW)->>'status' NOT IN ('PUBLISHED','RETIRED')
      OR (to_jsonb(OLD)->>'status'='RETIRED' AND to_jsonb(NEW)->>'status'<>'RETIRED') THEN
      RAISE EXCEPTION 'Published tariff content requires a new version' USING ERRCODE='23514';
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
CREATE TRIGGER orca_plan_version_guard BEFORE UPDATE OR DELETE ON service_plan_versions FOR EACH ROW EXECUTE FUNCTION orca_price_version_guard();
CREATE TRIGGER orca_service_tariff_version_guard BEFORE UPDATE OR DELETE ON service_tariff_versions FOR EACH ROW EXECUTE FUNCTION orca_price_version_guard();
CREATE TRIGGER orca_freight_tariff_version_guard BEFORE UPDATE OR DELETE ON seller_freight_tariff_versions FOR EACH ROW EXECUTE FUNCTION orca_price_version_guard();

CREATE FUNCTION orca_tariff_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_id uuid; parent_status text;
BEGIN
  parent_id=coalesce(NEW.tariff_version_id,OLD.tariff_version_id);
  IF TG_TABLE_NAME='service_tariff_lines' THEN
    SELECT status::text INTO parent_status FROM service_tariff_versions WHERE id=parent_id FOR UPDATE;
  ELSE
    SELECT status::text INTO parent_status FROM seller_freight_tariff_versions WHERE id=parent_id FOR UPDATE;
  END IF;
  IF parent_status IN ('PUBLISHED','RETIRED') THEN RAISE EXCEPTION 'Published tariff lines are immutable' USING ERRCODE='23514'; END IF;
  IF TG_OP='UPDATE' AND NEW.tariff_version_id IS DISTINCT FROM OLD.tariff_version_id THEN
    RAISE EXCEPTION 'Tariff lines cannot move between versions' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
CREATE TRIGGER orca_service_tariff_line_guard BEFORE INSERT OR UPDATE OR DELETE ON service_tariff_lines FOR EACH ROW EXECUTE FUNCTION orca_tariff_line_guard();
CREATE TRIGGER orca_freight_tariff_line_guard BEFORE INSERT OR UPDATE OR DELETE ON seller_freight_tariff_lines FOR EACH ROW EXECUTE FUNCTION orca_tariff_line_guard();

-- Scope FKs alone cannot bind the original parent order/SKU across a chain.
CREATE FUNCTION orca_provenance_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE expected_lot uuid; expected_product uuid; expected_order uuid; expected_stock uuid;
  actual_order uuid; actual_product uuid; expected_warehouse uuid; parent_item uuid;
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'fulfillment_order_items' THEN
      SELECT parent_order_id,warehouse_id INTO expected_order,expected_warehouse
        FROM fulfillment_orders WHERE id=NEW.fulfillment_order_id;
      IF NEW.warehouse_id IS NOT NULL AND NEW.warehouse_id IS DISTINCT FROM expected_warehouse THEN
        RAISE EXCEPTION 'Fulfillment item warehouse differs from parcel' USING ERRCODE='23514';
      END IF;
      IF NEW.parent_order_item_id IS NOT NULL THEN
        SELECT order_id,product_id INTO actual_order,expected_product FROM order_items WHERE id=NEW.parent_order_item_id;
        IF actual_order IS DISTINCT FROM expected_order OR expected_product IS DISTINCT FROM NEW.product_id THEN
          RAISE EXCEPTION 'Fulfillment item differs from original order/SKU' USING ERRCODE='23514';
        END IF;
      END IF;
    WHEN 'fulfillment_item_lots' THEN
      SELECT parent_order_item_id INTO parent_item FROM fulfillment_order_items WHERE id=NEW.fulfillment_item_id;
      IF parent_item IS NULL THEN RAISE EXCEPTION 'Lot allocation requires mapped original order item' USING ERRCODE='23514'; END IF;
      IF TG_OP='UPDATE' AND (NEW.tenant_id,NEW.fulfillment_item_id,NEW.stock_id,NEW.lot_id,NEW.bin_id,NEW.warehouse_id,NEW.product_id)
        IS DISTINCT FROM (OLD.tenant_id,OLD.fulfillment_item_id,OLD.stock_id,OLD.lot_id,OLD.bin_id,OLD.warehouse_id,OLD.product_id) THEN
        RAISE EXCEPTION 'Allocated source provenance is immutable' USING ERRCODE='23514';
      END IF;
    WHEN 'inventory_reservations' THEN
      IF NEW.stock_id IS NULL THEN RETURN NEW; END IF; -- Unmapped legacy reservations are preserved.
      SELECT p.stock_id,p.product_id,i.fulfillment_order_id INTO expected_stock,expected_product,expected_order
        FROM fulfillment_item_lots p JOIN fulfillment_order_items i ON i.id=p.fulfillment_item_id
        WHERE p.id=NEW.fulfillment_item_lot_id;
      IF expected_stock IS DISTINCT FROM NEW.stock_id OR expected_product IS DISTINCT FROM NEW.product_id
        OR expected_order IS DISTINCT FROM NEW.fulfillment_order_id THEN
        RAISE EXCEPTION 'Reservation differs from allocated source/parcel/SKU' USING ERRCODE='23514';
      END IF;
    WHEN 'receiving_records' THEN
      SELECT product_id INTO expected_product FROM inbound_lines WHERE id=NEW.inbound_line_id;
      SELECT product_id INTO actual_product FROM product_lots WHERE id=NEW.lot_id;
      IF expected_product IS DISTINCT FROM actual_product THEN RAISE EXCEPTION 'Received lot differs from ASN SKU' USING ERRCODE='23514'; END IF;
    WHEN 'return_lines' THEN
      SELECT i.fulfillment_order_id INTO expected_order FROM fulfillment_item_lots p
        JOIN fulfillment_order_items i ON i.id=p.fulfillment_item_id WHERE p.id=NEW.fulfillment_item_lot_id;
      SELECT fulfillment_order_id INTO actual_order FROM return_orders WHERE id=NEW.return_order_id;
      IF expected_order IS DISTINCT FROM actual_order THEN RAISE EXCEPTION 'Return source differs from original parcel' USING ERRCODE='23514'; END IF;
    WHEN 'putaway_tasks' THEN
      CASE NEW.task_kind
        WHEN 'INBOUND' THEN SELECT lot_id INTO expected_lot FROM receiving_records WHERE id=NEW.receiving_record_id;
        WHEN 'RELOCATION' THEN SELECT lot_id INTO expected_lot FROM inventory_stocks WHERE id=NEW.source_stock_id;
        WHEN 'PUTBACK' THEN SELECT p.lot_id INTO expected_lot FROM pick_confirmations c
          JOIN fulfillment_item_lots p ON p.id=c.fulfillment_item_lot_id WHERE c.id=NEW.pick_confirmation_id;
        WHEN 'RETURN' THEN SELECT p.lot_id INTO expected_lot FROM return_lines r
          JOIN fulfillment_item_lots p ON p.id=r.fulfillment_item_lot_id WHERE r.id=NEW.return_line_id;
      END CASE;
      IF expected_lot IS DISTINCT FROM NEW.lot_id THEN RAISE EXCEPTION 'Putaway must preserve the original lot' USING ERRCODE='23514'; END IF;
  END CASE;
  RETURN NEW;
END $$;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['fulfillment_order_items','fulfillment_item_lots','inventory_reservations','receiving_records','return_lines','putaway_tasks'] LOOP
    EXECUTE format('CREATE TRIGGER orca_provenance_guard BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION orca_provenance_guard()',t);
  END LOOP;
END $$;

COMMIT;

DO $$ BEGIN
  IF (SELECT count(*) FROM inventory_stocks WHERE position_kind='LEGACY_UNMAPPED') <> 3
    OR (SELECT sum(on_hand_qty) FROM inventory_stocks) <> 80
    OR (SELECT sum(reserved_qty) FROM inventory_stocks) <> 7 THEN
    RAISE EXCEPTION 'Legacy stock quantities were not preserved';
  END IF;
  IF EXISTS (SELECT 1 FROM inventory_stocks WHERE lot_id IS NOT NULL OR bin_id IS NOT NULL OR stock_state<>'RECEIVING') THEN
    RAISE EXCEPTION 'Migration fabricated a lot/bin or sellable stock';
  END IF;
  IF EXISTS (SELECT 1 FROM warehouses WHERE ownership_scope<>'LEGACY_TENANT' OR tenant_id IS NULL) THEN
    RAISE EXCEPTION 'Migration reassigned warehouse ownership without a mapping';
  END IF;
  IF (SELECT count(*) FROM inventory_reservations WHERE stock_id IS NULL AND fulfillment_item_lot_id IS NULL) <> 4 THEN
    RAISE EXCEPTION 'Legacy reservations were not preserved';
  END IF;
  RAISE NOTICE 'PASS: legacy warehouse, stock, reservation and provenance preservation';
END $$;

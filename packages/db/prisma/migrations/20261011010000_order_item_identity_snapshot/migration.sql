-- Historical names cannot be reconstructed from the current catalog.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
ALTER TABLE order_items
  ADD COLUMN sku_snapshot TEXT,
  ADD COLUMN product_name_snapshot TEXT,
  ADD CONSTRAINT order_items_identity_snapshot_check CHECK (
    (sku_snapshot IS NULL AND product_name_snapshot IS NULL) OR
    (sku_snapshot IS NOT NULL AND product_name_snapshot IS NOT NULL
      AND length(btrim(sku_snapshot)) > 0 AND length(btrim(product_name_snapshot)) > 0)
  );
CREATE FUNCTION orca_order_item_identity_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.sku_snapshot IS DISTINCT FROM OLD.sku_snapshot
    OR NEW.product_name_snapshot IS DISTINCT FROM OLD.product_name_snapshot
    OR ((OLD.sku_snapshot IS NOT NULL) AND NEW.product_id IS DISTINCT FROM OLD.product_id)
  THEN
    RAISE EXCEPTION 'Order item identity snapshot is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER order_item_identity_immutable BEFORE UPDATE ON order_items
FOR EACH ROW EXECUTE FUNCTION orca_order_item_identity_immutable();
COMMIT;

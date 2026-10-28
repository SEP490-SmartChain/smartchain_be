BEGIN;
SET LOCAL lock_timeout = '5s';

-- Packing completion may wait for the label without losing its confirmed packing evidence.
CREATE OR REPLACE FUNCTION orca_booking_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE fo fulfillment_orders;
BEGIN
  IF NEW.carrier_account_id IS NULL THEN
    IF TG_OP='INSERT' THEN RAISE EXCEPTION 'New booking requires an ORCA carrier account' USING ERRCODE='23514'; END IF;
    RETURN NEW; -- Existing historical BYOA booking only.
  END IF;
  SELECT * INTO fo FROM fulfillment_orders WHERE id=NEW.fulfillment_order_id FOR UPDATE;
  -- Composite foreign keys retain account/carrier/warehouse identity checks.
  IF NEW.warehouse_id IS DISTINCT FROM fo.warehouse_id THEN RAISE EXCEPTION 'Carrier account does not match parcel warehouse' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' AND NEW.direction='OUTBOUND' AND
    (fo.status::text NOT IN ('PACKED','PACKED_AWAITING_LABEL','LABEL_VERIFYING','LABEL_CREATED')
     OR NOT EXISTS (SELECT 1 FROM packing_records WHERE fulfillment_order_id=fo.id AND packed_at IS NOT NULL AND content_verified_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'Outbound booking requires confirmed packing' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

COMMIT;

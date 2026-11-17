BEGIN;
SET LOCAL lock_timeout = '3s';

-- Measure the current round against immutable receiving and putaway ledger entries.
CREATE FUNCTION public.orca_inbound_receipt_fulfilled(header uuid, round_number integer)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT NOT EXISTS (
    SELECT 1
    FROM public.receiving_records r
    JOIN public.receipt_counts c ON c.id = r.count_id AND c.receipt_id = r.receipt_id
    LEFT JOIN LATERAL (
      SELECT sum(j.on_hand_delta) AS quantity,
        sum(j.on_hand_delta) FILTER (WHERE s.stock_state = 'RECEIVING') AS awaiting_storage
      FROM public.inventory_transactions j
      JOIN public.inventory_stocks s ON s.id = j.stock_id AND s.tenant_id = j.tenant_id
      WHERE j.tenant_id = r.tenant_id AND j.warehouse_id = r.warehouse_id
        AND j.ref_type = 'receiving_record' AND j.ref_id = r.id
        AND j.type = 'RECEIVE' AND j.on_hand_delta > 0
    ) received ON true
    LEFT JOIN LATERAL (
      SELECT sum(j.on_hand_delta) AS quantity
      FROM public.putaway_tasks t
      JOIN public.inventory_transactions j
        ON j.tenant_id = t.tenant_id AND j.warehouse_id = t.warehouse_id
        AND j.ref_type = 'putaway_task' AND j.ref_id = t.id
        AND j.type = 'PUTAWAY' AND j.on_hand_delta > 0 AND j.bin_id = t.to_bin_id
      WHERE t.tenant_id = r.tenant_id AND t.warehouse_id = r.warehouse_id
        AND t.receiving_record_id = r.id AND t.task_kind = 'INBOUND' AND t.status = 'COMPLETED'
    ) stored ON true
    WHERE r.receipt_id = header AND c.receiving_round = round_number
      AND (
        r.qc_state <> 'APPROVED'
        OR coalesce(received.quantity, 0) <> r.accepted_qty + r.quarantined_qty
        OR coalesce(stored.quantity, 0) <> coalesce(received.awaiting_storage, 0)
      )
  );
$$;
REVOKE ALL ON FUNCTION public.orca_inbound_receipt_fulfilled(uuid, integer) FROM PUBLIC;

CREATE FUNCTION public.orca_complete_inbound_from_ledger()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE shipment_id uuid; receipt_id uuid; header public.inbound_receipts;
BEGIN
  IF current_setting('app.actor_scope', true) IS DISTINCT FROM 'PLATFORM'
    OR current_setting('app.orca_action', true) IS DISTINCT FROM 'inventory.update'
    OR NEW.warehouse_id IS DISTINCT FROM nullif(current_setting('app.warehouse', true), '')::uuid
    OR NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF'])
    OR NOT public.orca_warehouse_allowed(NEW.warehouse_id)
  THEN
    RETURN NULL;
  END IF;

  SELECT h.inbound_shipment_id, h.id INTO shipment_id, receipt_id
  FROM public.inbound_receipts h
  JOIN public.receiving_records r ON r.receipt_id = h.id
    AND r.tenant_id = h.tenant_id AND r.warehouse_id = h.warehouse_id
  WHERE h.tenant_id = NEW.tenant_id AND h.warehouse_id = NEW.warehouse_id AND h.status = 'APPROVED'
    AND r.id = CASE NEW.ref_type WHEN 'receiving_record' THEN NEW.ref_id ELSE (
      SELECT t.receiving_record_id FROM public.putaway_tasks t
      WHERE t.id = NEW.ref_id AND t.tenant_id = NEW.tenant_id AND t.warehouse_id = NEW.warehouse_id
    ) END;
  IF shipment_id IS NULL THEN RETURN NULL; END IF;

  -- Serialize the final check across independent lots/tasks in the same shipment.
  PERFORM 1 FROM public.inbound_shipments s
    WHERE s.id = shipment_id AND s.tenant_id = NEW.tenant_id
      AND s.warehouse_id = NEW.warehouse_id AND s.status = 'READY_FOR_PUTAWAY'
    FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT h.* INTO header FROM public.inbound_receipts h
  WHERE h.id = receipt_id AND h.status = 'APPROVED';
  IF header.id IS NULL OR NOT public.orca_inbound_receipt_fulfilled(header.id, header.receiving_round)
  THEN RETURN NULL; END IF;

  UPDATE public.inbound_receipts SET status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP,
    updated_at = CURRENT_TIMESTAMP, version = version + 1 WHERE id = header.id;
  UPDATE public.inbound_shipments SET status = 'COMPLETED',
    updated_at = CURRENT_TIMESTAMP, version = version + 1 WHERE id = shipment_id;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.orca_complete_inbound_from_ledger() FROM PUBLIC;

-- Deferred until the receiving or putaway transaction has completed all stock effects.
CREATE CONSTRAINT TRIGGER orca_complete_inbound_from_ledger
AFTER INSERT ON public.inventory_transactions DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (
  NEW.on_hand_delta > 0 AND (
    (NEW.type = 'RECEIVE' AND NEW.ref_type = 'receiving_record') OR
    (NEW.type = 'PUTAWAY' AND NEW.ref_type = 'putaway_task')
  )
) EXECUTE FUNCTION public.orca_complete_inbound_from_ledger();

-- Existing completed work has the same ledger evidence.
WITH eligible AS (
  SELECT h.id FROM public.inbound_receipts h
  JOIN public.inbound_shipments s ON s.id = h.inbound_shipment_id
    AND s.tenant_id = h.tenant_id AND s.warehouse_id = h.warehouse_id
  WHERE h.status = 'APPROVED' AND s.status = 'READY_FOR_PUTAWAY'
    AND EXISTS (
      SELECT 1 FROM public.receipt_counts c
      WHERE c.receipt_id = h.id AND c.receiving_round = h.receiving_round
    )
    AND public.orca_inbound_receipt_fulfilled(h.id, h.receiving_round)
), completed AS (
  UPDATE public.inbound_receipts h SET status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP,
    updated_at = CURRENT_TIMESTAMP, version = version + 1 FROM eligible e WHERE h.id = e.id
  RETURNING h.inbound_shipment_id, h.tenant_id, h.warehouse_id
)
UPDATE public.inbound_shipments s SET status = 'COMPLETED', updated_at = CURRENT_TIMESTAMP,
  version = version + 1 FROM completed c
WHERE s.id = c.inbound_shipment_id AND s.tenant_id = c.tenant_id AND s.warehouse_id = c.warehouse_id;

COMMIT;

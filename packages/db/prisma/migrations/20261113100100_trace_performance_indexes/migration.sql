-- C09 measurement (D06/PLAN "index nếu trace fail"): the P3 trace/affected traversal filtered
-- fulfillment_item_lots by (warehouse_id, lot_id) ordered by id and loaded the pick/shipment
-- relations per page. The 10k-row measurement showed a real page-latency NFR failure, so add the
-- missing cursor-ordered and relation-lookup indexes. No data or behavior changes.
BEGIN;

CREATE INDEX "fulfillment_item_lots_warehouse_id_lot_id_id_idx"
 ON "fulfillment_item_lots"("warehouse_id","lot_id","id");
CREATE INDEX "pick_confirmations_tenant_id_fulfillment_item_lot_id_wareho_idx"
 ON "pick_confirmations"("tenant_id","fulfillment_item_lot_id","warehouse_id");
CREATE INDEX "shipments_tenant_id_fulfillment_order_id_idx"
 ON "shipments"("tenant_id","fulfillment_order_id");

COMMIT;

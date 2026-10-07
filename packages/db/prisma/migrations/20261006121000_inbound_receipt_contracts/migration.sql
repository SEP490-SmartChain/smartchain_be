BEGIN;
SET LOCAL lock_timeout = '10s';
-- AlterTable
ALTER TABLE "receiving_records" ADD COLUMN     "receipt_id" UUID;

-- CreateTable
CREATE TABLE "inbound_receipts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "inbound_shipment_id" UUID NOT NULL,
    "received_by_platform_user_id" UUID NOT NULL,
    "operation_key" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RECEIVING',
    "started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(6),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "inbound_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inbound_discrepancies" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "receipt_id" UUID NOT NULL,
    "receiving_record_id" UUID,
    "discrepancy_type" TEXT NOT NULL,
    "qty" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "approved_by_platform_user_id" UUID,
    "seller_acknowledged_at" TIMESTAMPTZ(6),
    "operation_key" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "inbound_discrepancies_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "inbound_receipts_warehouse_id_status_started_at_idx" ON "inbound_receipts"("warehouse_id", "status", "started_at");

-- CreateIndex
CREATE UNIQUE INDEX "inbound_receipts_tenant_id_id_warehouse_id_key" ON "inbound_receipts"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "inbound_receipts_tenant_id_operation_key_key" ON "inbound_receipts"("tenant_id", "operation_key");

-- CreateIndex
CREATE INDEX "inbound_discrepancies_warehouse_id_status_created_at_idx" ON "inbound_discrepancies"("warehouse_id", "status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "inbound_discrepancies_tenant_id_id_warehouse_id_key" ON "inbound_discrepancies"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "inbound_discrepancies_tenant_id_operation_key_key" ON "inbound_discrepancies"("tenant_id", "operation_key");

-- AddForeignKey
ALTER TABLE "receiving_records" ADD CONSTRAINT "receiving_records_tenant_id_receipt_id_warehouse_id_fkey" FOREIGN KEY ("tenant_id", "receipt_id", "warehouse_id") REFERENCES "inbound_receipts"("tenant_id", "id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inbound_receipts" ADD CONSTRAINT "inbound_receipts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inbound_receipts" ADD CONSTRAINT "inbound_receipts_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inbound_receipts" ADD CONSTRAINT "inbound_receipts_tenant_id_inbound_shipment_id_warehouse_i_fkey" FOREIGN KEY ("tenant_id", "inbound_shipment_id", "warehouse_id") REFERENCES "inbound_shipments"("tenant_id", "id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inbound_receipts" ADD CONSTRAINT "inbound_receipts_received_by_platform_user_id_fkey" FOREIGN KEY ("received_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inbound_discrepancies" ADD CONSTRAINT "inbound_discrepancies_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inbound_discrepancies" ADD CONSTRAINT "inbound_discrepancies_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inbound_discrepancies" ADD CONSTRAINT "inbound_discrepancies_tenant_id_receipt_id_warehouse_id_fkey" FOREIGN KEY ("tenant_id", "receipt_id", "warehouse_id") REFERENCES "inbound_receipts"("tenant_id", "id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inbound_discrepancies" ADD CONSTRAINT "inbound_discrepancies_tenant_id_receiving_record_id_wareho_fkey" FOREIGN KEY ("tenant_id", "receiving_record_id", "warehouse_id") REFERENCES "receiving_records"("tenant_id", "id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inbound_discrepancies" ADD CONSTRAINT "inbound_discrepancies_approved_by_platform_user_id_fkey" FOREIGN KEY ("approved_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


ALTER TABLE inbound_receipts ADD CONSTRAINT receipt_state_check CHECK (
 status IN ('RECEIVING','COMPLETED','CANCELLED') AND (completed_at IS NULL OR completed_at >= started_at)
 AND (status <> 'COMPLETED' OR completed_at IS NOT NULL));
ALTER TABLE inbound_discrepancies ADD CONSTRAINT discrepancy_state_check CHECK (
 qty > 0 AND discrepancy_type IN ('SHORT','OVER','DAMAGED','SHORT_SHELF_LIFE')
 AND status IN ('OPEN','APPROVED','REJECTED')
 AND (status <> 'APPROVED' OR approved_by_platform_user_id IS NOT NULL));
DO $$ DECLARE t text; op text; expression text; BEGIN
 FOREACH t IN ARRAY ARRAY['inbound_receipts','inbound_discrepancies'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  FOREACH op IN ARRAY ARRAY['read','create','update'] LOOP
   expression=format('orca_resource_allowed(''execution'',tenant_id,warehouse_id,%L)',op);
   IF op='create' THEN
    EXECUTE format('CREATE POLICY orca_create ON %I FOR INSERT WITH CHECK (%s)',t,expression);
    EXECUTE format('CREATE POLICY orca_create_guard ON %I AS RESTRICTIVE FOR INSERT WITH CHECK (%s)',t,expression);
   ELSIF op='update' THEN
    EXECUTE format('CREATE POLICY orca_update ON %I FOR UPDATE USING (%s) WITH CHECK (%s)',t,expression,expression);
    EXECUTE format('CREATE POLICY orca_update_guard ON %I AS RESTRICTIVE FOR UPDATE USING (%s) WITH CHECK (%s)',t,expression,expression);
   ELSE
    EXECUTE format('CREATE POLICY orca_read ON %I FOR SELECT USING (%s)',t,expression);
    EXECUTE format('CREATE POLICY orca_read_guard ON %I AS RESTRICTIVE FOR SELECT USING (%s)',t,expression);
   END IF;
  END LOOP;
  EXECUTE format('CREATE POLICY orca_delete_guard ON %I AS RESTRICTIVE FOR DELETE USING (false)',t);
 END LOOP;
END $$;

-- Preserve provenance within a receipt even when the seller and warehouse match.
CREATE FUNCTION orca_receipt_provenance_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_asn uuid; line_asn uuid; line_receipt uuid;
BEGIN
 IF TG_TABLE_NAME='inbound_lines' THEN
  IF NEW.inbound_shipment_id IS DISTINCT FROM OLD.inbound_shipment_id AND EXISTS (SELECT 1 FROM receiving_records WHERE inbound_line_id=OLD.id AND receipt_id IS NOT NULL) THEN
   RAISE EXCEPTION 'Received ASN line provenance is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
 ELSIF TG_TABLE_NAME='receiving_records' THEN
  IF TG_OP='UPDATE' AND OLD.receipt_id IS NOT NULL AND (NEW.receipt_id,NEW.inbound_line_id,NEW.tenant_id,NEW.warehouse_id) IS DISTINCT FROM (OLD.receipt_id,OLD.inbound_line_id,OLD.tenant_id,OLD.warehouse_id) THEN
   RAISE EXCEPTION 'Receipt line provenance is immutable' USING ERRCODE='23514';
  END IF;
  IF NEW.receipt_id IS NULL THEN RETURN NEW; END IF;
  SELECT inbound_shipment_id INTO parent_asn FROM inbound_receipts WHERE id=NEW.receipt_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
  SELECT inbound_shipment_id INTO line_asn FROM inbound_lines WHERE id=NEW.inbound_line_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
  IF parent_asn IS NULL OR line_asn IS DISTINCT FROM parent_asn THEN
   RAISE EXCEPTION 'Receipt line belongs to a different ASN' USING ERRCODE='23514';
  END IF;
 ELSIF NEW.receiving_record_id IS NOT NULL THEN
  SELECT receipt_id INTO line_receipt FROM receiving_records WHERE id=NEW.receiving_record_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
  IF line_receipt IS DISTINCT FROM NEW.receipt_id THEN
   RAISE EXCEPTION 'Discrepancy line belongs to a different receipt' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_received_asn_provenance BEFORE UPDATE ON inbound_lines FOR EACH ROW EXECUTE FUNCTION orca_receipt_provenance_guard();
CREATE TRIGGER orca_receipt_line_provenance BEFORE INSERT OR UPDATE ON receiving_records FOR EACH ROW EXECUTE FUNCTION orca_receipt_provenance_guard();
CREATE TRIGGER orca_discrepancy_line_provenance BEFORE INSERT OR UPDATE ON inbound_discrepancies FOR EACH ROW EXECUTE FUNCTION orca_receipt_provenance_guard();

-- Store the authenticated operator; staff cannot impersonate an approval actor.
CREATE FUNCTION orca_receipt_actor_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actor uuid := nullif(current_setting('app.platform_user',true),'')::uuid;
BEGIN
 IF TG_TABLE_NAME='inbound_receipts' THEN
  IF TG_OP='INSERT' AND actor IS NOT NULL AND NEW.received_by_platform_user_id IS DISTINCT FROM actor THEN
   RAISE EXCEPTION 'Receipt operator must match current actor' USING ERRCODE='42501';
  END IF;
  IF TG_OP='UPDATE' AND (NEW.tenant_id,NEW.warehouse_id,NEW.inbound_shipment_id,NEW.received_by_platform_user_id,NEW.operation_key) IS DISTINCT FROM (OLD.tenant_id,OLD.warehouse_id,OLD.inbound_shipment_id,OLD.received_by_platform_user_id,OLD.operation_key) THEN
   RAISE EXCEPTION 'Receipt provenance is immutable' USING ERRCODE='23514';
  END IF;
 ELSE
  IF actor IS NOT NULL AND (NEW.status IN ('APPROVED','REJECTED') OR NEW.approved_by_platform_user_id IS NOT NULL) AND (NOT orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) OR NEW.approved_by_platform_user_id IS DISTINCT FROM actor) THEN
   RAISE EXCEPTION 'Discrepancy decision requires current Manager actor' USING ERRCODE='42501';
  END IF;
  IF NEW.seller_acknowledged_at IS NOT NULL AND (TG_OP='INSERT' OR NEW.seller_acknowledged_at IS DISTINCT FROM OLD.seller_acknowledged_at) THEN
   RAISE EXCEPTION 'Seller acknowledgement requires a dedicated future contract' USING ERRCODE='42501';
  END IF;
  IF TG_OP='UPDATE' AND (NEW.tenant_id,NEW.warehouse_id,NEW.receipt_id,NEW.receiving_record_id,NEW.operation_key) IS DISTINCT FROM (OLD.tenant_id,OLD.warehouse_id,OLD.receipt_id,OLD.receiving_record_id,OLD.operation_key) THEN
   RAISE EXCEPTION 'Discrepancy provenance is immutable' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_receipt_actor BEFORE INSERT OR UPDATE ON inbound_receipts FOR EACH ROW EXECUTE FUNCTION orca_receipt_actor_guard();
CREATE TRIGGER orca_discrepancy_actor BEFORE INSERT OR UPDATE ON inbound_discrepancies FOR EACH ROW EXECUTE FUNCTION orca_receipt_actor_guard();
COMMIT;

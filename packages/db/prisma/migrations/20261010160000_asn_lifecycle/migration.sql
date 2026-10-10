BEGIN;
SET LOCAL lock_timeout='3s';
ALTER TABLE inbound_shipments
 ADD COLUMN creation_operation_key uuid,
 ADD COLUMN creation_payload_hash text,
 ADD COLUMN carton_count integer NOT NULL DEFAULT 1,
 ADD COLUMN submitted_version integer,
 ADD COLUMN cancellation_reason text,
 ADD COLUMN cancelled_at timestamptz(6),
 ADD CONSTRAINT asn_carton_count_check CHECK (carton_count BETWEEN 1 AND 1000),
 ADD CONSTRAINT asn_submitted_version_check CHECK (submitted_version > 0),
 ADD CONSTRAINT asn_cancel_reason_check CHECK (cancellation_reason IS NULL OR length(btrim(cancellation_reason)) BETWEEN 1 AND 500);

CREATE UNIQUE INDEX inbound_shipments_tenant_id_creation_operation_key_key ON inbound_shipments(tenant_id,creation_operation_key);

-- The receiving directory needs only SKU identifiers referenced by visible ASNs.
-- No catalog write grant and no foreign/price fields in the API projection.
CREATE POLICY orca_asn_platform_projection ON products FOR SELECT USING (
 current_setting('app.actor_scope',true)='PLATFORM'
 AND current_setting('app.orca_action',true)='asn.read'
 AND nullif(current_setting('app.seller_user',true),'') IS NULL
 AND public.orca_has_platform_role(ARRAY['ORCA_ADMIN','OPS_DISPATCHER','WAREHOUSE_MANAGER','WAREHOUSE_STAFF'])
 AND public.orca_warehouse_allowed(nullif(current_setting('app.warehouse',true),'')::uuid)
 AND EXISTS (SELECT 1 FROM inbound_lines l WHERE l.product_id=products.id
  AND l.tenant_id=products.tenant_id
  AND l.warehouse_id=nullif(current_setting('app.warehouse',true),'')::uuid)
);
-- Legacy tenant_isolation alone does not check a current Seller role. An ASN
-- lookup must stop returning rows immediately when that role is revoked.
CREATE POLICY orca_asn_product_guard ON products AS RESTRICTIVE FOR SELECT USING (
 split_part(coalesce(current_setting('app.orca_action',true),''),'.',1)<>'asn'
 OR (current_setting('app.actor_scope',true)='TENANT'
  AND tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid
  AND public.orca_has_seller_role(ARRAY['SELLER_OWNER','SELLER_STAFF']))
 OR (current_setting('app.actor_scope',true)='PLATFORM'
  AND current_setting('app.orca_action',true)='asn.read'
  AND public.orca_has_platform_role(ARRAY['ORCA_ADMIN','OPS_DISPATCHER','WAREHOUSE_MANAGER','WAREHOUSE_STAFF'])
  AND public.orca_warehouse_allowed(nullif(current_setting('app.warehouse',true),'')::uuid))
);
-- Editing the locked draft may replace its declared lines. The generic ASN
-- create/delete guards only accept the matching action and cannot express this
-- child operation, so authorize it explicitly for a live seller on a DRAFT parent.
DROP POLICY orca_create ON inbound_lines;
DROP POLICY orca_create_guard ON inbound_lines;
DROP POLICY orca_delete ON inbound_lines;
DROP POLICY orca_delete_guard ON inbound_lines;
CREATE POLICY orca_create ON inbound_lines FOR INSERT WITH CHECK (
 orca_resource_allowed('asn',tenant_id,warehouse_id,'create')
 OR (current_setting('app.orca_action',true)='asn.update'
  AND orca_resource_allowed('asn',tenant_id,warehouse_id,'update'))
);
CREATE POLICY orca_create_guard ON inbound_lines AS RESTRICTIVE FOR INSERT WITH CHECK (
 (orca_resource_allowed('asn',tenant_id,warehouse_id,'create')
 OR (current_setting('app.orca_action',true)='asn.update'
  AND orca_resource_allowed('asn',tenant_id,warehouse_id,'update')))
 AND EXISTS (SELECT 1 FROM inbound_shipments s WHERE s.id=inbound_shipment_id
  AND s.tenant_id=inbound_lines.tenant_id AND s.warehouse_id=inbound_lines.warehouse_id AND s.status='DRAFT')
);
CREATE POLICY orca_delete ON inbound_lines FOR DELETE USING (
 orca_resource_allowed('asn',tenant_id,warehouse_id,'delete')
 OR (current_setting('app.orca_action',true)='asn.update'
  AND orca_resource_allowed('asn',tenant_id,warehouse_id,'update'))
);
CREATE POLICY orca_delete_guard ON inbound_lines AS RESTRICTIVE FOR DELETE USING (
 (orca_resource_allowed('asn',tenant_id,warehouse_id,'delete')
 OR (current_setting('app.orca_action',true)='asn.update'
  AND orca_resource_allowed('asn',tenant_id,warehouse_id,'update')))
 AND EXISTS (SELECT 1 FROM inbound_shipments s WHERE s.id=inbound_shipment_id
  AND s.tenant_id=inbound_lines.tenant_id AND s.warehouse_id=inbound_lines.warehouse_id AND s.status='DRAFT')
);
-- ASN read models include receipt references and actual quantities. Retain the
-- execution read path, and limit ASN reads to the seller or selected assigned warehouse.
-- No receiving write grant is introduced here.
DO $$ DECLARE t text; expression text; BEGIN
 FOREACH t IN ARRAY ARRAY['inbound_receipts','receiving_records','inbound_discrepancies'] LOOP
  expression='(split_part(coalesce(current_setting(''app.orca_action'',true),''''),''.'',1)<>''asn''
    AND orca_resource_allowed(''execution'',tenant_id,warehouse_id,''read'')) OR
   (current_setting(''app.orca_action'',true) IN (''asn.read'',''asn.create'',''asn.update'')
    AND orca_resource_allowed(''asn'',tenant_id,warehouse_id,''read'')
    AND (current_setting(''app.actor_scope'',true)=''TENANT''
      OR warehouse_id=nullif(current_setting(''app.warehouse'',true),'''')::uuid))';
  EXECUTE format('DROP POLICY orca_read ON %I',t);
  EXECUTE format('DROP POLICY orca_read_guard ON %I',t);
  EXECUTE format('CREATE POLICY orca_read ON %I FOR SELECT USING (%s)',t,expression);
  EXECUTE format('CREATE POLICY orca_read_guard ON %I AS RESTRICTIVE FOR SELECT USING (%s)',t,expression);
 END LOOP;
END $$;
COMMIT;

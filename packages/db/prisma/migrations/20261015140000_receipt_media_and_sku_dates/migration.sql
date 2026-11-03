BEGIN;
SET LOCAL lock_timeout='3s';
ALTER TABLE product_lots ADD COLUMN code_source text NOT NULL DEFAULT 'UNSPECIFIED' CHECK (code_source IN ('UNSPECIFIED','PACKAGING','RECEIVING'));
ALTER TABLE products ADD COLUMN manufacture_required boolean NOT NULL DEFAULT false;
ALTER TABLE products ADD CONSTRAINT product_manufacture_lot CHECK (NOT manufacture_required OR track_lot);
ALTER TABLE receipt_evidence ADD COLUMN receipt_id uuid;
ALTER TABLE receipt_evidence ADD COLUMN note varchar(1000) NOT NULL DEFAULT '';
ALTER TABLE receipt_evidence ALTER COLUMN receiving_record_id DROP NOT NULL;
ALTER TABLE receipt_evidence ADD CONSTRAINT receipt_evidence_target CHECK ((receipt_id IS NULL) <> (receiving_record_id IS NULL));
ALTER TABLE receipt_evidence ADD CONSTRAINT receipt_evidence_receipt_fk FOREIGN KEY(tenant_id,receipt_id,warehouse_id) REFERENCES inbound_receipts(tenant_id,id,warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE receipt_evidence DROP CONSTRAINT receipt_evidence_content_type_check;
ALTER TABLE receipt_evidence DROP CONSTRAINT receipt_evidence_file_size_bytes_check;
ALTER TABLE receipt_evidence ADD CONSTRAINT receipt_evidence_media_type CHECK (content_type IN ('image/png','image/jpeg','image/webp','video/mp4','video/webm') AND (receiving_record_id IS NULL OR content_type LIKE 'image/%'));
ALTER TABLE receipt_evidence ADD CONSTRAINT receipt_evidence_media_size CHECK (file_size_bytes BETWEEN 12 AND CASE WHEN content_type LIKE 'video/%' THEN 52428800 ELSE 5242880 END);
CREATE INDEX receipt_evidence_receipt_created_idx ON receipt_evidence(receipt_id,created_at);

CREATE OR REPLACE FUNCTION orca_receipt_evidence_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE rec public.receiving_records; receipt public.inbound_receipts; asn public.inbound_shipments;
 actor uuid:=nullif(current_setting('app.platform_user',true),'')::uuid; expected_key text; target_receipt uuid;
BEGIN
 IF NEW.receiving_record_id IS NOT NULL THEN
  SELECT * INTO rec FROM public.receiving_records WHERE id=NEW.receiving_record_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
  IF rec.count_id IS NULL OR rec.qc_state='APPROVED' THEN RAISE EXCEPTION 'Evidence requires an open counted lot' USING ERRCODE='23514'; END IF;
  target_receipt=rec.receipt_id;
 ELSE target_receipt=NEW.receipt_id;
 END IF;
 -- Preserve the global ASN -> receipt lock order for both targets.
 SELECT * INTO receipt FROM public.inbound_receipts WHERE id=target_receipt AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
 SELECT * INTO asn FROM public.inbound_shipments WHERE id=receipt.inbound_shipment_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id FOR UPDATE;
 PERFORM id FROM public.inbound_receipts WHERE id=target_receipt FOR UPDATE;
 expected_key='tenants/'||NEW.tenant_id::text||'/warehouses/'||NEW.warehouse_id::text||'/receipts/'||receipt.id::text||
  CASE WHEN NEW.receiving_record_id IS NULL THEN '' ELSE '/records/'||NEW.receiving_record_id::text END||'/evidence/'||NEW.id::text||
  CASE NEW.content_type WHEN 'image/png' THEN '.png' WHEN 'image/jpeg' THEN '.jpg' WHEN 'image/webp' THEN '.webp' WHEN 'video/mp4' THEN '.mp4' WHEN 'video/webm' THEN '.webm' END;
 IF receipt.status IS DISTINCT FROM 'RECEIVING' OR asn.status NOT IN ('ARRIVED','RECEIVING','DISCREPANCY')
  OR NEW.uploaded_by_platform_user_id IS DISTINCT FROM actor OR NEW.object_key IS DISTINCT FROM expected_key THEN
  RAISE EXCEPTION 'Evidence requires an open receipt and its assigned uploader' USING ERRCODE='23514';
 END IF;
 IF TG_OP='INSERT' THEN
  IF NOT coalesce(public.orca_asn_evidence_allowed(NEW.warehouse_id,'create'),false) OR NEW.verified_at IS NOT NULL
   OR (SELECT count(*) FROM public.receipt_evidence WHERE (NEW.receiving_record_id IS NOT NULL AND receiving_record_id=NEW.receiving_record_id) OR (NEW.receipt_id IS NOT NULL AND receipt_id=NEW.receipt_id))>=10 THEN
   RAISE EXCEPTION 'An upload intent must be unverified and within its target limit' USING ERRCODE='23514';
  END IF;
 ELSE
  IF NOT coalesce(public.orca_asn_evidence_allowed(NEW.warehouse_id,'update'),false) OR OLD.verified_at IS NOT NULL OR NEW.verified_at IS NULL
   OR (to_jsonb(NEW)-'verified_at') IS DISTINCT FROM (to_jsonb(OLD)-'verified_at') THEN
   RAISE EXCEPTION 'Evidence metadata is immutable; only the uploader can confirm it once' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;

-- New counts must obey the live SKU manufacture policy, including direct DB writes.
CREATE FUNCTION orca_receipt_manufacture_required() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.count_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.product_lots l JOIN public.products p ON p.id=l.product_id AND p.tenant_id=l.tenant_id WHERE l.id=NEW.lot_id AND l.tenant_id=NEW.tenant_id AND p.manufacture_required AND l.manufactured_on IS NULL) THEN
  RAISE EXCEPTION 'This SKU requires manufacture evidence' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_receipt_manufacture_required BEFORE INSERT ON receiving_records FOR EACH ROW EXECUTE FUNCTION orca_receipt_manufacture_required();
CREATE FUNCTION orca_receipt_review_media_required() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.decision='APPROVE' AND NOT EXISTS(SELECT 1 FROM public.receipt_evidence e WHERE e.verified_at IS NOT NULL AND e.tenant_id=NEW.tenant_id AND e.warehouse_id=NEW.warehouse_id AND (e.receipt_id=NEW.receipt_id OR EXISTS(SELECT 1 FROM public.receiving_records r WHERE r.id=e.receiving_record_id AND r.receipt_id=NEW.receipt_id))) THEN
  RAISE EXCEPTION 'Confirm receiving media before approval' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_receipt_review_media_required BEFORE INSERT ON receipt_reviews FOR EACH ROW EXECUTE FUNCTION orca_receipt_review_media_required();
COMMIT;

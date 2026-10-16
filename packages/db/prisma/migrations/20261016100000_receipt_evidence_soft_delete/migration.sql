BEGIN;
SET LOCAL lock_timeout='3s';

ALTER TABLE receipt_evidence ADD COLUMN deleted_at timestamptz;
CREATE INDEX receipt_evidence_receipt_active_created_idx
  ON receipt_evidence(receipt_id,created_at) WHERE deleted_at IS NULL;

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
  IF NOT coalesce(public.orca_asn_evidence_allowed(NEW.warehouse_id,'create'),false) OR NEW.verified_at IS NOT NULL OR NEW.deleted_at IS NOT NULL
   OR (SELECT count(*) FROM public.receipt_evidence WHERE deleted_at IS NULL AND ((NEW.receiving_record_id IS NOT NULL AND receiving_record_id=NEW.receiving_record_id) OR (NEW.receipt_id IS NOT NULL AND receipt_id=NEW.receipt_id)))>=10 THEN
   RAISE EXCEPTION 'An upload intent must be active, unverified and within its target limit' USING ERRCODE='23514';
  END IF;
 ELSE
  IF NOT coalesce(public.orca_asn_evidence_allowed(NEW.warehouse_id,'update'),false) OR OLD.deleted_at IS NOT NULL OR NOT (
   (OLD.verified_at IS NULL AND NEW.verified_at IS NOT NULL AND NEW.deleted_at IS NULL
    AND (to_jsonb(NEW)-'verified_at'-'deleted_at') IS NOT DISTINCT FROM (to_jsonb(OLD)-'verified_at'-'deleted_at'))
   OR (NEW.receiving_record_id IS NULL AND NEW.receipt_id IS NOT NULL AND NEW.deleted_at IS NOT NULL
    AND NEW.verified_at IS NOT DISTINCT FROM OLD.verified_at
    AND (to_jsonb(NEW)-'deleted_at') IS NOT DISTINCT FROM (to_jsonb(OLD)-'deleted_at'))
  ) THEN
   RAISE EXCEPTION 'Evidence metadata is immutable; only the uploader can confirm or remove receipt-session media' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION orca_receipt_review_media_required() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.decision='APPROVE' AND NOT EXISTS(SELECT 1 FROM public.receipt_evidence e WHERE e.verified_at IS NOT NULL AND e.deleted_at IS NULL AND e.tenant_id=NEW.tenant_id AND e.warehouse_id=NEW.warehouse_id AND (e.receipt_id=NEW.receipt_id OR EXISTS(SELECT 1 FROM public.receiving_records r WHERE r.id=e.receiving_record_id AND r.receipt_id=NEW.receipt_id))) THEN
  RAISE EXCEPTION 'Confirm receiving media before approval' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;

COMMIT;

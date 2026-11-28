BEGIN;

ALTER TABLE public.inbound_shipments ADD COLUMN lot_expiry_policy_snapshot jsonb;

CREATE FUNCTION orca_sku_receipt_policy(sku public.products) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object(
   'trackLot',sku.track_lot,'manufactureRequired',sku.manufacture_required,
   'trackExpiry',sku.track_expiry,'shelfLifeDays',sku.shelf_life_days,
   'minInboundShelfLifePct',sku.min_inbound_shelf_life_pct,
   'minOutboundDays',sku.min_outbound_days,'nearExpiryDays',sku.near_expiry_days
 );
$$;

CREATE FUNCTION orca_asn_receipt_policy(asn_id uuid, product_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE snapshot jsonb; policy jsonb; sku public.products;
BEGIN
 SELECT a.lot_expiry_policy_snapshot INTO snapshot
 FROM public.inbound_shipments a WHERE a.id=asn_id;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF snapshot IS NOT NULL THEN
  policy := snapshot->'byProductId'->product_id::text;
  IF snapshot->>'schemaVersion' IS DISTINCT FROM '1' OR policy IS NULL THEN
   RAISE EXCEPTION 'SKU policy is missing from the submitted ASN snapshot' USING ERRCODE='23514';
  END IF;
  RETURN policy || jsonb_build_object('source','SUBMITTED_SNAPSHOT');
 END IF;
 SELECT p.* INTO sku FROM public.products p
 JOIN public.inbound_lines l ON l.product_id=p.id AND l.tenant_id=p.tenant_id
 WHERE l.inbound_shipment_id=orca_asn_receipt_policy.asn_id AND p.id=orca_asn_receipt_policy.product_id LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN public.orca_sku_receipt_policy(sku) || jsonb_build_object('source','LEGACY_LIVE');
END $$;

CREATE OR REPLACE FUNCTION orca_asn_sku_submission_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE sku public.products; policies jsonb := '{}'::jsonb;
BEGIN
 IF NEW.status='SUBMITTED' AND (TG_OP='INSERT' OR OLD.status='DRAFT') THEN
  FOR sku IN SELECT p.*
   FROM public.products p JOIN public.inbound_lines l ON l.product_id=p.id AND l.tenant_id=p.tenant_id
   WHERE l.inbound_shipment_id=NEW.id AND l.tenant_id=NEW.tenant_id ORDER BY p.id FOR SHARE OF p LOOP
   IF NOT sku.is_active OR sku.weight_g<=0 OR sku.length_cm<=0 OR sku.width_cm<=0 OR sku.height_cm<=0 THEN
    RAISE EXCEPTION 'ASN submission requires active SKUs with physical attributes' USING ERRCODE='23514';
   END IF;
   policies := policies || jsonb_build_object(sku.id::text,public.orca_sku_receipt_policy(sku));
  END LOOP;
  IF policies = '{}'::jsonb THEN
   -- Historical internal imports can insert a header before its lines. The
   -- normal Submit command transitions a draft and must always capture policy.
   IF TG_OP='UPDATE' OR NEW.lot_expiry_policy_snapshot IS NOT NULL THEN
    RAISE EXCEPTION 'ASN submission requires SKU lines' USING ERRCODE='23514';
   END IF;
  ELSE
   NEW.lot_expiry_policy_snapshot := jsonb_build_object('schemaVersion',1,'byProductId',policies);
  END IF;
 ELSIF (TG_OP='INSERT' AND NEW.lot_expiry_policy_snapshot IS NOT NULL)
    OR (TG_OP='UPDATE' AND NEW.lot_expiry_policy_snapshot IS DISTINCT FROM OLD.lot_expiry_policy_snapshot) THEN
  RAISE EXCEPTION 'Submitted ASN policy is immutable' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION orca_receipt_shelf_life_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE lot public.product_lots; policy jsonb; day date; tz text; total_days integer;
BEGIN
 SELECT * INTO lot FROM public.product_lots WHERE id=NEW.lot_id AND tenant_id=NEW.tenant_id;
 SELECT public.orca_asn_receipt_policy(inbound_shipment_id,lot.product_id) INTO policy
 FROM public.inbound_lines WHERE id=NEW.inbound_line_id AND tenant_id=NEW.tenant_id;
 IF policy IS NULL THEN RAISE EXCEPTION 'Receipt SKU policy is missing' USING ERRCODE='23514'; END IF;
 SELECT time_zone INTO tz FROM public.warehouses WHERE id=NEW.warehouse_id;
 day=(NEW.received_at AT TIME ZONE tz)::date;
 IF (policy->>'trackLot')::boolean AND length(trim(lot.lot_code))=0 THEN RAISE EXCEPTION 'Tracked lot requires code' USING ERRCODE='23514'; END IF;
 IF NEW.accepted_qty>0 AND lot.status IN ('EXPIRED','RECALLED') THEN RAISE EXCEPTION 'Expired or recalled lots cannot be accepted' USING ERRCODE='23514'; END IF;
 IF (policy->>'trackExpiry')::boolean THEN
  IF lot.expires_on IS NULL OR (lot.manufactured_on IS NOT NULL AND (lot.expires_on<=lot.manufactured_on OR lot.manufactured_on>day)) THEN
   RAISE EXCEPTION 'Expiry tracking requires consistent expiry information' USING ERRCODE='23514';
  END IF;
  total_days=coalesce((policy->>'shelfLifeDays')::integer,lot.expires_on-lot.manufactured_on);
  IF total_days IS NULL OR total_days<=0 THEN RAISE EXCEPTION 'Shelf-life duration is required for entered expiry' USING ERRCODE='23514'; END IF;
  IF NEW.accepted_qty>0 AND (lot.expires_on-day)*100<total_days*(policy->>'minInboundShelfLifePct')::numeric THEN
   RAISE EXCEPTION 'Short shelf-life stock must be quarantined' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION orca_receipt_manufacture_required() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.count_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.product_lots l JOIN public.inbound_lines line ON line.id=NEW.inbound_line_id AND line.tenant_id=l.tenant_id WHERE l.id=NEW.lot_id AND l.tenant_id=NEW.tenant_id AND (public.orca_asn_receipt_policy(line.inbound_shipment_id,l.product_id)->>'manufactureRequired')::boolean AND l.manufactured_on IS NULL) THEN
  RAISE EXCEPTION 'This SKU requires manufacture evidence' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION orca_qc_proposal_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE rec public.receiving_records; header public.inbound_receipts; asn public.inbound_shipments; lot public.product_lots; policy jsonb; day date; duration integer;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'QC proposals are immutable' USING ERRCODE='23514'; END IF;
 SELECT * INTO rec FROM public.receiving_records WHERE id=NEW.receiving_record_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
 SELECT * INTO header FROM public.inbound_receipts WHERE id=rec.receipt_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id FOR UPDATE;
 SELECT * INTO asn FROM public.inbound_shipments WHERE id=header.inbound_shipment_id;
 IF NOT coalesce(public.orca_asn_qc_allowed(NEW.warehouse_id,'create'),false) OR rec.count_id IS NULL OR rec.qc_state<>'PENDING' OR header.status IS DISTINCT FROM 'RECEIVING' OR asn.status NOT IN ('ARRIVED','RECEIVING') OR NEW.status<>'PROPOSED'
 OR NEW.inspected_by_platform_user_id IS DISTINCT FROM nullif(current_setting('app.platform_user',true),'')::uuid OR NEW.inspected_at<rec.received_at
 OR NEW.receipt_version<>header.version+1 OR NEW.inspection_version<>coalesce((SELECT max(inspection_version) FROM public.receipt_inspections WHERE receiving_record_id=rec.id),0)+1
 OR NEW.accepted_qty+NEW.quarantined_qty+NEW.rejected_qty<>rec.received_qty THEN RAISE EXCEPTION 'QC requires current physical evidence and Staff actor' USING ERRCODE='23514'; END IF;
 IF cardinality(NEW.photo_ids)<>(SELECT count(DISTINCT p) FROM unnest(NEW.photo_ids) p) OR EXISTS(SELECT 1 FROM unnest(NEW.photo_ids) p WHERE NOT EXISTS(SELECT 1 FROM public.receipt_evidence e WHERE e.id=p AND e.receiving_record_id=rec.id AND e.tenant_id=rec.tenant_id AND e.warehouse_id=rec.warehouse_id AND e.verified_at IS NOT NULL)) THEN
  RAISE EXCEPTION 'QC photo must be verified and belong to the counted lot' USING ERRCODE='23514';
 END IF;
 IF NEW.accepted_qty>0 THEN
  SELECT * INTO lot FROM public.product_lots WHERE id=rec.lot_id AND tenant_id=rec.tenant_id;
  policy := public.orca_asn_receipt_policy(asn.id,lot.product_id);
  IF policy IS NULL THEN RAISE EXCEPTION 'Receipt SKU policy is missing' USING ERRCODE='23514'; END IF;
  SELECT (rec.received_at AT TIME ZONE time_zone)::date INTO day FROM public.warehouses WHERE id=rec.warehouse_id;
  duration=coalesce((policy->>'shelfLifeDays')::integer,lot.expires_on-lot.manufactured_on);
  IF lot.status NOT IN ('SELLABLE','NEAR_EXPIRY') OR (lot.expires_on IS NOT NULL AND lot.expires_on<=day) OR ((policy->>'trackExpiry')::boolean AND (lot.expires_on IS NULL OR duration IS NULL OR duration<=0 OR (lot.expires_on-day)*100<duration*(policy->>'minInboundShelfLifePct')::numeric)) THEN
   RAISE EXCEPTION 'Ineligible goods cannot be proposed as accepted' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION orca_receipt_review_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE header public.inbound_receipts; shipment public.inbound_shipments; qc_ids uuid[]; report_ids uuid[];
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Receipt decisions are immutable' USING ERRCODE='23514'; END IF;
 IF NEW.decision='RETURN' AND NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) THEN
  RAISE EXCEPTION 'Returning a receipt requires an assigned Manager' USING ERRCODE='42501';
 END IF;
 SELECT * INTO header FROM public.inbound_receipts WHERE id=NEW.receipt_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id FOR UPDATE;
 SELECT * INTO shipment FROM public.inbound_shipments WHERE id=header.inbound_shipment_id;
 SELECT coalesce(array_agg(i.id ORDER BY i.id),'{}') INTO qc_ids FROM public.receiving_records r
 JOIN LATERAL (SELECT * FROM public.receipt_inspections q WHERE q.receiving_record_id=r.id ORDER BY inspection_version DESC LIMIT 1) i ON true WHERE r.receipt_id=header.id AND EXISTS(SELECT 1 FROM public.receipt_counts active_count WHERE active_count.id=r.count_id AND active_count.receiving_round=header.receiving_round);
 SELECT coalesce(array_agg(id ORDER BY id),'{}') INTO report_ids FROM public.inbound_discrepancies WHERE receipt_id=header.id AND receiving_round=header.receiving_round AND source_ref IS NOT NULL;
 IF NOT coalesce(public.orca_asn_review_allowed(NEW.warehouse_id,'create'),false) OR header.id IS NULL OR header.status<>'RECEIVING'
 OR shipment.status NOT IN ('RECEIVING','DISCREPANCY') OR NEW.receipt_version<>header.version+1
 OR NEW.reviewed_by_platform_user_id IS DISTINCT FROM nullif(current_setting('app.platform_user',true),'')::uuid OR NEW.reviewed_at<header.started_at
 OR NEW.inspection_ids IS DISTINCT FROM qc_ids OR NEW.discrepancy_ids IS DISTINCT FROM report_ids
 OR NOT EXISTS(SELECT 1 FROM public.receipt_counts WHERE receipt_id=header.id AND receiving_round=header.receiving_round)
 OR EXISTS(SELECT 1 FROM public.inbound_lines l WHERE l.inbound_shipment_id=shipment.id AND NOT EXISTS(SELECT 1 FROM public.receipt_counts c WHERE c.receipt_id=header.id AND c.receiving_round=header.receiving_round AND c.inbound_line_id=l.id))
 OR EXISTS(SELECT 1 FROM public.receiving_records r WHERE r.receipt_id=header.id AND EXISTS(SELECT 1 FROM public.receipt_counts active_count WHERE active_count.id=r.count_id AND active_count.receiving_round=header.receiving_round) AND (r.qc_state<>'REVIEW_REQUIRED' OR NOT EXISTS(SELECT 1 FROM public.receipt_inspections q WHERE q.id=ANY(qc_ids) AND q.receiving_record_id=r.id AND q.status='PROPOSED')))
 OR EXISTS(SELECT 1 FROM public.receipt_inspections q WHERE q.id=ANY(qc_ids) AND q.inspected_at>NEW.reviewed_at)
 OR EXISTS(SELECT 1 FROM public.receipt_counts c WHERE c.receipt_id=header.id AND c.receiving_round=header.receiving_round AND c.counted_at>NEW.reviewed_at) THEN
  RAISE EXCEPTION 'Review requires complete current evidence, revision and assigned warehouse actor' USING ERRCODE='23514'; END IF;
 IF NEW.decision='APPROVE' AND (
  EXISTS(SELECT 1 FROM public.receipt_counts c JOIN public.inbound_lines l ON l.id=c.inbound_line_id WHERE c.receipt_id=header.id AND c.receiving_round=header.receiving_round AND c.received_qty<>l.declared_qty
   AND NOT EXISTS(SELECT 1 FROM public.inbound_discrepancies d WHERE d.receipt_id=header.id AND d.receiving_round=header.receiving_round AND d.source_ref='count:'||c.id||':'||CASE WHEN c.received_qty<l.declared_qty THEN 'SHORT' ELSE 'OVER' END))
  OR EXISTS(SELECT 1 FROM public.receipt_inspections q WHERE q.id=ANY(qc_ids) AND q.quarantined_qty+q.rejected_qty>0
   AND NOT EXISTS(SELECT 1 FROM public.inbound_discrepancies d WHERE d.receipt_id=header.id AND d.receiving_round=header.receiving_round AND d.source_ref='inspection:'||q.id||':'||q.reason_code))
 ) THEN RAISE EXCEPTION 'Every physical variance must be reported before approval' USING ERRCODE='23514'; END IF;
 IF NEW.decision='APPROVE' AND (
  EXISTS(SELECT 1 FROM public.receipt_inspections q CROSS JOIN LATERAL unnest(q.photo_ids) photo
   WHERE q.id=ANY(qc_ids) AND NOT EXISTS(SELECT 1 FROM public.receipt_evidence e WHERE e.id=photo AND e.receiving_record_id=q.receiving_record_id AND e.tenant_id=q.tenant_id AND e.warehouse_id=q.warehouse_id AND e.verified_at IS NOT NULL))
  OR EXISTS(SELECT 1 FROM public.receipt_inspections q JOIN public.receiving_records r ON r.id=q.receiving_record_id
   JOIN public.product_lots l ON l.id=r.lot_id JOIN public.warehouses w ON w.id=r.warehouse_id
   CROSS JOIN LATERAL (SELECT public.orca_asn_receipt_policy(shipment.id,l.product_id) AS policy) p
   WHERE q.id=ANY(qc_ids) AND q.accepted_qty>0 AND
    (p.policy IS NULL OR l.status NOT IN ('SELLABLE','NEAR_EXPIRY') OR (l.expires_on IS NOT NULL AND l.expires_on<=(r.received_at AT TIME ZONE w.time_zone)::date)
     OR ((p.policy->>'trackExpiry')::boolean AND (l.expires_on IS NULL OR coalesce((p.policy->>'shelfLifeDays')::integer,l.expires_on-l.manufactured_on) IS NULL
      OR coalesce((p.policy->>'shelfLifeDays')::integer,l.expires_on-l.manufactured_on)<=0
      OR (l.expires_on-(r.received_at AT TIME ZONE w.time_zone)::date)*100<coalesce((p.policy->>'shelfLifeDays')::integer,l.expires_on-l.manufactured_on)*(p.policy->>'minInboundShelfLifePct')::numeric))))
 ) THEN RAISE EXCEPTION 'Approval requires current verified photos and eligible physical goods' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

COMMIT;

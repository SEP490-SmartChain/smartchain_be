BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION orca_claim_json(claim_ref uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('id',c.id,'tenantId',c.tenant_id,'warehouseId',f.warehouse_id,'warehouseName',w.name,
 'fulfillmentOrderId',f.id,'fulfillmentItemId',c.fulfillment_item_id,'orderReference',o.external_order_code,
 'sequenceNo',f.sequence_no,'sku',coalesce(oi.sku_snapshot,product.sku),'productName',coalesce(oi.product_name_snapshot,product.name),
 'returnOrderId',c.return_order_id,'incidentType',c.incident_type,'description',c.description,
 'status',c.status,'responsibility',c.responsibility,'version',c.version,'affectedQty',c.affected_qty,
 'declaredCostVnd',c.declared_cost_snapshot_vnd::text,'declaredCostSource',c.declared_cost_source,
 'contractId',c.contract_id,'contractCapVnd',c.contract_cap_snapshot_vnd::text,'maximumCreditVnd',least(c.affected_qty*c.declared_cost_snapshot_vnd,c.contract_cap_snapshot_vnd)::text,
 'approvedAmountVnd',c.approved_amount_vnd::text,'investigationNote',c.investigation_note,
 'investigationCompletedAt',c.investigation_completed_at,'decisionNote',c.decision_note,
 'carrierDisputeId',c.carrier_dispute_id,'carrierDisputeStatus',d.status,
 'hasConfirmedShipment',(ship.tracking_number IS NOT NULL),
 'shipmentTrackingNumber',ship.tracking_number,
 'carrierName',ship.carrier_name,
 'creditState',CASE WHEN c.status='CREDITED' THEN 'POSTED' WHEN c.status='APPROVED' AND c.approved_amount_vnd=0 THEN 'NOT_DUE'
 WHEN c.status='APPROVED' THEN 'PENDING' ELSE 'NOT_APPROVED' END,
 'createdAt',c.created_at,'updatedAt',c.updated_at,
 'canAddEvidence',c.fulfillment_item_id IS NOT NULL AND c.status IN ('OPEN','INVESTIGATING') AND public.orca_claim_actor(c.tenant_id,f.warehouse_id,'photo_write'),
 'canInvestigate',c.fulfillment_item_id IS NOT NULL AND c.status IN ('OPEN','INVESTIGATING') AND public.orca_claim_actor(c.tenant_id,f.warehouse_id,'investigate'),
 'canDecide',c.fulfillment_item_id IS NOT NULL AND c.status IN ('OPEN','INVESTIGATING') AND public.orca_claim_actor(c.tenant_id,f.warehouse_id,'decide'),
 'evidence',coalesce((SELECT jsonb_agg(jsonb_build_object('id',e.id,'contentType',e.content_type,'fileSizeBytes',e.file_size_bytes,
 'sha256',e.sha256,'verifiedAt',e.verified_at,'createdAt',e.created_at,
 'canConfirm',e.verified_at IS NULL AND c.status IN ('OPEN','INVESTIGATING') AND e.uploader_scope::text=current_setting('app.actor_scope',true)
 AND e.uploader_id=coalesce(nullif(current_setting('app.seller_user',true),'')::uuid,nullif(current_setting('app.platform_user',true),'')::uuid)
 AND public.orca_claim_actor(c.tenant_id,f.warehouse_id,'photo_write')) ORDER BY e.created_at,e.id)
 FROM public.claim_evidence e WHERE e.tenant_id=c.tenant_id AND e.claim_id=c.id AND e.cancelled_at IS NULL AND (e.verified_at IS NOT NULL OR e.created_at>now()-interval '30 minutes')
 AND (e.verified_at IS NOT NULL OR (e.uploader_scope::text=current_setting('app.actor_scope',true)
 AND e.uploader_id=coalesce(nullif(current_setting('app.seller_user',true),'')::uuid,nullif(current_setting('app.platform_user',true),'')::uuid)))),'[]'::jsonb),
 'history',coalesce((SELECT jsonb_agg(jsonb_build_object('operationId',j.id,'kind',j.kind,'actorScope',j.actor_scope,'note',j.note,'createdAt',j.created_at) ORDER BY j.created_at,j.id)
 FROM (SELECT * FROM public.claim_commands audit WHERE audit.claim_id=c.id AND audit.tenant_id=c.tenant_id ORDER BY audit.created_at DESC,audit.id DESC LIMIT 50) j),'[]'::jsonb))
 FROM public.claims c JOIN public.fulfillment_orders f ON f.id=c.fulfillment_order_id AND f.tenant_id=c.tenant_id
 JOIN public.orders o ON o.id=f.parent_order_id AND o.tenant_id=f.tenant_id JOIN public.warehouses w ON w.id=f.warehouse_id
 LEFT JOIN public.fulfillment_order_items fi ON fi.id=c.fulfillment_item_id AND fi.tenant_id=c.tenant_id
 LEFT JOIN public.order_items oi ON oi.id=fi.parent_order_item_id AND oi.tenant_id=fi.tenant_id
 LEFT JOIN public.products product ON product.id=fi.product_id AND product.tenant_id=fi.tenant_id
 LEFT JOIN public.dispute_tickets d ON d.id=c.carrier_dispute_id AND d.tenant_id=c.tenant_id
 LEFT JOIN LATERAL (
   SELECT s.tracking_number, ca.name AS carrier_name
   FROM public.shipments s
   JOIN public.carriers ca ON ca.id = s.carrier_id
   WHERE s.fulfillment_order_id = f.id
     AND s.tenant_id = f.tenant_id
     AND s.cancelled_at IS NULL
     AND s.active
     AND s.booking_state = 'CONFIRMED'
     AND nullif(s.tracking_number, '') IS NOT NULL
     AND s.return_order_id IS NOT DISTINCT FROM c.return_order_id
   ORDER BY s.created_at DESC, s.id
   LIMIT 1
 ) ship ON true
 WHERE c.id=claim_ref AND public.orca_claim_actor(c.tenant_id,f.warehouse_id,'read')
$$;

COMMIT;

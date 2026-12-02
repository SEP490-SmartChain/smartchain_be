-- BR-39 / UC-125, UC-140: a carrier remits the net of its whole statement. Purchase freight it
-- withheld on matched parcels that never credit COD (zero-COD and return legs, RETURNED rows) is
-- money ORCA owes the carrier, already deducted from the transfer. Count that verified offset as
-- funding so a batch completes with the amount actually received.
--   Netted fee: only rows matched to this carrier's shipment, NET_OF_FREIGHT, integer fee >= 0.
--   OVERCHARGED rows offset at most the frozen expected fee; the excess stays a carrier dispute.
--   A shipment already settled in another COMPLETED batch is not netted twice.
--   Unmatched, ambiguous and invalid rows never reduce the cash required.
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE OR REPLACE FUNCTION orca_recon_require_funding(p_batch uuid,p_additional numeric) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE funded numeric; netted numeric; used numeric;
BEGIN
 SELECT coalesce(sum(amount_vnd),0) INTO funded FROM public.reconciliation_batch_remittances WHERE batch_id=p_batch;
 SELECT coalesce(sum(CASE WHEN 'OVERCHARGED'=ANY(r.discrepancy_types) THEN least(r.actual_fee,r.expected_fee)
   ELSE r.actual_fee END),0) INTO netted
  FROM public.reconciliation_records r
  JOIN public.reconciliation_batches b ON b.id=r.batch_id
  JOIN public.shipments s ON s.id=r.shipment_id AND s.tenant_id=r.tenant_id AND s.carrier_id=b.carrier_id
  WHERE r.batch_id=p_batch AND r.match_status IN ('AUTO_MATCHED','MANUALLY_MATCHED','RETURN')
   AND coalesce(r.remittance_basis::text,'NET_OF_FREIGHT')='NET_OF_FREIGHT'
   AND r.actual_fee>=0 AND r.actual_fee=trunc(r.actual_fee) AND r.expected_fee>=0
   AND (r.expected_cod_amount=0 OR r.match_status='RETURN' OR r.raw_data->>'status'='RETURNED')
   AND NOT EXISTS(SELECT 1 FROM public.reconciliation_records o
    JOIN public.reconciliation_batches ob ON ob.id=o.batch_id
    WHERE o.shipment_id=r.shipment_id AND o.batch_id<>p_batch AND ob.status='COMPLETED'
     AND o.match_status IN ('AUTO_MATCHED','MANUALLY_MATCHED','RETURN'));
 SELECT verified_remittance_used_vnd INTO used FROM public.reconciliation_batches WHERE id=p_batch;
 IF used+p_additional>funded+netted THEN RAISE EXCEPTION 'REMITTANCE_NOT_VERIFIED' USING ERRCODE='23514'; END IF;
END $$;
REVOKE ALL ON FUNCTION orca_recon_require_funding(uuid,numeric) FROM PUBLIC;
COMMIT;

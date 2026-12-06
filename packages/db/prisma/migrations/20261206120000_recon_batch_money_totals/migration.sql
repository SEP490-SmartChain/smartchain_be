-- UC-137–141: the Accountant sees the money totals of each uploaded settlement file in the batch
-- list (COD the carrier collected, freight it charged and the amount it says it transferred), so a
-- file can be compared with the bank statement before opening its rows. Totals sum every stored
-- row of the file as the carrier reported it; NULL amounts (rows without that column) count as 0.
-- The return type changes, so the function is dropped and recreated with the same guard and grants.
BEGIN;
SET LOCAL lock_timeout='5s';

DROP FUNCTION orca_recon_batches(integer, timestamptz);

CREATE FUNCTION orca_recon_batches(p_limit integer, p_before timestamptz)
RETURNS TABLE(id uuid, carrier_code text, file_name text, status text, total_rows integer, processed_rows integer,
 matched integer, exceptions integer, created_at timestamptz, completed_at timestamptz,
 collected_cod_vnd text, fee_vnd text, remitted_vnd text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT public.orca_recon_accountant() OR current_setting('app.orca_action',true) IS DISTINCT FROM 'reconciliation.read'
  OR p_limit NOT BETWEEN 1 AND 101 THEN
  RAISE EXCEPTION 'Invalid settlement review context' USING ERRCODE='42501';
 END IF;
 RETURN QUERY
  SELECT b.id,c.code,b.file_name,b.status::text,b.total_rows,b.processed_rows,
   (SELECT count(*)::integer FROM public.reconciliation_records r WHERE r.batch_id=b.id AND r.match_status='AUTO_MATCHED' AND cardinality(r.discrepancy_types)=0),
   (SELECT count(*)::integer FROM public.reconciliation_records r WHERE r.batch_id=b.id AND (r.match_status<>'AUTO_MATCHED' OR cardinality(r.discrepancy_types)>0)),
   b.created_at,b.completed_at,
   t.collected::bigint::text,t.fee::bigint::text,t.remitted::bigint::text
  FROM public.reconciliation_batches b JOIN public.carriers c ON c.id=b.carrier_id
  CROSS JOIN LATERAL (
   SELECT coalesce(sum(r.actual_collected_cod_amount),0) AS collected,
    coalesce(sum(r.actual_fee),0) AS fee,
    coalesce(sum(r.actual_remitted_cod_amount),0) AS remitted
   FROM public.reconciliation_records r WHERE r.batch_id=b.id) t
  WHERE b.ownership_scope='PLATFORM' AND (p_before IS NULL OR b.created_at<p_before)
  ORDER BY b.created_at DESC,b.id DESC LIMIT p_limit;
END $$;

DO $$ DECLARE r text; BEGIN
 REVOKE ALL ON FUNCTION orca_recon_batches(integer,timestamptz) FROM PUBLIC;
 FOREACH r IN ARRAY ARRAY['app_user','orca_app'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION orca_recon_batches(integer,timestamptz) TO %I',r);
  END IF;
 END LOOP;
END $$;

COMMIT;

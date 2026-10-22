BEGIN;
-- Narrow rating-owner projection: never exposes contract prices to pick Staff.
CREATE FUNCTION orca_allocation_sell_rates(seller uuid,warehouse uuid,lane text)
RETURNS TABLE(id uuid,"tariffId" uuid,"minWeightG" integer,"maxWeightG" integer,"basePrice" text,"stepPrice" text,"stepWeightG" integer,policy jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT l.id,v.id,l.min_weight_g,l.max_weight_g,l.base_price_vnd::text,l.step_price_vnd::text,l.step_weight_g,l.rounding_policy
 FROM public.tenants t JOIN public.seller_contracts c ON c.id=t.current_contract_id
 JOIN public.seller_freight_tariff_versions v ON v.id=c.freight_tariff_version_id
 JOIN public.seller_freight_tariff_lines l ON l.tariff_version_id=v.id
 WHERE t.id=seller AND public.orca_allocation_scope(seller,warehouse)
 AND v.status::text='PUBLISHED' AND v.effective_from<=now() AND (v.effective_to IS NULL OR v.effective_to>now())
 AND l.direction::text='OUTBOUND' AND l.lane_code=lane
$$;
REVOKE ALL ON FUNCTION orca_allocation_sell_rates(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_allocation_sell_rates(uuid,uuid,text) TO orca_worker_app;
COMMIT;

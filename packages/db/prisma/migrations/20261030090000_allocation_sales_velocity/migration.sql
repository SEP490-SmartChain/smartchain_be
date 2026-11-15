BEGIN;
SET LOCAL lock_timeout='3s';

-- Reuse the P1 sales projection for the exact order-allocation worker principal.
-- Only province/unit totals are exposed; settings and seller APIs keep their existing scope.
CREATE OR REPLACE FUNCTION orca_replenishment_sales(seller uuid,sku uuid,window_start timestamptz,window_end timestamptz)
RETURNS TABLE("provinceCode" text,quantity double precision,samples integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT o.to_province_code,SUM(i.qty)::double precision,COUNT(DISTINCT f.id)::integer
 FROM fulfillment_order_items i
 JOIN fulfillment_orders f ON f.id=i.fulfillment_order_id AND f.tenant_id=i.tenant_id
 JOIN orders o ON o.id=f.parent_order_id AND o.tenant_id=f.tenant_id
 WHERE (orca_replenishment_reader(seller) OR orca_allocation_scope(seller,NULL))
 AND i.tenant_id=seller AND i.product_id=sku
 AND window_end>window_start AND window_end-window_start<=interval '30 days'
 AND o.kind='SALES' AND f.handed_over_at>=window_start AND f.handed_over_at<window_end
 GROUP BY o.to_province_code
$$;

-- Seller explanation deliberately projects only order-level effects, never raw risk/tariff evidence.
CREATE FUNCTION orca_order_total_cost(parent uuid)
RETURNS TABLE(parcel_id uuid,extra_shipping_fee_vnd text,saved_goods_value_vnd text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT f.id,d.snapshot#>>'{costSearch,extraShippingFeeVnd}',d.snapshot#>>'{costSearch,savedGoodsValueVnd}'
 FROM fulfillment_orders f JOIN orders o ON o.id=f.parent_order_id AND o.tenant_id=f.tenant_id
 JOIN LATERAL(SELECT snapshot FROM dispatch_decisions x
   WHERE x.fulfillment_order_id=f.id AND x.tenant_id=f.tenant_id AND x.kind='ALLOCATION'
   AND x.decision_reason='TOTAL_COST' ORDER BY decision_version DESC LIMIT 1)d ON true
 WHERE o.id=parent AND o.tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid
 AND current_setting('app.actor_scope',true)='TENANT' AND current_setting('app.orca_action',true)='orders.read'
 AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND orca_has_seller_role(ARRAY['SELLER_OWNER'])
 ORDER BY f.sequence_no
$$;
REVOKE ALL ON FUNCTION orca_order_total_cost(uuid) FROM PUBLIC;
DO $$ DECLARE principal text; BEGIN
 FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_order_total_cost(uuid) TO %I',principal);
  END IF;
 END LOOP;
END $$;

COMMIT;

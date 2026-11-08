BEGIN;
SET LOCAL lock_timeout='3s';
-- Retain existing ACLs and expose historical bounded-cost decisions even when
-- the selected warehouse had a different local rule. No historical rows change.
CREATE OR REPLACE FUNCTION orca_order_total_cost(parent uuid)
RETURNS TABLE(parcel_id uuid,extra_shipping_fee_vnd text,saved_goods_value_vnd text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT f.id,d.snapshot#>>'{costSearch,extraShippingFeeVnd}',d.snapshot#>>'{costSearch,savedGoodsValueVnd}'
 FROM fulfillment_orders f JOIN orders o ON o.id=f.parent_order_id AND o.tenant_id=f.tenant_id
 JOIN LATERAL(SELECT snapshot FROM dispatch_decisions x
   WHERE x.fulfillment_order_id=f.id AND x.tenant_id=f.tenant_id AND x.kind='ALLOCATION'
   AND (x.decision_reason='TOTAL_COST' OR (x.snapshot->>'version'='2'
    AND x.snapshot#>>'{costSearch,method}'='BOUNDED_SUBSETS_RANKED_QUANTITIES')) ORDER BY decision_version DESC LIMIT 1)d ON true
 WHERE o.id=parent AND o.tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid
 AND current_setting('app.actor_scope',true)='TENANT' AND current_setting('app.orca_action',true)='orders.read'
 AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND orca_has_seller_role(ARRAY['SELLER_OWNER'])
 ORDER BY f.sequence_no
$$;
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '5s';

-- Expose only non-financial operational hold reasons to assigned warehouse packing actors.
-- Keeps packed_seller_dispatch_reviews and orders behind their existing RLS policies.
CREATE FUNCTION public.orca_packing_dispatch_holds(p_parcel_ids uuid[])
RETURNS TABLE(
  "fulfillmentOrderId" uuid,
  "dispatchHold" text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT
    f.id AS "fulfillmentOrderId",
    CASE
      WHEN EXISTS (
        SELECT 1
        FROM public.shipments s
        WHERE (s.tenant_id, s.fulfillment_order_id) = (f.tenant_id, f.id)
          AND s.direction = 'OUTBOUND'
          AND s.active
          AND s.booking_state = 'INTENT'
          AND s.auto_cod_held_at IS NOT NULL
          AND s.auto_cod_approved_at IS NULL
      ) THEN 'SELLER_COD_APPROVAL'
      WHEN o.dispatch_mode = 'SELLER_REVIEW'
        AND public.orca_p4_parent_ready(o)
        AND p.id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1
          FROM public.shipments s
          WHERE (s.tenant_id, s.packing_record_id) = (f.tenant_id, p.id)
            AND s.direction = 'OUTBOUND'
            AND s.active
        )
        AND (
          (latest_review.id IS NOT NULL AND latest_review.approved_at IS NULL)
          OR NOT EXISTS (
            SELECT 1
            FROM public.seller_dispatch_options sdo
            WHERE (sdo.tenant_id, sdo.order_id) = (o.tenant_id, o.id)
              AND sdo.approved_at IS NOT NULL
          )
        ) THEN 'SELLER_FREIGHT_REVIEW'
      ELSE NULL
    END AS "dispatchHold"
  FROM public.fulfillment_orders AS f
  JOIN public.orders AS o
    ON (o.tenant_id, o.id) = (f.tenant_id, f.parent_order_id)
  LEFT JOIN LATERAL (
    SELECT pr.id, pr.version
    FROM public.packing_records pr
    WHERE (pr.tenant_id, pr.fulfillment_order_id) = (f.tenant_id, f.id)
    ORDER BY pr.packed_at DESC, pr.id DESC
    LIMIT 1
  ) p ON true
  LEFT JOIN LATERAL (
    SELECT r.id, r.approved_at
    FROM public.packed_seller_dispatch_reviews r
    WHERE r.packing_record_id = p.id
      AND r.packing_version = p.version
    ORDER BY r.created_at DESC, r.id DESC
    LIMIT 1
  ) latest_review ON true
  WHERE session_user IN ('app_user', 'orca_app')
    AND current_setting('app.orca_action', true) = 'packing.read'
    AND public.orca_pack_actor(nullif(current_setting('app.warehouse', true), '')::uuid)
    AND f.warehouse_id = nullif(current_setting('app.warehouse', true), '')::uuid
    AND cardinality(p_parcel_ids) BETWEEN 1 AND 100
    AND f.id = ANY(p_parcel_ids)
$$;

REVOKE ALL ON FUNCTION public.orca_packing_dispatch_holds(uuid[]) FROM PUBLIC;
DO $$ DECLARE principal text; BEGIN
  FOREACH principal IN ARRAY ARRAY['app_user', 'orca_app'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = principal) THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_packing_dispatch_holds(uuid[]) TO %I', principal);
    END IF;
  END LOOP;
END $$;

COMMIT;

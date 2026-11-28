BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE public.seller_dispatch_settings (
  tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE RESTRICT,
  auto_confirm boolean NOT NULL,
  version integer NOT NULL CHECK (version >= 2),
  updated_at timestamptz NOT NULL
);
ALTER TABLE public.seller_dispatch_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.seller_dispatch_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY orca_read_guard ON public.seller_dispatch_settings
  AS RESTRICTIVE USING (false) WITH CHECK (false);

CREATE TABLE public.freight_markup_settings (
  id integer PRIMARY KEY CHECK (id = 1),
  markup_vnd numeric(12,0) NOT NULL CHECK (markup_vnd >= 0),
  version integer NOT NULL CHECK (version >= 1),
  updated_at timestamptz NOT NULL
);
INSERT INTO public.freight_markup_settings VALUES (1, 5000, 1, now());
ALTER TABLE public.freight_markup_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.freight_markup_settings FORCE ROW LEVEL SECURITY;

ALTER TABLE public.orders ADD COLUMN dispatch_mode text;
ALTER TABLE public.orders ADD CONSTRAINT orders_dispatch_mode_check
  CHECK (dispatch_mode IS NULL OR (kind = 'SALES' AND dispatch_mode IN ('AUTO', 'SELLER_REVIEW')));

CREATE TABLE public.seller_dispatch_options (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  order_id uuid NOT NULL,
  order_version integer NOT NULL CHECK (order_version >= 1),
  source_revision text NOT NULL,
  delivery_tier text NOT NULL CHECK (delivery_tier IN ('ECONOMY', 'BALANCED', 'EXPRESS')),
  markup_version integer NOT NULL CHECK (markup_version >= 1),
  parcels jsonb NOT NULL CHECK (jsonb_typeof(parcels) = 'array' AND parcels <> '[]'::jsonb),
  expires_at timestamptz NOT NULL,
  approved_at timestamptz,
  approved_by uuid,
  CHECK ((approved_at IS NULL) = (approved_by IS NULL)),
  CONSTRAINT seller_dispatch_options_tenant_id_order_id_fkey
    FOREIGN KEY (tenant_id, order_id) REFERENCES public.orders(tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX seller_dispatch_options_tenant_id_order_id_expires_at_idx
  ON public.seller_dispatch_options(tenant_id, order_id, expires_at);
CREATE UNIQUE INDEX seller_dispatch_options_one_initial_approval
  ON public.seller_dispatch_options(tenant_id, order_id) WHERE approved_at IS NOT NULL;
ALTER TABLE public.seller_dispatch_options ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.seller_dispatch_options FORCE ROW LEVEL SECURITY;
CREATE POLICY orca_read_guard ON public.seller_dispatch_options
  AS RESTRICTIVE USING (false) WITH CHECK (false);

CREATE TABLE public.seller_dispatch_confirmations (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL,
  request jsonb NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, idempotency_key)
);
ALTER TABLE public.seller_dispatch_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.seller_dispatch_confirmations FORCE ROW LEVEL SECURITY;
CREATE POLICY orca_read_guard ON public.seller_dispatch_confirmations
  AS RESTRICTIVE USING (false) WITH CHECK (false);

CREATE FUNCTION public.orca_capture_order_dispatch_mode() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.dispatch_mode IS DISTINCT FROM OLD.dispatch_mode THEN
      RAISE EXCEPTION 'Order dispatch mode is immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  NEW.dispatch_mode := NULL;
  IF NEW.kind = 'SALES' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text, 0));
    SELECT CASE WHEN s.auto_confirm THEN 'AUTO' ELSE 'SELLER_REVIEW' END
      INTO NEW.dispatch_mode FROM public.seller_dispatch_settings s WHERE s.tenant_id = NEW.tenant_id;
    NEW.dispatch_mode := coalesce(NEW.dispatch_mode, 'AUTO');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER orca_capture_order_dispatch_mode BEFORE INSERT OR UPDATE OF dispatch_mode ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.orca_capture_order_dispatch_mode();

CREATE OR REPLACE FUNCTION public.orca_pick_parent_ready(parcel uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM public.fulfillment_orders f
    JOIN public.orders o ON (o.tenant_id, o.id) = (f.tenant_id, f.parent_order_id)
    WHERE f.id = parcel AND o.dispatch_mode = 'SELLER_REVIEW' AND NOT EXISTS (
      SELECT 1 FROM public.seller_dispatch_options review
      WHERE (review.tenant_id, review.order_id) = (o.tenant_id, o.id)
        AND review.approved_at IS NOT NULL
    )
  ) THEN public.orca_pick_parent_ready_before_recall(parcel) IS TRUE AND NOT EXISTS (
      SELECT 1 FROM public.operational_exceptions e
      WHERE e.aggregate_type = 'recall_parcel' AND e.aggregate_id = parcel AND e.status = 'OPEN'
        AND e.reason_code IN ('RECALL_RECOVERY', 'RECALL_STOCK_SHORTAGE')
  )
  ELSE false END
$$;

CREATE FUNCTION public.orca_seller_dispatch_policy() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE seller uuid := nullif(current_setting('app.current_tenant', true), '')::uuid;
        result jsonb;
BEGIN
  IF public.orca_order_policy_owner() IS NOT TRUE OR seller IS NULL THEN
    RAISE EXCEPTION 'Seller Owner policy scope required' USING ERRCODE = '42501';
  END IF;
  SELECT jsonb_build_object('autoConfirm', s.auto_confirm, 'version', s.version)
    INTO result FROM public.seller_dispatch_settings s WHERE s.tenant_id = seller;
  RETURN coalesce(result, jsonb_build_object('autoConfirm', true, 'version', 1));
END $$;

CREATE FUNCTION public.orca_save_seller_dispatch_policy(expected integer, enabled boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE seller uuid := nullif(current_setting('app.current_tenant', true), '')::uuid;
        prior jsonb;
BEGIN
  IF public.orca_order_policy_owner() IS NOT TRUE OR seller IS NULL
    OR current_setting('app.orca_action', true) IS DISTINCT FROM 'order_policy.update' THEN
    RAISE EXCEPTION 'Seller Owner policy write scope required' USING ERRCODE = '42501';
  END IF;
  IF expected IS NULL OR expected < 1 OR expected >= 2147483647 OR enabled IS NULL THEN
    RAISE EXCEPTION 'Invalid dispatch policy' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(seller::text, 0));
  prior := public.orca_seller_dispatch_policy();
  IF (prior->>'version')::integer <> expected THEN RETURN NULL; END IF;
  INSERT INTO public.seller_dispatch_settings (tenant_id, auto_confirm, version, updated_at)
    VALUES (seller, enabled, expected + 1, now())
    ON CONFLICT (tenant_id) DO UPDATE SET auto_confirm = excluded.auto_confirm,
      version = excluded.version, updated_at = excluded.updated_at;
  RETURN jsonb_build_object('autoConfirm', enabled, 'version', expected + 1);
END $$;

CREATE FUNCTION public.orca_freight_markup() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE result jsonb;
BEGIN
  IF (
    (current_setting('app.actor_scope', true) = 'PLATFORM'
      AND current_setting('app.orca_action', true) IN ('tariff.read', 'tariff.update')
      AND public.orca_has_platform_role(ARRAY['ORCA_ADMIN']))
    OR (current_setting('app.actor_scope', true) = 'TENANT'
      AND current_setting('app.orca_action', true) = 'freight_quote.read'
      AND nullif(current_setting('app.api_key_id', true), '') IS NULL
      AND public.orca_has_seller_role(ARRAY['SELLER_OWNER']))
    OR (session_user = 'orca_worker_app'
      AND current_setting('app.actor_scope', true) = 'SYSTEM'
      AND current_setting('app.system_job', true) = 'dispatch_booking')
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Freight markup is outside this scope' USING ERRCODE = '42501';
  END IF;
  SELECT jsonb_build_object('markupVnd', s.markup_vnd::text, 'version', s.version)
    INTO STRICT result FROM public.freight_markup_settings s WHERE s.id = 1;
  RETURN result;
END $$;

CREATE FUNCTION public.orca_save_freight_markup(expected integer, amount text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE result jsonb;
BEGIN
  IF (
    current_setting('app.actor_scope', true) = 'PLATFORM'
    AND current_setting('app.orca_action', true) = 'tariff.update'
    AND public.orca_has_platform_role(ARRAY['ORCA_ADMIN'])
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'ORCA Admin freight markup write scope required' USING ERRCODE = '42501';
  END IF;
  IF expected IS NULL OR expected < 1 OR expected >= 2147483647
    OR amount IS NULL OR amount !~ '^(0|[1-9][0-9]{0,11})$' THEN
    RAISE EXCEPTION 'Invalid freight markup' USING ERRCODE = '22023';
  END IF;
  UPDATE public.freight_markup_settings s SET markup_vnd = amount::numeric,
    version = s.version + 1, updated_at = now()
    WHERE s.id = 1 AND s.version = expected
    RETURNING jsonb_build_object('markupVnd', s.markup_vnd::text, 'version', s.version) INTO result;
  RETURN result;
END $$;

CREATE FUNCTION public.orca_store_dispatch_offer(
  offer uuid, target_order uuid, revision integer, source text, tier text,
  markup_revision integer, terms jsonb, expiry timestamptz
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE seller uuid := nullif(current_setting('app.current_tenant', true), '')::uuid;
BEGIN
  IF (
    current_setting('app.actor_scope', true) = 'TENANT'
    AND current_setting('app.orca_action', true) = 'freight_quote.read'
    AND nullif(current_setting('app.api_key_id', true), '') IS NULL
    AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Seller Owner quote scope required' USING ERRCODE = '42501';
  END IF;
  IF expiry <= clock_timestamp() THEN RETURN false; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.orders o WHERE (o.tenant_id, o.id) = (seller, target_order)
      AND o.kind = 'SALES' AND o.dispatch_mode = 'SELLER_REVIEW'
      AND o.status = 'ALLOCATED' AND o.version = revision
      AND NOT EXISTS (SELECT 1 FROM public.seller_dispatch_options approved
        WHERE (approved.tenant_id, approved.order_id) = (seller, target_order)
          AND approved.approved_at IS NOT NULL)
  ) THEN RETURN false; END IF;
  DELETE FROM public.seller_dispatch_options expired
    WHERE (expired.tenant_id, expired.order_id) = (seller, target_order)
      AND expired.approved_at IS NULL AND expired.expires_at <= clock_timestamp();
  INSERT INTO public.seller_dispatch_options
    (id, tenant_id, order_id, order_version, source_revision, delivery_tier, markup_version, parcels, expires_at)
    VALUES (offer, seller, target_order, revision, source, tier, markup_revision, terms, expiry);
  RETURN true;
END $$;

CREATE FUNCTION public.orca_confirm_dispatch_offers(key text, selections jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE seller uuid := nullif(current_setting('app.current_tenant', true), '')::uuid;
        owner uuid := nullif(current_setting('app.seller_user', true), '')::uuid;
        previous public.seller_dispatch_confirmations;
        target public.orders;
        offer public.seller_dispatch_options;
        selection record;
        markup_revision integer;
        result jsonb := '[]';
        reason text;
BEGIN
  IF (
    current_setting('app.actor_scope', true) = 'TENANT'
    AND current_setting('app.orca_action', true) = 'orders.update'
    AND nullif(current_setting('app.api_key_id', true), '') IS NULL
    AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Seller Owner confirmation scope required' USING ERRCODE = '42501';
  END IF;
  IF key IS NULL OR length(key) NOT BETWEEN 1 AND 128
     OR jsonb_typeof(selections) IS DISTINCT FROM 'array'
     OR jsonb_array_length(selections) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Invalid dispatch confirmation request' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('dispatch-review:' || seller::text, 0));
  SELECT * INTO previous FROM public.seller_dispatch_confirmations c
    WHERE c.tenant_id = seller AND c.idempotency_key = key;
  IF FOUND THEN
    IF previous.request = selections THEN RETURN previous.response; END IF;
    RETURN NULL;
  END IF;
  SELECT version INTO STRICT markup_revision FROM public.freight_markup_settings WHERE id = 1 FOR SHARE;

  FOR selection IN SELECT * FROM jsonb_to_recordset(selections) AS x("orderId" uuid, "optionRef" uuid) LOOP
    reason := NULL;
    SELECT * INTO target FROM public.orders o
      WHERE (o.tenant_id, o.id) = (seller, selection."orderId") FOR UPDATE;
    SELECT * INTO offer FROM public.seller_dispatch_options s
      WHERE (s.tenant_id, s.order_id, s.id) = (seller, selection."orderId", selection."optionRef")
      FOR UPDATE;

    IF target.id IS NULL OR offer.id IS NULL THEN
      reason := 'NOT_FOUND';
    ELSIF offer.approved_at IS NOT NULL THEN
      reason := NULL;
    ELSIF target.dispatch_mode IS DISTINCT FROM 'SELLER_REVIEW' OR target.status <> 'ALLOCATED'
      OR target.hold_reason IS NOT NULL OR EXISTS (
        SELECT 1 FROM public.seller_dispatch_options s
        WHERE (s.tenant_id, s.order_id) = (seller, target.id) AND s.approved_at IS NOT NULL
      ) THEN
      reason := 'INVALID_STATE';
    ELSIF target.version <> offer.order_version OR offer.expires_at <= clock_timestamp()
      OR offer.markup_version <> markup_revision THEN
      reason := 'STALE_OFFER';
    ELSE
      PERFORM f.id FROM public.fulfillment_orders f
        WHERE (f.tenant_id, f.parent_order_id) = (seller, target.id) ORDER BY f.id FOR SHARE;
      IF EXISTS (
        SELECT 1 FROM (
          (SELECT f.id, f.version, f.warehouse_id FROM public.fulfillment_orders f
            WHERE (f.tenant_id, f.parent_order_id) = (seller, target.id) AND f.status <> 'CANCELLED'
           EXCEPT SELECT t."parcelRef", t."parcelVersion", t."warehouseId"
             FROM jsonb_to_recordset(offer.parcels) AS t("parcelRef" uuid, "parcelVersion" integer, "warehouseId" uuid))
          UNION ALL
          (SELECT t."parcelRef", t."parcelVersion", t."warehouseId"
             FROM jsonb_to_recordset(offer.parcels) AS t("parcelRef" uuid, "parcelVersion" integer, "warehouseId" uuid)
           EXCEPT SELECT f.id, f.version, f.warehouse_id FROM public.fulfillment_orders f
             WHERE (f.tenant_id, f.parent_order_id) = (seller, target.id) AND f.status <> 'CANCELLED')
        ) changed
      ) THEN
        reason := 'STALE_OFFER';
      ELSE
        UPDATE public.seller_dispatch_options s SET approved_at = clock_timestamp(), approved_by = owner
          WHERE s.id = offer.id;
        UPDATE public.orders o SET delivery_tier = offer.delivery_tier, version = o.version + 1, updated_at = now()
          WHERE (o.tenant_id, o.id) = (seller, target.id) AND o.delivery_tier <> offer.delivery_tier;
      END IF;
    END IF;
    result := result || (jsonb_build_object('orderId', selection."orderId",
      'state', CASE WHEN reason IS NULL THEN 'ACCEPTED' ELSE 'REJECTED' END)
      || CASE WHEN reason IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('reason', reason) END);
  END LOOP;
  INSERT INTO public.seller_dispatch_confirmations (tenant_id, idempotency_key, request, response)
    VALUES (seller, key, selections, result);
  RETURN result;
END $$;

CREATE FUNCTION public.orca_seller_parcel_sku_estimates(p_order_ids uuid[])
RETURNS TABLE(
  "fulfillmentOrderId" uuid,
  "qty" integer,
  "weightG" integer,
  "lengthCm" text,
  "widthCm" text,
  "heightCm" text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT fo.id, foi.qty, p.weight_g, p.length_cm::text, p.width_cm::text, p.height_cm::text
  FROM public.fulfillment_orders fo
  JOIN public.fulfillment_order_items foi
    ON (foi.tenant_id, foi.fulfillment_order_id) = (fo.tenant_id, fo.id)
  JOIN public.products p
    ON (p.tenant_id, p.id) = (foi.tenant_id, foi.product_id)
  WHERE current_setting('app.actor_scope', true) = 'TENANT'
    AND current_setting('app.orca_action', true) = 'orders.read'
    AND nullif(current_setting('app.api_key_id', true), '') IS NULL
    AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
    AND fo.tenant_id = nullif(current_setting('app.current_tenant', true), '')::uuid
    AND fo.parent_order_id = ANY(p_order_ids)
    AND fo.status <> 'CANCELLED'
  ORDER BY fo.id, foi.id
$$;

REVOKE ALL ON FUNCTION public.orca_capture_order_dispatch_mode(), public.orca_seller_dispatch_policy(),
  public.orca_save_seller_dispatch_policy(integer, boolean), public.orca_freight_markup(),
  public.orca_save_freight_markup(integer, text),
  public.orca_store_dispatch_offer(uuid, uuid, integer, text, text, integer, jsonb, timestamptz),
  public.orca_confirm_dispatch_offers(text, jsonb),
  public.orca_seller_parcel_sku_estimates(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.orca_freight_markup() TO orca_worker_app;
DO $$
DECLARE principal text;
BEGIN
  FOR principal IN SELECT rolname FROM pg_roles WHERE rolname IN ('app_user', 'orca_app') LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_seller_dispatch_policy(), public.orca_save_seller_dispatch_policy(integer, boolean), public.orca_freight_markup(), public.orca_save_freight_markup(integer, text), public.orca_store_dispatch_offer(uuid, uuid, integer, text, text, integer, jsonb, timestamptz), public.orca_confirm_dispatch_offers(text, jsonb), public.orca_seller_parcel_sku_estimates(uuid[]) TO %I', principal);
  END LOOP;
END $$;
COMMIT;

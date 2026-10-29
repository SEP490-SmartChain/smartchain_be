BEGIN;
SET LOCAL lock_timeout = '5s';

-- UC-71: the fixed seller policy lives in tenant_settings, never in routing rules.
CREATE FUNCTION orca_order_policy_owner() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT current_setting('app.actor_scope',true)='TENANT'
 AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND nullif(current_setting('app.api_key_id',true),'') IS NULL
 AND nullif(current_setting('app.system_job',true),'') IS NULL
 AND current_setting('app.orca_action',true) IN ('order_policy.read','order_policy.update')
 AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
$$;
CREATE FUNCTION orca_order_policy() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE seller uuid; result jsonb;
BEGIN
 IF public.orca_order_policy_owner() IS NOT TRUE THEN RAISE EXCEPTION 'Owner policy scope required' USING ERRCODE='42501'; END IF;
 seller=nullif(current_setting('app.current_tenant',true),'')::uuid;
 SELECT jsonb_build_object(
  'holdRiskyCod',coalesce(max(value) FILTER(WHERE key='HOLD_RISKY_COD'),'false')='true',
  'holdCodMinAmount',coalesce(max(value) FILTER(WHERE key='HOLD_COD_MIN_AMOUNT'),'1000000'),
  'version',coalesce(max(value) FILTER(WHERE key='ORDER_POLICY_VERSION'),'1')::integer)
 INTO result FROM public.tenant_settings WHERE tenant_id=seller AND deleted_at IS NULL
 AND key IN ('HOLD_RISKY_COD','HOLD_COD_MIN_AMOUNT','ORDER_POLICY_VERSION');
 RETURN result;
END $$;
CREATE FUNCTION orca_save_order_policy(expected integer,enabled boolean,amount text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE seller uuid; prior jsonb;
BEGIN
 IF public.orca_order_policy_owner() IS NOT TRUE OR current_setting('app.orca_action',true)<>'order_policy.update'
 THEN RAISE EXCEPTION 'Owner policy write scope required' USING ERRCODE='42501'; END IF;
 IF expected IS NULL OR expected<1 OR enabled IS NULL OR amount IS NULL OR amount!~'^[1-9][0-9]{0,11}$'
 THEN RAISE EXCEPTION 'Invalid policy' USING ERRCODE='22023'; END IF;
 seller=nullif(current_setting('app.current_tenant',true),'')::uuid;
 PERFORM pg_advisory_xact_lock(hashtextextended('order-policy:'||seller::text,0));
 prior=public.orca_order_policy();
 IF (prior->>'version')::integer<>expected THEN RETURN NULL; END IF;
 INSERT INTO public.tenant_settings(id,tenant_id,key,value,updated_at)
 VALUES(gen_random_uuid(),seller,'HOLD_RISKY_COD',enabled::text,now()),
 (gen_random_uuid(),seller,'HOLD_COD_MIN_AMOUNT',amount,now()),
 (gen_random_uuid(),seller,'ORDER_POLICY_VERSION',(expected+1)::text,now())
 ON CONFLICT(tenant_id,key) DO UPDATE SET value=excluded.value,deleted_at=NULL,updated_at=now();
 INSERT INTO public.outbox_events(id,tenant_id,owner_scope,aggregate_type,aggregate_id,type,payload,updated_at)
 VALUES(gen_random_uuid(),seller,'TENANT','seller',seller,'seller.order_policy_updated',
 jsonb_build_object('version',expected+1,'actorId',current_setting('app.seller_user',true),'holdRiskyCod',enabled,'holdCodMinAmount',amount),now());
 RETURN public.orca_order_policy();
END $$;

-- A normalizer receives only the decision for its exact persisted order. Refusal
-- evidence is the normalized carrier event code RECIPIENT_REFUSED, from this shop.
CREATE FUNCTION orca_order_requires_cod_hold(parent_ref uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE own public.orders; enabled boolean; threshold numeric;
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true)<>'SYSTEM'
 OR current_setting('app.system_job',true)<>'order_normalize' OR current_setting('app.orca_action',true)<>'orders.update'
 OR parent_ref::text IS DISTINCT FROM current_setting('app.job_id',true)
 OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL
 OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
 THEN RAISE EXCEPTION 'Scoped normalizer required' USING ERRCODE='42501'; END IF;
 SELECT * INTO own FROM public.orders WHERE id=parent_ref AND tenant_id::text=current_setting('app.current_tenant',true);
 IF own.id IS NULL OR own.kind::text<>'SALES' OR own.cod_amount<=0 THEN RETURN false; END IF;
 SELECT value='true' INTO enabled FROM public.tenant_settings WHERE tenant_id=own.tenant_id AND key='HOLD_RISKY_COD' AND deleted_at IS NULL;
 IF enabled IS NOT TRUE THEN RETURN false; END IF;
 SELECT value::numeric INTO threshold FROM public.tenant_settings WHERE tenant_id=own.tenant_id AND key='HOLD_COD_MIN_AMOUNT' AND deleted_at IS NULL AND value~'^[1-9][0-9]{0,11}$';
 RETURN own.cod_amount>=coalesce(threshold,1000000) OR EXISTS(
  SELECT 1 FROM public.orders previous JOIN public.fulfillment_orders f ON f.parent_order_id=previous.id AND f.tenant_id=previous.tenant_id
  JOIN public.shipments s ON s.fulfillment_order_id=f.id AND s.tenant_id=previous.tenant_id
  JOIN public.tracking_events e ON e.shipment_id=s.id AND e.tenant_id=previous.tenant_id
  WHERE previous.tenant_id=own.tenant_id AND previous.id<>own.id AND previous.recipient_phone=own.recipient_phone
   AND e.event_code='RECIPIENT_REFUSED' AND e.event_time<=now());
END $$;
REVOKE ALL ON FUNCTION orca_order_policy_owner(),orca_order_policy(),orca_save_order_policy(integer,boolean,text),orca_order_requires_cod_hold(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_order_policy_owner(),orca_order_policy(),orca_save_order_policy(integer,boolean,text) TO app_user;
GRANT EXECUTE ON FUNCTION orca_order_requires_cod_hold(uuid) TO orca_worker_app;
DO $$ DECLARE expression text; BEGIN
 SELECT pg_get_expr(polwithcheck,polrelid) INTO expression FROM pg_policy
 WHERE polrelid='public.outbox_events'::regclass AND polname='order_ingest_outbox_guard';
 IF expression IS NULL OR strpos(expression,'order.validation_failed')=0 THEN RAISE EXCEPTION 'Normalizer event guard missing'; END IF;
 EXECUTE 'ALTER POLICY order_ingest_outbox_guard ON public.outbox_events WITH CHECK ('||replace(expression,'''order.validation_failed''::text','''order.validation_failed''::text, ''order.on_hold''::text')||')';
END $$;
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.in_app_notifications (
  id uuid PRIMARY KEY,
  dedup_key text NOT NULL CHECK (length(dedup_key) BETWEEN 1 AND 320),
  topic text NOT NULL CHECK (length(topic) BETWEEN 1 AND 120),
  category text NOT NULL CHECK (category IN ('INBOUND', 'OUTBOUND', 'SHIPMENT', 'INVENTORY', 'ORDER', 'COMMERCIAL', 'FINANCE', 'CLAIM', 'SYSTEM')),
  severity text NOT NULL CHECK (severity IN ('INFO', 'SUCCESS', 'WARNING', 'CRITICAL')),
  actor_scope text NOT NULL CHECK (actor_scope IN ('TENANT', 'PLATFORM')),
  tenant_id uuid REFERENCES public.tenants(id) ON DELETE CASCADE ON UPDATE RESTRICT,
  warehouse_id uuid REFERENCES public.warehouses(id) ON DELETE CASCADE ON UPDATE RESTRICT,
  target_role text CHECK (
    target_role IS NULL OR target_role IN (
      'ORCA_ADMIN',
      'OPS_DISPATCHER',
      'WAREHOUSE_MANAGER',
      'WAREHOUSE_STAFF',
      'ORCA_ACCOUNTANT',
      'SELLER_OWNER',
      'SELLER_STAFF'
    )
  ),
  recipient_user_id uuid,
  title_key text NOT NULL CHECK (length(title_key) BETWEEN 1 AND 160),
  body_key text NOT NULL CHECK (length(body_key) BETWEEN 1 AND 160),
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  target_path text NOT NULL CHECK (target_path LIKE '/%' AND length(target_path) <= 400),
  resource_type text NOT NULL CHECK (length(resource_type) BETWEEN 1 AND 80),
  resource_id text,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  CHECK (
    (actor_scope = 'TENANT' AND tenant_id IS NOT NULL AND warehouse_id IS NULL)
    OR (actor_scope = 'PLATFORM' AND tenant_id IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS in_app_notifications_dedup_key_key
  ON public.in_app_notifications (dedup_key);
CREATE INDEX IF NOT EXISTS in_app_notifications_tenant_idx
  ON public.in_app_notifications (actor_scope, tenant_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS in_app_notifications_warehouse_role_idx
  ON public.in_app_notifications (actor_scope, warehouse_id, target_role, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS in_app_notifications_recipient_idx
  ON public.in_app_notifications (recipient_user_id, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS public.in_app_notification_reads (
  notification_id uuid NOT NULL REFERENCES public.in_app_notifications(id) ON DELETE CASCADE ON UPDATE RESTRICT,
  user_id uuid NOT NULL,
  read_at timestamptz(6) NOT NULL DEFAULT now(),
  PRIMARY KEY (notification_id, user_id)
);

CREATE INDEX IF NOT EXISTS in_app_notification_reads_user_idx
  ON public.in_app_notification_reads (user_id, read_at DESC);

-- Visibility helper for RLS on in_app_notifications & in_app_notification_reads.
CREATE OR REPLACE FUNCTION public.orca_in_app_notification_visible(
  notif_actor_scope text,
  notif_tenant_id uuid,
  notif_warehouse_id uuid,
  notif_target_role text,
  notif_recipient_user_id uuid
) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT CASE
    WHEN current_setting('app.actor_scope', true) = 'SYSTEM'
      AND current_user = 'orca_worker_app'
      AND current_setting('app.system_job', true) IN ('outbox_realtime_relay', 'commercial_activation', 'commercial_signnow')
      THEN true
    WHEN current_setting('app.actor_scope', true) = 'TENANT'
      AND notif_actor_scope = 'TENANT'
      AND nullif(current_setting('app.platform_user', true), '') IS NULL
      AND notif_tenant_id = nullif(current_setting('app.current_tenant', true), '')::uuid
      AND (
        notif_recipient_user_id IS NULL
        OR notif_recipient_user_id = nullif(current_setting('app.seller_user', true), '')::uuid
      )
      AND (
        notif_target_role IS NULL
        OR public.orca_has_seller_role(ARRAY[notif_target_role])
      )
      THEN true
    WHEN current_setting('app.actor_scope', true) = 'PLATFORM'
      AND notif_actor_scope = 'PLATFORM'
      AND nullif(current_setting('app.seller_user', true), '') IS NULL
      AND (
        notif_recipient_user_id IS NULL
        OR notif_recipient_user_id = nullif(current_setting('app.platform_user', true), '')::uuid
      )
      AND (
        notif_target_role IS NULL
        OR public.orca_has_platform_role(ARRAY[notif_target_role])
      )
      AND (
        notif_warehouse_id IS NULL
        OR EXISTS (
          SELECT 1
          FROM public.platform_user_warehouses w
          WHERE w.platform_user_id = nullif(current_setting('app.platform_user', true), '')::uuid
            AND w.warehouse_id = notif_warehouse_id
            AND w.revoked_at IS NULL
        )
      )
      THEN true
    ELSE false
  END;
$$;

ALTER TABLE public.in_app_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.in_app_notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY orca_in_app_notifications_select ON public.in_app_notifications
  FOR SELECT USING (
    public.orca_in_app_notification_visible(actor_scope, tenant_id, warehouse_id, target_role, recipient_user_id)
  );
CREATE POLICY orca_in_app_notifications_insert ON public.in_app_notifications
  FOR INSERT WITH CHECK (
    current_setting('app.actor_scope', true) = 'SYSTEM'
    AND current_user = 'orca_worker_app'
    AND current_setting('app.orca_action', true) = 'in_app_notification.create'
  );
CREATE POLICY orca_in_app_notifications_no_delete ON public.in_app_notifications
  AS RESTRICTIVE FOR DELETE USING (false);

ALTER TABLE public.in_app_notification_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.in_app_notification_reads FORCE ROW LEVEL SECURITY;
CREATE POLICY orca_in_app_notification_reads_select ON public.in_app_notification_reads
  FOR SELECT USING (
    user_id = coalesce(
      nullif(current_setting('app.seller_user', true), '')::uuid,
      nullif(current_setting('app.platform_user', true), '')::uuid
    )
  );
CREATE POLICY orca_in_app_notification_reads_insert ON public.in_app_notification_reads
  FOR INSERT WITH CHECK (
    current_setting('app.orca_action', true) = 'in_app_notification.update'
    AND user_id = coalesce(
      nullif(current_setting('app.seller_user', true), '')::uuid,
      nullif(current_setting('app.platform_user', true), '')::uuid
    )
    AND EXISTS (
      SELECT 1 FROM public.in_app_notifications n
      WHERE n.id = notification_id
        AND public.orca_in_app_notification_visible(n.actor_scope, n.tenant_id, n.warehouse_id, n.target_role, n.recipient_user_id)
    )
  );
CREATE POLICY orca_in_app_notification_reads_update ON public.in_app_notification_reads
  FOR UPDATE USING (
    current_setting('app.orca_action', true) = 'in_app_notification.update'
    AND user_id = coalesce(
      nullif(current_setting('app.seller_user', true), '')::uuid,
      nullif(current_setting('app.platform_user', true), '')::uuid
    )
  ) WITH CHECK (
    current_setting('app.orca_action', true) = 'in_app_notification.update'
    AND user_id = coalesce(
      nullif(current_setting('app.seller_user', true), '')::uuid,
      nullif(current_setting('app.platform_user', true), '')::uuid
    )
  );

-- Narrow SECURITY DEFINER emitter so both API actors/webhooks and worker relays can insert idempotently.
CREATE OR REPLACE FUNCTION public.orca_record_in_app_notification(
  p_id uuid,
  p_dedup_key text,
  p_topic text,
  p_category text,
  p_severity text,
  p_actor_scope text,
  p_tenant_id uuid,
  p_warehouse_id uuid,
  p_target_role text,
  p_recipient_user_id uuid,
  p_title_key text,
  p_body_key text,
  p_params jsonb,
  p_target_path text,
  p_resource_type text,
  p_resource_id text,
  p_created_at timestamptz
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE existing_id uuid;
BEGIN
  IF session_user NOT IN ('app_user', 'orca_app', 'orca_worker_app') THEN
    RAISE EXCEPTION 'Unauthorized notification emitter role' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.in_app_notifications (
    id, dedup_key, topic, category, severity, actor_scope,
    tenant_id, warehouse_id, target_role, recipient_user_id,
    title_key, body_key, params, target_path, resource_type, resource_id, created_at
  ) VALUES (
    p_id, p_dedup_key, p_topic, p_category, p_severity, p_actor_scope,
    p_tenant_id, p_warehouse_id, p_target_role, p_recipient_user_id,
    p_title_key, p_body_key, coalesce(p_params, '{}'::jsonb), p_target_path, p_resource_type, p_resource_id, coalesce(p_created_at, now())
  )
  ON CONFLICT (dedup_key) DO NOTHING;

  SELECT id INTO existing_id FROM public.in_app_notifications WHERE dedup_key = p_dedup_key;
  RETURN existing_id;
END;
$$;
REVOKE ALL ON FUNCTION public.orca_record_in_app_notification(uuid,text,text,text,text,text,uuid,uuid,text,uuid,text,text,jsonb,text,text,text,timestamptz) FROM PUBLIC;

-- Read-only SePay context lookup after POSTED so API can immediately push realtime notification to the seller.
CREATE OR REPLACE FUNCTION public.orca_sepay_posted_context(p_notification_id uuid)
RETURNS TABLE ("tenantId" uuid, "invoiceId" uuid, "receiptId" uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT pt.tenant_id, po.invoice_id, pt.id
  FROM public.payment_notifications pn
  JOIN public.payment_transactions pt
    ON pt.id = pn.payment_transaction_id
  LEFT JOIN public.payment_allocations pa
    ON pa.payment_transaction_id = pt.id AND pa.tenant_id = pt.tenant_id
  LEFT JOIN public.payment_obligations po
    ON po.id = pa.payment_obligation_id AND po.tenant_id = pt.tenant_id
  WHERE pn.id = p_notification_id
    AND pn.processing_state = 'PROCESSED'
    AND session_user IN ('app_user', 'orca_app')
    AND current_setting('app.actor_scope', true) = 'SEPAY_WEBHOOK'
    AND current_setting('app.orca_action', true) = 'sepay_webhook.create'
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.orca_sepay_posted_context(uuid) FROM PUBLIC;

-- Extend orca_system_job_allowed to authorize outbox_realtime_relay cleanly.
DO $$
DECLARE definition text;
BEGIN
  IF to_regprocedure('public.orca_system_job_allowed_before_realtime_notifications(text,text,text)') IS NULL THEN
    SELECT pg_get_functiondef('public.orca_system_job_allowed(text,text,text)'::regprocedure) INTO definition;
    definition := replace(
      definition,
      'CREATE FUNCTION public.orca_system_job_allowed(',
      'CREATE FUNCTION public.orca_system_job_allowed_before_realtime_notifications('
    );
    definition := replace(
      definition,
      'CREATE OR REPLACE FUNCTION public.orca_system_job_allowed(',
      'CREATE OR REPLACE FUNCTION public.orca_system_job_allowed_before_realtime_notifications('
    );
    EXECUTE definition;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.orca_system_job_allowed(job text, resource text, operation text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT (
    job = 'outbox_realtime_relay'
    AND (
      (resource = 'outbox' AND operation = 'read')
      OR (resource = 'in_app_notification' AND operation IN ('read', 'create'))
    )
  ) OR (
    job IN ('commercial_activation', 'commercial_signnow')
    AND resource = 'in_app_notification'
    AND operation IN ('read', 'create')
  ) OR public.orca_system_job_allowed_before_realtime_notifications(job, resource, operation);
$$;

DO $$ DECLARE r text; BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('app_user', 'orca_app', 'orca_worker_app') LOOP
    EXECUTE format('GRANT SELECT ON public.in_app_notifications TO %I', r);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON public.in_app_notification_reads TO %I', r);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_in_app_notification_visible(text,uuid,uuid,text,uuid) TO %I', r);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_record_in_app_notification(uuid,text,text,text,text,text,uuid,uuid,text,uuid,text,text,jsonb,text,text,text,timestamptz) TO %I', r);
  END LOOP;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('app_user', 'orca_app') LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_sepay_posted_context(uuid) TO %I', r);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'orca_worker_app') THEN
    GRANT INSERT ON public.in_app_notifications TO orca_worker_app;
  END IF;
END $$;

COMMIT;

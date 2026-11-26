BEGIN;
SET LOCAL lock_timeout = '3s';

DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'orca_asn_notice_directory') THEN
    CREATE ROLE orca_asn_notice_directory NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS;
  ELSIF EXISTS (SELECT FROM pg_roles WHERE rolname = 'orca_asn_notice_directory'
    AND (rolcanlogin OR rolinherit OR rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'Unsafe ASN notification directory role';
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO orca_asn_notice_directory;
GRANT SELECT (id, tenant_id, status, created_at) ON receipt_notifications TO orca_asn_notice_directory;
GRANT SELECT (id, tenant_id, status, deleted_at) ON users TO orca_asn_notice_directory;
GRANT SELECT (user_id, tenant_id, role_id) ON user_roles TO orca_asn_notice_directory;
GRANT SELECT (id, code, deleted_at) ON roles TO orca_asn_notice_directory;
GRANT SELECT (id, status, deleted_at) ON tenants TO orca_asn_notice_directory;

CREATE FUNCTION public.orca_asn_notice_directory_context() RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, public AS $$
  SELECT current_user = 'orca_asn_notice_directory'
    AND session_user IN ('orca_app', 'app_user')
    AND current_setting('app.actor_scope', true) = 'SYSTEM'
    AND current_setting('app.system_job', true) = 'asn_receipt_notice_directory'
    AND current_setting('app.orca_action', true) = 'asn_notification.read'
    AND nullif(current_setting('app.current_tenant', true), '') IS NULL
    AND nullif(current_setting('app.seller_user', true), '') IS NULL
    AND nullif(current_setting('app.platform_user', true), '') IS NULL;
$$;

CREATE POLICY asn_notice_directory ON receipt_notifications FOR SELECT TO orca_asn_notice_directory
  USING (status = 'PENDING' AND public.orca_asn_notice_directory_context());
ALTER POLICY orca_read_guard ON receipt_notifications
  USING (public.orca_asn_notification_owner(tenant_id)
    OR (status = 'PENDING' AND public.orca_asn_notice_directory_context()));
CREATE POLICY asn_notice_directory ON users FOR SELECT TO orca_asn_notice_directory
  USING (status = 'ACTIVE' AND deleted_at IS NULL AND public.orca_asn_notice_directory_context());
CREATE POLICY asn_notice_directory ON user_roles FOR SELECT TO orca_asn_notice_directory
  USING (public.orca_asn_notice_directory_context());
CREATE POLICY asn_notice_directory ON tenants FOR SELECT TO orca_asn_notice_directory
  USING (status IN ('ACTIVE', 'SUSPENDED') AND deleted_at IS NULL AND public.orca_asn_notice_directory_context());

CREATE FUNCTION public.orca_asn_receipt_notice_candidates(
  eligible_from timestamptz, allowed_seller uuid, after_created_at timestamptz, after_id uuid
)
RETURNS TABLE (id uuid, "createdAt" text, "tenantId" uuid, "sellerUserId" uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT n.id, to_char(n.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    n.tenant_id, owner.id
  FROM public.receipt_notifications AS n
  JOIN public.tenants AS t ON t.id = n.tenant_id
  JOIN LATERAL (
    SELECT u.id
    FROM public.users AS u
    JOIN public.user_roles AS g ON (g.tenant_id, g.user_id) = (u.tenant_id, u.id)
    JOIN public.roles AS r ON r.id = g.role_id
    WHERE u.tenant_id = n.tenant_id AND u.status = 'ACTIVE' AND u.deleted_at IS NULL
      AND r.code = 'SELLER_OWNER' AND r.deleted_at IS NULL
    ORDER BY u.id
    LIMIT 1
  ) AS owner ON true
  WHERE public.orca_asn_notice_directory_context()
    AND t.status IN ('ACTIVE', 'SUSPENDED') AND t.deleted_at IS NULL
    AND n.status = 'PENDING' AND n.created_at >= eligible_from
    AND (allowed_seller IS NULL OR n.tenant_id = allowed_seller)
    AND (after_created_at IS NULL OR (n.created_at, n.id) > (after_created_at, after_id))
  ORDER BY n.created_at, n.id
  LIMIT 21;
$$;
ALTER FUNCTION public.orca_asn_receipt_notice_candidates(timestamptz, uuid, timestamptz, uuid)
  OWNER TO orca_asn_notice_directory;
REVOKE ALL ON FUNCTION public.orca_asn_receipt_notice_candidates(timestamptz, uuid, timestamptz, uuid) FROM PUBLIC;
DO $$ DECLARE login_role text; BEGIN
  FOR login_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('orca_app', 'app_user') LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_asn_receipt_notice_candidates(timestamptz, uuid, timestamptz, uuid) TO %I', login_role);
  END LOOP;
END $$;
COMMIT;

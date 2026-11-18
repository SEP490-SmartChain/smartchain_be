BEGIN;
SET LOCAL lock_timeout = '3s';

-- The callable directory has its own read-only role and stays subject to RLS.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'orca_seller_notice_directory') THEN
    CREATE ROLE orca_seller_notice_directory NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS;
  ELSIF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'orca_seller_notice_directory'
    AND (rolcanlogin OR rolinherit OR rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'Unsafe seller notification directory role';
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO orca_seller_notice_directory;
GRANT SELECT (id, tenant_id, status, deleted_at) ON users TO orca_seller_notice_directory;
GRANT SELECT (user_id, tenant_id, role_id) ON user_roles TO orca_seller_notice_directory;
GRANT SELECT (id, code, deleted_at) ON roles TO orca_seller_notice_directory;
GRANT SELECT (id, status, deleted_at) ON tenants TO orca_seller_notice_directory;

CREATE POLICY seller_notice_owner_directory ON users FOR SELECT TO orca_seller_notice_directory
  USING (status = 'ACTIVE' AND deleted_at IS NULL);
CREATE POLICY seller_notice_owner_directory ON user_roles FOR SELECT TO orca_seller_notice_directory
  USING (true);
CREATE POLICY seller_notice_owner_directory ON tenants FOR SELECT TO orca_seller_notice_directory
  USING (status = 'ACTIVE' AND deleted_at IS NULL);

CREATE FUNCTION orca_seller_notice_owners(after_seller uuid, allowed_seller uuid)
RETURNS TABLE ("tenantId" uuid, "sellerUserId" uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT DISTINCT ON (u.tenant_id) u.tenant_id, u.id
  FROM public.users u
  JOIN public.tenants t ON t.id = u.tenant_id
  JOIN public.user_roles g ON (g.tenant_id, g.user_id) = (u.tenant_id, u.id)
  JOIN public.roles r ON r.id = g.role_id
  WHERE session_user IN ('orca_app', 'app_user')
    AND current_setting('app.actor_scope', true) = 'SYSTEM'
    AND current_setting('app.system_job', true) = 'seller_notice_directory'
    AND current_setting('app.orca_action', true) = 'seller_notification.read'
    AND nullif(current_setting('app.current_tenant', true), '') IS NULL
    AND nullif(current_setting('app.seller_user', true), '') IS NULL
    AND nullif(current_setting('app.platform_user', true), '') IS NULL
    AND t.status = 'ACTIVE' AND t.deleted_at IS NULL
    AND u.status = 'ACTIVE' AND u.deleted_at IS NULL
    AND r.code = 'SELLER_OWNER' AND r.deleted_at IS NULL
    AND (after_seller IS NULL OR u.tenant_id > after_seller)
    AND (allowed_seller IS NULL OR u.tenant_id = allowed_seller)
  ORDER BY u.tenant_id, u.id
  LIMIT 11;
$$;
ALTER FUNCTION orca_seller_notice_owners(uuid, uuid) OWNER TO orca_seller_notice_directory;
REVOKE ALL ON FUNCTION orca_seller_notice_owners(uuid, uuid) FROM PUBLIC;
DO $$ DECLARE login_role text; BEGIN
  FOR login_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('orca_app', 'app_user') LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_seller_notice_owners(uuid, uuid) TO %I', login_role);
  END LOOP;
END $$;
COMMIT;

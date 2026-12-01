BEGIN;
SET LOCAL lock_timeout = '5s';

-- Cap transient dispatch outbox retries at 60s instead of 5 minutes so temporary
-- carrier/relay blips recover quickly, while keeping the 5-minute ceiling for
-- human-gated holds (seller review / return authorization) so PACKED_REVIEW_LIFETIME_MS
-- (6 minutes) continues to outlive the seller-review defer interval.
CREATE OR REPLACE FUNCTION public.orca_dispatch_defer_event(event_id uuid, reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  max_delay_secs integer := CASE
    WHEN reason IN ('DISPATCH.SELLER_REVIEW_REQUIRED', 'DISPATCH.AUTHORIZED_RETURN_REQUIRED') THEN 300
    ELSE 60
  END;
BEGIN
  IF session_user <> 'orca_worker_app' OR current_setting('app.actor_scope', true) IS DISTINCT FROM 'SYSTEM'
    OR current_setting('app.system_job', true) IS DISTINCT FROM 'dispatch_booking'
    OR current_setting('app.orca_action', true) IS DISTINCT FROM 'outbox.read'
    OR nullif(current_setting('app.job_id', true), '') IS NOT NULL
    OR nullif(current_setting('app.current_tenant', true), '') IS NOT NULL
    OR nullif(current_setting('app.seller_user', true), '') IS NOT NULL
    OR nullif(current_setting('app.platform_user', true), '') IS NOT NULL
    OR reason IS NULL OR reason !~ '^[A-Z0-9_.]{1,100}$' THEN
    RAISE EXCEPTION 'Invalid event recovery context' USING ERRCODE = '42501';
  END IF;
  UPDATE public.outbox_events
  SET attempts = least(attempts + 1, 1000000),
      last_error = reason,
      available_at = now() + make_interval(
        secs => round(
          least(
            max_delay_secs::numeric,
            greatest(
              1::numeric,
              (
                least(max_delay_secs::double precision, 5 * power(2, least(attempts, 6)))
                * (0.85 + random() * 0.30)
              )::numeric
            )
          ),
          3
        )::double precision
      ),
      updated_at = now()
  WHERE id = event_id
    AND owner_scope = 'TENANT'
    AND tenant_id IS NOT NULL
    AND type IN ('package.packed', 'return.reverse_requested')
    AND status = 'PENDING';
END $$;

REVOKE ALL ON FUNCTION public.orca_dispatch_defer_event(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.orca_dispatch_defer_event(uuid, text) TO orca_worker_app;

COMMIT;

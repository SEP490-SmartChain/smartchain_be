\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '90s';

CREATE TEMP TABLE retained_tables (name text PRIMARY KEY) ON COMMIT DROP;
INSERT INTO retained_tables VALUES
  ('_prisma_migrations'), ('platform_users'), ('platform_user_roles'),
  ('roles'), ('permissions'), ('role_permissions'),
  ('subscription_plans'), ('service_plan_versions'), ('commercial_agreements'),
  ('service_tariff_versions'), ('service_tariff_lines'),
  ('seller_freight_tariff_versions'), ('seller_freight_tariff_lines');

DO $reset$
DECLARE
  tables_to_lock text;
  found_retained integer;
BEGIN
  IF current_database() <> 'orcaaxis' OR current_user <> 'orcaaxis' THEN
    RAISE EXCEPTION 'Unexpected source database or database role';
  END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_tables WHERE schemaname = 'public') <> 180 THEN
    RAISE EXCEPTION 'Production catalog changed since inventory';
  END IF;
  IF EXISTS (
    SELECT FROM pg_catalog.pg_tables
    WHERE schemaname NOT IN ('public', 'pg_catalog', 'information_schema')
      AND schemaname NOT LIKE 'pg_temp_%'
  ) THEN
    RAISE EXCEPTION 'Unexpected application tables outside public';
  END IF;

  SELECT string_agg(format('%I.%I', schemaname, tablename), ', ' ORDER BY tablename)
  INTO STRICT tables_to_lock
  FROM pg_catalog.pg_tables WHERE schemaname = 'public';
  EXECUTE 'LOCK TABLE ' || tables_to_lock || ' IN ACCESS EXCLUSIVE MODE';

  SELECT count(*) INTO found_retained
  FROM pg_catalog.pg_tables t JOIN retained_tables r ON r.name = t.tablename
  WHERE t.schemaname = 'public';
  IF found_retained <> (SELECT count(*) FROM retained_tables) THEN
    RAISE EXCEPTION 'Retained tables missing';
  END IF;
  IF (SELECT count(*) FROM public.platform_users) <> 6 THEN
    RAISE EXCEPTION 'Expected exactly six system users';
  END IF;
END;
$reset$;

CREATE TEMP TABLE kept_rate_cards ON COMMIT DROP AS
SELECT * FROM public.carrier_rate_cards WHERE tenant_id IS NULL;
CREATE TEMP TABLE kept_carrier_services ON COMMIT DROP AS
SELECT * FROM public.carrier_services WHERE id IN (SELECT service_id FROM kept_rate_cards);
CREATE TEMP TABLE kept_carriers ON COMMIT DROP AS
SELECT * FROM public.carriers
WHERE id IN (SELECT carrier_id FROM kept_rate_cards UNION SELECT carrier_id FROM kept_carrier_services);

CREATE TEMP TABLE retained_hashes (name text PRIMARY KEY, digest text) ON COMMIT DROP;
DO $reset$
DECLARE
  entry record;
  digest_sql text;
  previous_digest text;
  current_digest text;
  reset_tables text;
  has_rows boolean;
BEGIN
  IF (SELECT count(*) FROM kept_rate_cards) <> 5
     OR (SELECT count(*) FROM kept_carrier_services) <> 1
     OR (SELECT count(*) FROM kept_carriers) <> 1 THEN
    RAISE EXCEPTION 'Common carrier pricing inventory changed';
  END IF;

  digest_sql := 'SELECT encode(sha256(convert_to(coalesce(string_agg(row_data, chr(10) ORDER BY row_data COLLATE "C"), ''''), ''UTF8'')), ''hex'') FROM (SELECT to_jsonb(t)::text AS row_data FROM public.%I t) entries';
  FOR entry IN SELECT name FROM retained_tables ORDER BY name LOOP
    EXECUTE format(digest_sql, entry.name) INTO previous_digest;
    INSERT INTO retained_hashes VALUES (entry.name, previous_digest);
  END LOOP;

  SELECT string_agg(format('%I.%I', schemaname, tablename), ', ' ORDER BY tablename)
  INTO STRICT reset_tables
  FROM pg_catalog.pg_tables WHERE schemaname = 'public'
    AND tablename NOT IN (SELECT name FROM retained_tables);
  EXECUTE 'TRUNCATE TABLE ' || reset_tables || ' CONTINUE IDENTITY RESTRICT';

  INSERT INTO public.carriers SELECT * FROM kept_carriers;
  INSERT INTO public.carrier_services SELECT * FROM kept_carrier_services;
  INSERT INTO public.carrier_rate_cards SELECT * FROM kept_rate_cards;

  FOR entry IN SELECT name, digest FROM retained_hashes ORDER BY name LOOP
    EXECUTE format(digest_sql, entry.name) INTO current_digest;
    IF current_digest IS DISTINCT FROM entry.digest THEN
      RAISE EXCEPTION 'Retained data changed: %', entry.name;
    END IF;
  END LOOP;

  IF EXISTS (SELECT * FROM public.carriers EXCEPT ALL SELECT * FROM kept_carriers)
     OR EXISTS (SELECT * FROM kept_carriers EXCEPT ALL SELECT * FROM public.carriers)
     OR EXISTS (SELECT * FROM public.carrier_services EXCEPT ALL SELECT * FROM kept_carrier_services)
     OR EXISTS (SELECT * FROM kept_carrier_services EXCEPT ALL SELECT * FROM public.carrier_services)
     OR EXISTS (SELECT * FROM public.carrier_rate_cards EXCEPT ALL SELECT * FROM kept_rate_cards)
     OR EXISTS (SELECT * FROM kept_rate_cards EXCEPT ALL SELECT * FROM public.carrier_rate_cards) THEN
    RAISE EXCEPTION 'Common carrier pricing changed during reset';
  END IF;

  FOR entry IN SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname = 'public'
    AND tablename NOT IN (SELECT name FROM retained_tables)
    AND tablename NOT IN ('carriers', 'carrier_services', 'carrier_rate_cards')
    ORDER BY tablename LOOP
    EXECUTE format('SELECT EXISTS (SELECT FROM public.%I)', entry.tablename) INTO has_rows;
    IF has_rows THEN RAISE EXCEPTION 'Table should be empty: %', entry.tablename; END IF;
  END LOOP;
  RAISE NOTICE 'Verified 13 retained tables, 5 common carrier prices and 164 empty tables';
END;
$reset$;

SELECT 'system_users', count(*) FROM public.platform_users
UNION ALL SELECT 'system_role_assignments', count(*) FROM public.platform_user_roles
UNION ALL SELECT 'plans', count(*) FROM public.subscription_plans
UNION ALL SELECT 'plan_versions', count(*) FROM public.service_plan_versions
UNION ALL SELECT 'shared_carrier_prices', count(*) FROM public.carrier_rate_cards
UNION ALL SELECT 'sellers', count(*) FROM public.users
UNION ALL SELECT 'tenants', count(*) FROM public.tenants
UNION ALL SELECT 'warehouses', count(*) FROM public.warehouses
UNION ALL SELECT 'contracts', count(*) FROM public.seller_contracts
UNION ALL SELECT 'payments', count(*) FROM public.payment_transactions;
COMMIT;

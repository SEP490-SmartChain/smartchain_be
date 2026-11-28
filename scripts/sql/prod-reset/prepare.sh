#!/usr/bin/env bash
set -euo pipefail

source_db=orcaaxis
target_db="${2:-orcaaxis_reset_target_20261127}"
postgres_container=orcaaxis-postgres

if [[ ! "$target_db" =~ ^orcaaxis_reset_target_[0-9]{8}(_[0-9]+)?$ ]]; then
  echo 'Unexpected target database name.' >&2
  exit 1
fi

postgres() {
  docker exec -i -u postgres "$postgres_container" "$@"
}

query() {
  local db="$1" sql="$2"
  postgres psql -XqAt -v ON_ERROR_STOP=1 -U orcaaxis -d "$db" -c "$sql"
}

kept_tables=(
  _prisma_migrations platform_users platform_user_roles roles permissions role_permissions
  subscription_plans service_plan_versions service_tariff_versions service_tariff_lines
  seller_freight_tariff_versions seller_freight_tariff_lines commercial_agreements
  carriers carrier_services carrier_rate_cards
)

source_filter() {
  case "$1" in
    carriers)
      echo 'WHERE id IN (SELECT carrier_id FROM public.carrier_rate_cards WHERE tenant_id IS NULL UNION SELECT carrier_id FROM public.carrier_services WHERE id IN (SELECT service_id FROM public.carrier_rate_cards WHERE tenant_id IS NULL))'
      ;;
    carrier_services)
      echo 'WHERE id IN (SELECT service_id FROM public.carrier_rate_cards WHERE tenant_id IS NULL)'
      ;;
    carrier_rate_cards)
      echo 'WHERE tenant_id IS NULL'
      ;;
  esac
}

schema_digest() {
  postgres pg_dump -U orcaaxis --schema-only --quote-all-identifiers -d "$1" \
    | sed -E '/^\\(un)?restrict /d' \
    | sha256sum | cut -d ' ' -f 1
}

verify() {
  if [[ $(query "$source_db" 'SELECT count(*) FROM public.platform_users') != 6 ]]; then
    echo 'Source system account count differs from the approved six.' >&2
    exit 1
  fi
  local source_schema target_schema
  source_schema=$(schema_digest "$source_db")
  target_schema=$(schema_digest "$target_db")
  if [[ "$source_schema" != "$target_schema" ]]; then
    echo 'Source and target schema differ.' >&2
    exit 1
  fi

  local table source_value target_value digest_sql tables_sql
  for table in "${kept_tables[@]}"; do
    digest_sql="SELECT count(*) || ':' || encode(sha256(convert_to(coalesce(string_agg(to_jsonb(r)::text, E'\\n' ORDER BY (to_jsonb(r)::text) COLLATE \"C\"), ''), 'UTF8')), 'hex') FROM public.$table r"
    source_value=$(query "$source_db" "$digest_sql $(source_filter "$table")")
    target_value=$(query "$target_db" "$digest_sql")
    if [[ "$source_value" != "$target_value" ]]; then
      echo "Kept table differs: $table" >&2
      exit 1
    fi
    printf 'Verified %s rows=%s\n' "$table" "${target_value%%:*}"
  done

  tables_sql=$(printf ",'%s'" "${kept_tables[@]}")
  local unexpected
  unexpected=$(postgres psql -XqAt -v ON_ERROR_STOP=1 -U orcaaxis -d "$target_db" <<SQL
SELECT format('SELECT %L FROM %I.%I LIMIT 1', tablename, 'public', tablename)
FROM pg_tables WHERE schemaname='public' AND tablename NOT IN (${tables_sql:1}) ORDER BY 1
\gexec
SQL
)
  if [[ -n "$unexpected" ]]; then
    printf 'Unexpected data in target tables:\n%s\n' "$unexpected" >&2
    exit 1
  fi
  printf 'Verified empty non-retained tables=%s\n' "$(query "$target_db" "SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tablename NOT IN (${tables_sql:1})")"
}

prepare() {
  if [[ $(query postgres "SELECT count(*) FROM pg_database WHERE datname='$target_db'") != 0 ]]; then
    echo 'Target already exists. Choose another empty destination.' >&2
    exit 1
  fi
  if [[ $(query "$source_db" 'SELECT count(*) FROM public.platform_users') != 6 ]]; then
    echo 'Source system account count differs from the approved six.' >&2
    exit 1
  fi

  local locale
  locale=$(query postgres "SELECT pg_encoding_to_char(encoding) || ':' || datcollate || ':' || datctype FROM pg_database WHERE datname='$source_db'")
  if [[ "$locale" != 'UTF8:C:C.UTF-8' ]]; then
    echo 'Unexpected source encoding or locale.' >&2
    exit 1
  fi

  local archive
  archive=$(mktemp /dev/shm/orca-schema.XXXXXX)
  trap "rm -f -- '$archive'" EXIT
  postgres pg_dump -U orcaaxis --format=custom --schema-only -d "$source_db" > "$archive"
  query postgres "CREATE DATABASE \"$target_db\" WITH OWNER orcaaxis TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C.UTF-8'"
  query postgres "GRANT CONNECT ON DATABASE \"$target_db\" TO app_user, orca_worker_app"
  postgres pg_restore -U orcaaxis --exit-on-error --section=pre-data -d "$target_db" < "$archive"

  local table columns
  for table in "${kept_tables[@]}"; do
    columns=$(query "$source_db" "SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) FROM pg_attribute WHERE attrelid=to_regclass('public.$table') AND attnum>0 AND NOT attisdropped AND attgenerated=''")
    [[ -n "$columns" ]] || exit 1
    query "$source_db" "COPY (SELECT $columns FROM public.$table $(source_filter "$table")) TO STDOUT (FORMAT binary)" \
      | query "$target_db" "COPY public.$table ($columns) FROM STDIN (FORMAT binary)"
  done
  postgres pg_restore -U orcaaxis --exit-on-error --section=post-data -d "$target_db" < "$archive"
  verify
}

case "${1:-}" in
  prepare) prepare ;;
  verify) verify ;;
  *) echo 'Usage: bash prepare.sh prepare|verify [target database]' >&2; exit 2 ;;
esac

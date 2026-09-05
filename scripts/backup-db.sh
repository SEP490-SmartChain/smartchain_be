#!/usr/bin/env bash
# Run on the VPS before a production schema migration or application deployment.

set -euo pipefail

VERSION="${1:-manual}"
DEPLOY_ROOT="${DEPLOY_ROOT:-/srv/smartchain}"
OUTPUT_DIR="${BACKUP_DIR:-/var/backups/smartchain}"
KEEP_DAYS="${KEEP_DAYS:-14}"
ENV_FILE="${ENV_FILE:-$DEPLOY_ROOT/.env}"
DATA_NETWORK="${DATA_NETWORK:-smartchain-data}"

case "$OUTPUT_DIR" in
  /var/backups/smartchain | /var/backups/smartchain/*) ;;
  *) echo "Refusing unsafe BACKUP_DIR: $OUTPUT_DIR"; exit 1 ;;
esac

# shellcheck disable=SC1090
set -a; . "$ENV_FILE"; set +a
: "${DIRECT_DATABASE_URL:?DIRECT_DATABASE_URL is missing from $ENV_FILE}"
: "${MONGO_URL:?MONGO_URL is missing from $ENV_FILE}"

PG_DUMP_URL="$(printf '%s' "$DIRECT_DATABASE_URL" | sed -E 's/([?&])schema=[^&]*&?/\1/; s/[?&]$//')"
mkdir -p "$OUTPUT_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
FILE="$OUTPUT_DIR/smartchain-$VERSION-$STAMP.sql.gz"
MONGO_FILE="$OUTPUT_DIR/smartchain-$VERSION-$STAMP.mongo.archive.gz"

echo "Backing up PostgreSQL to $FILE"
if ! docker run --rm --network "$DATA_NETWORK" postgres:15-alpine \
  pg_dump --no-owner --no-privileges --format=plain "$PG_DUMP_URL" | gzip -9 >"$FILE"; then
  rm -f "$FILE"
  echo '::error::pg_dump failed; incomplete backup removed.'
  exit 1
fi

if ! gzip -t "$FILE" || ! gzip -cd "$FILE" | grep -q 'PostgreSQL database dump complete'; then
  rm -f "$FILE"
  echo '::error::Backup integrity check failed.'
  exit 1
fi

echo "Backing up MongoDB to $MONGO_FILE"
if ! docker run --rm --network "$DATA_NETWORK" -e MONGO_URL="$MONGO_URL" mongo:6 \
  sh -c 'mongodump --uri="$MONGO_URL" --archive --gzip' >"$MONGO_FILE"; then
  rm -f "$MONGO_FILE"
  echo '::error::mongodump failed; incomplete backup removed.'
  exit 1
fi
if [ ! -s "$MONGO_FILE" ] || ! gzip -t "$MONGO_FILE"; then
  rm -f "$MONGO_FILE"
  echo '::error::MongoDB backup integrity check failed.'
  exit 1
fi

if [ -n "${R2_BUCKET:-}" ] && command -v aws >/dev/null 2>&1; then
  aws s3 cp "$FILE" "s3://$R2_BUCKET/db-backups/" --endpoint-url "$R2_ENDPOINT" --only-show-errors
  aws s3 cp "$MONGO_FILE" "s3://$R2_BUCKET/db-backups/" --endpoint-url "$R2_ENDPOINT" --only-show-errors
fi

find "$OUTPUT_DIR" -name 'smartchain-*.sql.gz' -mtime "+$KEEP_DAYS" -delete
find "$OUTPUT_DIR" -name 'smartchain-*.mongo.archive.gz' -mtime "+$KEEP_DAYS" -delete
echo "Backups ready: $FILE and $MONGO_FILE"

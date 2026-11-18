#!/usr/bin/env bash
# Run API E2E without file watchers; CI provides PostgreSQL and other service env.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

SERVER_PID=''
ISOLATED_DIR=''
cleanup() {
  if [ -n "$SERVER_PID" ] && kill -0 "$SERVER_PID" >/dev/null 2>&1; then
    kill -TERM "$SERVER_PID" >/dev/null 2>&1 || true
    wait "$SERVER_PID" >/dev/null 2>&1 || true
  fi
  if [ -n "$ISOLATED_DIR" ]; then rmdir "$ISOLATED_DIR"; fi
}
trap cleanup EXIT

# Nest resolves .env from the process working directory. Never load the
# developer's .env when this runner is using disposable release services.
if [ "${ORCA_E2E_ISOLATED:-0}" = 1 ]; then
  ISOLATED_DIR="$(mktemp -d "${TMPDIR:-/tmp}/orca-api-e2e.XXXXXX")"
  cd "$ISOLATED_DIR"
fi

if [ -z "${PASSWORD_RESET_SECRET:-}" ]; then
  PASSWORD_RESET_SECRET="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')"
  export PASSWORD_RESET_SECRET
fi

export S3_ENDPOINT="${S3_ENDPOINT:-http://127.0.0.1:9000}"
export S3_REGION="${S3_REGION:-us-east-1}"
export S3_BUCKET="${S3_BUCKET:-orca-uploads}"
export S3_ACCESS_KEY="${S3_ACCESS_KEY:-orca}"
export S3_SECRET_KEY="${S3_SECRET_KEY:-orca123}"

NODE_ENV=development node "$ROOT/dist/apps/api/main.cjs" &
SERVER_PID=$!

ready=false
for _ in $(seq 30); do
  if ! kill -0 "$SERVER_PID" >/dev/null 2>&1; then
    break
  fi
  if curl -fsS "http://127.0.0.1:${PORT:-3000}/api/health" >/dev/null 2>&1; then
    ready=true
    break
  fi
  sleep 0.5
done

if [ "$ready" != true ]; then
  echo '::error::API did not become ready for E2E.'
  exit 1
fi

"$ROOT/node_modules/.bin/jest" --config "$ROOT/apps/api-e2e/jest.config.cts" --runInBand

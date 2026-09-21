#!/usr/bin/env bash
# Run API E2E without file watchers; CI provides PostgreSQL and other service env.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

SERVER_PID=''
cleanup() {
  if [ -n "$SERVER_PID" ] && kill -0 "$SERVER_PID" >/dev/null 2>&1; then
    kill -TERM "$SERVER_PID" >/dev/null 2>&1 || true
    wait "$SERVER_PID" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

if [ -z "${PASSWORD_RESET_SECRET:-}" ]; then
  PASSWORD_RESET_SECRET="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')"
  export PASSWORD_RESET_SECRET
fi

export S3_ENDPOINT="${S3_ENDPOINT:-http://127.0.0.1:9000}"
export S3_REGION="${S3_REGION:-us-east-1}"
export S3_BUCKET="${S3_BUCKET:-smartchain-uploads}"
export S3_ACCESS_KEY="${S3_ACCESS_KEY:-smartchain}"
export S3_SECRET_KEY="${S3_SECRET_KEY:-smartchain123}"

NODE_ENV=development node dist/apps/api/main.cjs &
SERVER_PID=$!

ready=false
for _ in $(seq 30); do
  if curl -fsS http://127.0.0.1:3000/api/health >/dev/null 2>&1; then
    ready=true
    break
  fi
  if ! kill -0 "$SERVER_PID" >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done

if [ "$ready" != true ]; then
  echo '::error::API did not become ready for E2E.'
  exit 1
fi

node_modules/.bin/jest --config apps/api-e2e/jest.config.cts --runInBand

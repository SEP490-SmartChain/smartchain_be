#!/usr/bin/env bash
# Run API E2E without file watchers; CI provides PostgreSQL and other service env.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

SERVER_PID=''
MOCK_PID=''
cleanup() {
  local pid
  for pid in "$SERVER_PID" "$MOCK_PID"; do
    if [ -n "$pid" ]; then
      kill -TERM "$pid" 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
    fi
  done
}
trap cleanup EXIT

generate_e2e_secret() {
  node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))'
}

PASSWORD_RESET_SECRET="${PASSWORD_RESET_SECRET:-$(generate_e2e_secret)}"
JWT_ACCESS_SECRET="${JWT_ACCESS_SECRET:-$(generate_e2e_secret)}"
JWT_REFRESH_SECRET="${JWT_REFRESH_SECRET:-$(generate_e2e_secret)}"
export PASSWORD_RESET_SECRET JWT_ACCESS_SECRET JWT_REFRESH_SECRET

export S3_ENDPOINT="${S3_ENDPOINT:-http://127.0.0.1:9000}"
export S3_REGION="${S3_REGION:-us-east-1}"
export S3_BUCKET="${S3_BUCKET:-orca-uploads}"
export S3_ACCESS_KEY="${S3_ACCESS_KEY:-orca}"
export S3_SECRET_KEY="${S3_SECRET_KEY:-orca123}"

# Keep readiness probes and Axios requests on loopback, including on proxied runners.
local_no_proxy="127.0.0.1,localhost,::1"
if [[ -n ${no_proxy:-} ]]; then local_no_proxy+=",$no_proxy"; fi
if [[ -n ${NO_PROXY:-} ]]; then local_no_proxy+=",$NO_PROXY"; fi
export NO_PROXY="$local_no_proxy" no_proxy="$local_no_proxy"

if [[ ${ORCA_E2E_START_MOCK3PL:-} == 1 ]]; then
  : "${REDIS_URL:?API E2E mock3pl requires the disposable Redis URL}"
  mock_port=$(node -e 'const s = require("node:net").createServer(); s.listen(0, "127.0.0.1", () => { process.stdout.write(String(s.address().port)); s.close(); });')
  DISPATCH_MOCK3PL_TOKEN=$(generate_e2e_secret)
  DISPATCH_MOCK3PL_SCENARIO=$(node -p 'require("node:crypto").randomUUID()')
  export DISPATCH_CARRIER_TRANSPORT=MOCK3PL DISPATCH_MOCK3PL_TOKEN DISPATCH_MOCK3PL_SCENARIO
  export DISPATCH_MOCK3PL_URL="http://127.0.0.1:$mock_port/mock3pl"
  MOCK_HOST=127.0.0.1 PORT="$mock_port" MOCK_REDIS_URL="$REDIS_URL" MOCK_CONTROL_TOKEN="$DISPATCH_MOCK3PL_TOKEN" \
    node dist/apps/mock3pl/main.cjs &
  MOCK_PID=$!

  mock_status=000
  mock_probe_exit=0
  for _ in $(seq 30); do
    if ! kill -0 "$MOCK_PID" 2>/dev/null; then break; fi
    mock_probe_exit=0
    mock_status=$(curl --disable --noproxy '*' --silent --max-time 2 \
      --output /dev/null --write-out '%{http_code}' \
      --header "x-mock-token: $DISPATCH_MOCK3PL_TOKEN" \
      "$DISPATCH_MOCK3PL_URL/v1/counters?scenarioId=$DISPATCH_MOCK3PL_SCENARIO") || mock_probe_exit=$?
    if [[ $mock_probe_exit == 0 && $mock_status == 200 ]]; then break; fi
    sleep 0.5
  done
  if [[ $mock_probe_exit != 0 || $mock_status != 200 ]]; then
    echo "::error::mock3pl readiness failed on loopback port $mock_port (HTTP $mock_status, curl exit $mock_probe_exit)."
    exit 1
  fi
fi

# Keep Jest failures visible in Nx output when the API registers hundreds of routes.
LOG_LEVEL="${LOG_LEVEL:-warn}" NODE_ENV=development node dist/apps/api/main.cjs &
SERVER_PID=$!

ready=false
for _ in $(seq 30); do
  if curl --disable --noproxy '*' -fsS --max-time 2 "http://127.0.0.1:${PORT:-3000}/api/health" >/dev/null 2>&1; then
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

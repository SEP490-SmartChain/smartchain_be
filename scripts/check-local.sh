#!/usr/bin/env bash
# Quality gate local tương ứng phần code của CI, không tải package từ mạng.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

for binary in prettier nx; do
  test -x "node_modules/.bin/$binary" || {
    echo "Thiếu node_modules/.bin/$binary — chạy npm ci trước."
    exit 1
  }
done

# CI=true tắt Nx TUI để hook không treo terminal. Chạy toàn bộ vì hook local
# không luôn có NX_BASE/NX_HEAD đáng tin cậy như GitHub Actions.
# Mặc định chạy tuần tự ở cả Nx và Jest để tránh nhân số worker trên máy local.
# Các biến override vẫn cho phép tăng concurrency; không bỏ bất kỳ target nào.
export ORCA_LOW_MEMORY="${ORCA_LOW_MEMORY:-1}"
CHECK_LOCAL_PARALLEL="${CHECK_LOCAL_PARALLEL:-1}"
CHECK_LOCAL_JEST_WORKERS="${CHECK_LOCAL_JEST_WORKERS:-1}"
case "$CHECK_LOCAL_PARALLEL" in
  1|2|3) ;;
  *) echo 'CHECK_LOCAL_PARALLEL must be 1, 2 or 3.' >&2; exit 1 ;;
esac

if [[ ! "$CHECK_LOCAL_JEST_WORKERS" =~ ^[1-9][0-9]*$ ]]; then
  echo "CHECK_LOCAL_JEST_WORKERS phải là số nguyên dương." >&2
  exit 1
fi

node_modules/.bin/prettier --check .

CI=true node_modules/.bin/nx run-many -t lint typecheck build runtime-check --parallel="$CHECK_LOCAL_PARALLEL"
CI=true node_modules/.bin/nx run-many -t test --parallel="$CHECK_LOCAL_PARALLEL" --maxWorkers="$CHECK_LOCAL_JEST_WORKERS"

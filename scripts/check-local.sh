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

node_modules/.bin/prettier --check .

# CI=true tắt Nx TUI để hook không treo terminal. Chạy toàn bộ vì hook local
# không luôn có NX_BASE/NX_HEAD đáng tin cậy như GitHub Actions.
# Có thể giới hạn concurrency trên máy ít RAM; không bỏ bất kỳ target nào.
parallel="${CHECK_LOCAL_PARALLEL:-3}"
if [[ ! "$parallel" =~ ^[1-9][0-9]*$ ]]; then
  echo "CHECK_LOCAL_PARALLEL phải là số nguyên dương."
  exit 1
fi

if [[ "${CHECK_LOCAL_JEST_WORKERS:-}" != "" ]]; then
  if [[ ! "$CHECK_LOCAL_JEST_WORKERS" =~ ^[1-9][0-9]*$ ]]; then
    echo "CHECK_LOCAL_JEST_WORKERS phải là số nguyên dương."
    exit 1
  fi
  CI=true node_modules/.bin/nx run-many -t lint typecheck build runtime-check --parallel="$parallel"
  CI=true node_modules/.bin/nx run-many -t test --parallel="$parallel" --maxWorkers="$CHECK_LOCAL_JEST_WORKERS"
else
  CI=true node_modules/.bin/nx run-many -t lint typecheck test build runtime-check --parallel="$parallel"
fi

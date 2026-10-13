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
CHECK_LOCAL_PARALLEL="${CHECK_LOCAL_PARALLEL:-3}"
case "$CHECK_LOCAL_PARALLEL" in
  1|2|3) ;;
  *) echo 'CHECK_LOCAL_PARALLEL must be 1, 2 or 3.' >&2; exit 1 ;;
esac

if [[ "${CHECK_LOCAL_JEST_WORKERS:-}" != "" ]]; then
  if [[ ! "$CHECK_LOCAL_JEST_WORKERS" =~ ^[1-9][0-9]*$ ]]; then
    echo "CHECK_LOCAL_JEST_WORKERS phải là số nguyên dương." >&2
    exit 1
  fi
  CI=true node_modules/.bin/nx run-many -t lint typecheck build runtime-check --parallel="$CHECK_LOCAL_PARALLEL"
  CI=true node_modules/.bin/nx run-many -t test --parallel="$CHECK_LOCAL_PARALLEL" --maxWorkers="$CHECK_LOCAL_JEST_WORKERS"
else
  CI=true node_modules/.bin/nx run-many -t lint typecheck test build runtime-check --parallel="$CHECK_LOCAL_PARALLEL"
fi

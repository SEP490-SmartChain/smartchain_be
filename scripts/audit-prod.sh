#!/usr/bin/env bash
# ──────────────────────────────────────────────────────────────────────
# Production dependency audit with an allowlist for known-unfixable
# advisories.  Exits 0 only when every remaining vulnerability is in
# the allowlist; exits 1 otherwise.
#
# Maintainers: when a patch lands upstream, REMOVE the advisory from
# the list below so the audit catches new issues under the same ID.
# ──────────────────────────────────────────────────────────────────────
set -euo pipefail

# ── Allowlisted advisories ───────────────────────────────────────────
# Add one GHSA ID per line.  Keep a comment explaining *why* and *when*
# the entry was added so it can be cleaned up later.
IGNORED=(
  # braces ≤3.0.3 — DoS via deeply nested patterns.
  # No patched version available as of 2026-10-06.
  # Risk: low for backend (no user-supplied globs).
  # Upstream: https://github.com/advisories/GHSA-vfj7-8cjw-p6xm
  "GHSA-vfj7-8cjw-p6xm"
)

# ── Run audit ────────────────────────────────────────────────────────
json="$(npm audit --omit=dev --audit-level=high --json 2>/dev/null || true)"

# Build a jq filter that drops ignored advisories.
jq_ignored=""
for id in "${IGNORED[@]}"; do
  jq_ignored+=" and .url != \"https://github.com/advisories/${id}\""
done
# Strip leading " and "
jq_ignored="${jq_ignored# and }"

# Count vulnerabilities whose *direct* advisory URL is NOT in the allowlist.
count=$(echo "$json" | jq "
  [.vulnerabilities | to_entries[].value.via[]
   | select(type == \"object\")
   | select($jq_ignored)
  ] | length
")

if [ "$count" -gt 0 ]; then
  echo "::error::Found $count unignored high/critical production vulnerabilities."
  # Print the full human-readable report so reviewers can see details.
  npm audit --omit=dev --audit-level=high 2>/dev/null || true
  exit 1
fi

echo "✓ Production audit passed (${#IGNORED[@]} advisory allowlisted)."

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
# npm offline mode skips advisory lookups and can return an empty report.
audit_options=(--package-lock-only --omit=dev --audit-level=high --offline=false)
audit_status=0
json="$(npm audit "${audit_options[@]}" --json)" || audit_status=$?
if [ "$audit_status" -ne 0 ] && [ "$audit_status" -ne 1 ]; then
  echo "::error::npm audit exited with status $audit_status." >&2
  exit 1
fi

# npm can exit 1 for either advisories or a registry error. Only evaluate an audit report.
if ! jq -es '
  def valid_vulnerability:
    type == "object" and (.via | type == "array" and length > 0 and all(.[];
      type == "string" or (type == "object" and (.url | type == "string" and length > 0))
    ));

  length == 1 and (.[0] |
    type == "object" and .auditReportVersion == 2 and (has("error") | not)
    and (.vulnerabilities | type == "object" and all(.[]; valid_vulnerability))
  )' >/dev/null <<< "$json"; then
  echo '::error::npm audit did not return a valid audit report.' >&2
  exit 1
fi

# Build a jq filter that drops ignored advisories.
jq_ignored=""
for id in "${IGNORED[@]}"; do
  jq_ignored+=" and .url != \"https://github.com/advisories/${id}\""
done
# Strip leading " and "
jq_ignored="${jq_ignored# and }"

# Count vulnerabilities whose *direct* advisory URL is NOT in the allowlist.
count=$(jq "
  [.vulnerabilities | to_entries[].value.via[]
   | select(type == \"object\")
   | select($jq_ignored)
  ] | length
" <<< "$json")

if [ "$count" -gt 0 ]; then
  echo "::error::Found $count unignored high/critical production vulnerabilities."
  # Print the full human-readable report so reviewers can see details.
  # Advisory findings can make this diagnostic command exit nonzero too.
  npm audit "${audit_options[@]}" || true
  exit 1
fi

echo "✓ Production audit passed (${#IGNORED[@]} advisory allowlisted)."

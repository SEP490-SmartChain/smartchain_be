#!/usr/bin/env bash
# Verify immutable image signature and attached SBOM before deployment.

set -euo pipefail

IMAGE="${1:?missing immutable image reference}"
[[ "$IMAGE" == *'@sha256:'* ]] || { echo '::error::Image must be referenced by digest.'; exit 1; }

if [ -n "${GITHUB_REPOSITORY:-}" ]; then
  REPOSITORY="$GITHUB_REPOSITORY"
else
  REPOSITORY="$(cut -d/ -f2,3 <<<"${IMAGE%@*}")"
fi

cosign verify \
  --certificate-identity-regexp "^https://github.com/${REPOSITORY}/\.github/workflows/.+@refs/" \
  --certificate-oidc-issuer 'https://token.actions.githubusercontent.com' \
  "$IMAGE" >/dev/null

docker buildx imagetools inspect "$IMAGE" --format '{{json .SBOM}}' \
  | jq -e 'type == "object" and (.SPDX.SPDXID == "SPDXRef-DOCUMENT")' >/dev/null

echo "Verified image: $IMAGE"

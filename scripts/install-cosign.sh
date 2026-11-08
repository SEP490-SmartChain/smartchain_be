#!/usr/bin/env bash
# Keep the release and hashes from the previously pinned installer:
# https://github.com/sigstore/cosign-installer/blob/398d4b0eeef1380460a10c8013a76f728fb906ac/action.yml
set -euo pipefail

if [ "$#" -ne 1 ] || [ "$(uname -s)" != Linux ]; then
  echo 'Usage: install-cosign.sh <binary-directory> (Linux runner)' >&2
  exit 1
fi
case "$(uname -m)" in
  x86_64)
    arch=amd64
    checksum=bcfeae05557a9f313ee4392d2f335d0ff69ebbfd232019e3736fb04999fe1734
    ;;
  aarch64|arm64)
    arch=arm64
    checksum=2cbcea1873ad76274c3f241ef175d204654e3aac3e73e6ec4504e5227015cb0a
    ;;
  *) echo 'Unsupported Cosign runner architecture.' >&2; exit 1 ;;
esac

version=v2.5.2
url="https://github.com/sigstore/cosign/releases/download/${version}/cosign-linux-${arch}"
binary_dir=$(mkdir -p "$1" && cd "$1" && pwd)
download_dir=$(mktemp -d)
trap 'rm -rf "$download_dir"' EXIT
cd "$download_dir"

echo "Downloading Cosign ${version} for linux-${arch} (up to 3 retries)."
if http_status=$(curl --fail --silent --show-error --location \
  --retry 3 --retry-all-errors --retry-delay 2 --retry-max-time 500 \
  --connect-timeout 15 --max-time 120 --proto '=https' --proto-redir '=https' \
  --write-out '%{http_code}' --output cosign "$url"); then
  echo "Cosign download completed (HTTP ${http_status})."
else
  curl_status=$?
  echo "Cosign ${version} linux-${arch} download failed: HTTP ${http_status:-000}, curl exit ${curl_status}." >&2
  exit "$curl_status"
fi

printf '%s  cosign\n' "$checksum" | sha256sum --check --strict
install -m 755 cosign "$binary_dir/cosign"
"$binary_dir/cosign" version

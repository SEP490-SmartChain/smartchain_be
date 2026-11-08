#!/usr/bin/env bash
# Use the pinned GitHub release directly; the upstream installer uses get.trivy.dev.
set -euo pipefail

if [ "$#" -ne 1 ] || [ "$(uname -s)" != Linux ]; then
  echo 'Usage: install-trivy.sh <binary-directory> (Linux runner)' >&2
  exit 1
fi
case "$(uname -m)" in
  x86_64) arch=64bit ;;
  aarch64|arm64) arch=ARM64 ;;
  *) echo 'Unsupported Trivy runner architecture.' >&2; exit 1 ;;
esac

version=0.70.0
archive="trivy_${version}_Linux-${arch}.tar.gz"
checksums="trivy_${version}_checksums.txt"
release="https://github.com/aquasecurity/trivy/releases/download/v${version}"
binary_dir=$(mkdir -p "$1" && cd "$1" && pwd)
download_dir=$(mktemp -d)
trap 'rm -rf "$download_dir"' EXIT
cd "$download_dir"

for asset in "$archive" "$checksums"; do
  curl --fail --show-error --location --retry 3 --retry-all-errors \
    --connect-timeout 15 --max-time 120 --output "$asset" "$release/$asset"
done
awk -v archive="$archive" '$2 == archive { print }' "$checksums" > archive.sha256
test -s archive.sha256
sha256sum --check --strict archive.sha256
tar --no-same-owner -xzf "$archive" trivy
install -m 755 trivy "$binary_dir/trivy"
"$binary_dir/trivy" --version

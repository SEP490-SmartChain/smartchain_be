#!/usr/bin/env bash
# Extract Cosign v2.5.2 from the official image. The checksums below cover
# the binaries in that image, which are built separately from release assets.
set -euo pipefail

if [ "$#" -ne 1 ] || [ "$(uname -s)" != Linux ]; then
  echo 'Usage: install-cosign.sh <binary-directory> (Linux runner)' >&2
  exit 1
fi
case "$(uname -m)" in
  x86_64)
    arch=amd64
    checksum=351a4616969b3017e738675cf9558aa0736c8e4b7f0d9959cce368c27deffb13
    ;;
  aarch64|arm64)
    arch=arm64
    checksum=10b2badf9e2fdb04ccd7f1d53aba4bbc318c576103b2f83bf39d1d3419fbf4d4
    ;;
  *) echo 'Unsupported Cosign runner architecture.' >&2; exit 1 ;;
esac

image='ghcr.io/sigstore/cosign/cosign@sha256:23d07b53d59a1233e1ab5e7d082cf4182fc90067d2f86a662ba3003215cb0c95'
binary_dir=$(mkdir -p "$1" && cd "$1" && pwd)
download_dir=$(mktemp -d)
container=''
cleanup() {
  rm -rf "$download_dir"
  if [ -n "$container" ]; then
    docker rm "$container" >/dev/null
  fi
}
trap cleanup EXIT
cd "$download_dir"

container=$(docker create --platform "linux/$arch" --network none "$image")
docker cp "$container:/ko-app/cosign" cosign
printf '%s  cosign\n' "$checksum" | sha256sum --check --strict
install -m 755 cosign "$binary_dir/cosign"
"$binary_dir/cosign" version

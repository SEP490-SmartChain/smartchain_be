#!/usr/bin/env bash
# Extract Trivy from the official image pinned to the v0.70.0 manifest digest.
set -euo pipefail

if [ "$#" -ne 1 ] || [ "$(uname -s)" != Linux ]; then
  echo 'Usage: install-trivy.sh <binary-directory> (Linux runner)' >&2
  exit 1
fi
case "$(uname -m)" in
  x86_64) arch=amd64 ;;
  aarch64|arm64) arch=arm64 ;;
  *) echo 'Unsupported Trivy runner architecture.' >&2; exit 1 ;;
esac

image='docker.io/aquasec/trivy@sha256:be1190afcb28352bfddc4ddeb71470835d16462af68d310f9f4bca710961a41e'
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

container=$(docker create --platform "linux/$arch" --network none "$image")
docker cp "$container:/usr/local/bin/trivy" "$download_dir/trivy"
install -m 755 "$download_dir/trivy" "$binary_dir/trivy"
"$binary_dir/trivy" --version

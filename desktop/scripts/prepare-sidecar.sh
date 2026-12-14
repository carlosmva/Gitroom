#!/usr/bin/env bash
# Builds the Rust backend and places it where Tauri looks for the sidecar:
# src-tauri/binaries/git-repo-manager-<target-triple>.
#
#   prepare-sidecar.sh [--debug|--release] [--target <triple>]
#
# The target defaults to TAURI_ENV_TARGET_TRIPLE, then the host. `universal-apple-darwin` builds both
# Mac architectures and merges them with lipo, which is what `tauri build --target universal-apple-darwin` expects.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKEND="$ROOT/../backend"
PROFILE="debug"
TARGET="${TAURI_ENV_TARGET_TRIPLE:-}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --release) PROFILE="release" ;;
    --debug) PROFILE="debug" ;;
    --target) TARGET="${2:?--target needs a triple}"; shift ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

if ! command -v cargo >/dev/null 2>&1; then
  echo "cargo is required to build the Gitroom backend sidecar" >&2
  exit 1
fi
TARGET="${TARGET:-$(rustc -vV | awk '/^host: / { print $2 }')}"
if [[ -z "$TARGET" ]]; then
  echo "Could not determine the Rust target triple" >&2
  exit 1
fi

build_one() {
  local triple="$1"
  local args=(build --manifest-path "$BACKEND/Cargo.toml" --target "$triple")
  [[ "$PROFILE" == "release" ]] && args+=(--release)
  cargo "${args[@]}"
  local binary="$BACKEND/target/$triple/$PROFILE/git-repo-manager"
  if [[ ! -x "$binary" ]]; then
    echo "Backend binary was not produced at $binary" >&2
    exit 1
  fi
  printf '%s' "$binary"
}

BINARIES="$ROOT/src-tauri/binaries"
rm -f "$BINARIES"/git-repo-manager-*
if [[ "$TARGET" == "universal-apple-darwin" ]]; then
  # Tauri compiles each architecture on its own (each checks for its own sidecar), then bundles the merged one.
  for triple in aarch64-apple-darwin x86_64-apple-darwin; do
    cp "$(build_one "$triple")" "$BINARIES/git-repo-manager-$triple"
  done
  lipo -create "$BINARIES/git-repo-manager-aarch64-apple-darwin" "$BINARIES/git-repo-manager-x86_64-apple-darwin" \
    -output "$BINARIES/git-repo-manager-universal-apple-darwin"
else
  cp "$(build_one "$TARGET")" "$BINARIES/git-repo-manager-$TARGET"
fi
chmod +x "$BINARIES"/git-repo-manager-*
echo "Prepared: $(cd "$BINARIES" && ls git-repo-manager-* | tr '\n' ' ')"

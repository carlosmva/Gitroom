#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROFILE="debug"
if [[ "${1:-}" == "--release" ]]; then
  PROFILE="release"
fi

if ! command -v cargo >/dev/null 2>&1; then
  echo "cargo is required to build the Gitroom backend sidecar" >&2
  exit 1
fi

TARGET="${TAURI_ENV_TARGET_TRIPLE:-$(rustc -vV | awk '/^host: / { print $2 }')}"
if [[ -z "$TARGET" ]]; then
  echo "Could not determine the Rust target triple" >&2
  exit 1
fi

CARGO_ARGS=(build --manifest-path "$ROOT/../backend/Cargo.toml" --target "$TARGET")
if [[ "$PROFILE" == "release" ]]; then
  CARGO_ARGS+=(--release)
fi
cargo "${CARGO_ARGS[@]}"

SOURCE="$ROOT/../backend/target/$TARGET/$PROFILE/git-repo-manager"
DESTINATION="$ROOT/src-tauri/binaries/git-repo-manager-$TARGET"
if [[ ! -x "$SOURCE" ]]; then
  echo "Backend binary was not produced at $SOURCE" >&2
  exit 1
fi

rm -f "$ROOT"/src-tauri/binaries/git-repo-manager-*
cp "$SOURCE" "$DESTINATION"
chmod +x "$DESTINATION"
echo "Prepared $DESTINATION"

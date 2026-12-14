#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Leave GIT_MANAGER_ROOTS unset unless the caller set it.
# The service then uses Developer, Documents, Projects, and similar folders,
# and skips locked macOS folders such as Trash.
export GIT_MANAGER_WEB_DIST="${GIT_MANAGER_WEB_DIST:-$ROOT/frontend/dist/git-repo-manager-ui/browser}"

if ! command -v cargo >/dev/null; then
  echo "cargo is required; install Rust from https://rustup.rs" >&2
  exit 1
fi
if ! command -v git >/dev/null; then
  echo "git is required" >&2
  exit 1
fi

cd "$ROOT/backend"
exec cargo run

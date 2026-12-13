#!/usr/bin/env bash
# One command for local development: Rust helper + the page.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BIND="${GIT_MANAGER_BIND:-127.0.0.1:8787}"
export GIT_MANAGER_BIND="$BIND"
PORT="${GITROOM_PORT:-4200}"

cleanup() {
  if [[ -n "${BACK_PID:-}" ]]; then
    kill "$BACK_PID" 2>/dev/null || true
    wait "$BACK_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

if ! command -v cargo >/dev/null; then
  echo "cargo is required. Install Rust from https://rustup.rs" >&2
  exit 1
fi
if ! command -v npm >/dev/null; then
  echo "npm is required." >&2
  exit 1
fi

health="http://${BIND}/api/health"
if curl -sf "$health" >/dev/null 2>&1; then
  echo "Gitroom helper is already running at $health"
else
  echo "Starting the Gitroom helper on $BIND"
  (cd "$ROOT/backend" && cargo run) &
  BACK_PID=$!
  for _ in $(seq 1 90); do
    if curl -sf "$health" >/dev/null 2>&1; then
      break
    fi
    if ! kill -0 "$BACK_PID" 2>/dev/null; then
      echo "The helper stopped before it was ready." >&2
      exit 1
    fi
    sleep 1
  done
fi

if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  PORT=4317
  echo "Port 4200 is busy. Using $PORT instead."
fi

echo "Open http://127.0.0.1:${PORT}/"
cd "$ROOT/frontend"
exec npx ng serve --host 127.0.0.1 --port "$PORT" --proxy-config proxy.conf.json

#!/usr/bin/env bash
# One command for local development: Rust helper + the page.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BIND="${GIT_MANAGER_BIND:-127.0.0.1:8787}"
export GIT_MANAGER_BIND="$BIND"
PORT="${GITROOM_PORT:-4200}"

# Each background job owns its process group, including Git and Angular workers.
set -m
cleanup() {
  trap - EXIT INT TERM HUP
  local pid
  for pid in "${UI_PID:-}" "${BACK_PID:-}"; do
    [[ -z "$pid" ]] || kill -TERM -- "-$pid" 2>/dev/null || true
  done
  wait || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

if ! command -v cargo >/dev/null; then
  echo "cargo is required. Install Rust from https://rustup.rs" >&2
  exit 1
fi
if ! command -v node >/dev/null || [[ ! -x "$ROOT/frontend/node_modules/.bin/ng" ]]; then
  echo "Install Node.js and run npm --prefix frontend install first." >&2
  exit 1
fi

health="http://${BIND}/api/health"
if curl -sf "$health" >/dev/null 2>&1; then
  echo "A helper is already running at $health. Quit the other Gitroom instance first." >&2
  exit 1
fi
echo "Starting the Gitroom helper on $BIND"
cargo run --manifest-path "$ROOT/backend/Cargo.toml" &
BACK_PID=$!
for _ in $(seq 1 90); do
  if ! kill -0 "$BACK_PID" 2>/dev/null; then
    echo "The helper stopped before it was ready." >&2
    exit 1
  fi
  if curl -sf "$health" >/dev/null 2>&1; then break; fi
  sleep 1
done
if ! curl -sf "$health" >/dev/null 2>&1; then
  echo "The Gitroom helper did not become ready at $health." >&2
  exit 1
fi

if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  if [[ "$PORT" == 4200 ]] && ! lsof -nP -iTCP:4317 -sTCP:LISTEN >/dev/null 2>&1; then
    PORT=4317
  else
    echo "Gitroom UI port $PORT is busy. Quit any other development server first." >&2
    exit 1
  fi
fi

echo "Open http://127.0.0.1:${PORT}/"
cd "$ROOT/frontend"
./node_modules/.bin/ng serve --host 127.0.0.1 --port "$PORT" --proxy-config proxy.conf.json &
UI_PID=$!
wait "$UI_PID"

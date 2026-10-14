#!/usr/bin/env bash
# Start the whole app locally: in-memory MongoDB + Express/Socket.IO server (:5001) + CRA client (:3000).
# Ctrl-C stops everything (including the in-memory mongod).
#
#   bash scripts/dev.sh            # or: npm run dev   (from repo root)
#   OPEN_BROWSER=1 bash scripts/dev.sh   # let CRA open a browser tab (default: don't)
#   SKIP_CLIENT=1 bash scripts/dev.sh    # server only
#
# Then, in another terminal:  node scripts/bot.js --count 3   (see DEV.md)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

SERVER_PORT="${PORT:-5001}"
CLIENT_PORT="${CLIENT_PORT:-3000}"

port_busy() { lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }
for p in "$SERVER_PORT" $([ "${SKIP_CLIENT:-0}" = 1 ] || echo "$CLIENT_PORT"); do
  if port_busy "$p"; then
    echo "[dev] port $p is already in use; stop whatever is listening there first:" >&2
    lsof -nP -iTCP:"$p" -sTCP:LISTEN >&2 || true
    exit 1
  fi
done

ensure_deps() { # dir
  if [ ! -d "$1/node_modules" ]; then
    echo "[dev] installing deps in $1 ..."
    (cd "$1" && npm ci --no-audit --no-fund)
  fi
}
ensure_deps "$ROOT"
ensure_deps "$ROOT/server"
[ "${SKIP_CLIENT:-0}" = 1 ] || ensure_deps "$ROOT/client"

PIDS=()
kill_tree() { # pid
  local child
  for child in $(pgrep -P "$1" 2>/dev/null); do kill_tree "$child"; done
  kill "$1" 2>/dev/null || true
}
cleanup() {
  trap - EXIT INT TERM
  echo
  echo "[dev] stopping..."
  for pid in "${PIDS[@]:-}"; do [ -n "$pid" ] && kill_tree "$pid"; done
  wait 2>/dev/null || true
  echo "[dev] stopped"
}
trap cleanup EXIT INT TERM

echo "[dev] starting server on :$SERVER_PORT (in-memory MongoDB)"
PORT="$SERVER_PORT" CLIENT_URL="http://localhost:$CLIENT_PORT" \
  node scripts/server-local.js > >(sed -u 's/^/[server] /') 2>&1 &
PIDS+=($!)

for _ in $(seq 1 180); do
  curl -sf "http://localhost:$SERVER_PORT/api/ping" >/dev/null 2>&1 && break
  sleep 1
done
curl -sf "http://localhost:$SERVER_PORT/api/ping" >/dev/null || { echo "[dev] server did not come up" >&2; exit 1; }
echo "[dev] server ready: http://localhost:$SERVER_PORT"

if [ "${SKIP_CLIENT:-0}" != 1 ]; then
  echo "[dev] starting client on :$CLIENT_PORT"
  BROWSER_SETTING=none
  [ "${OPEN_BROWSER:-0}" = 1 ] && BROWSER_SETTING="${BROWSER:-}"
  (cd client && BROWSER="$BROWSER_SETTING" PORT="$CLIENT_PORT" npm start) > >(sed -u 's/^/[client] /') 2>&1 &
  PIDS+=($!)
  echo "[dev] client will be at http://localhost:$CLIENT_PORT once it compiles"
fi

echo "[dev] spawn bots with: node scripts/bot.js --count 3   (or --room <CODE> to join a room you made in the browser)"
wait

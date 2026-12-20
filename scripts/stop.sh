#!/usr/bin/env bash
# Stops what scripts/start.sh started (web, simulator, server). Leaves the database container running
# unless --all is given.
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; RUN="$ROOT/.run"
export PATH="$PATH:/Applications/Docker.app/Contents/Resources/bin"
for s in web sim wokwi-bridge server; do
  f="$RUN/$s.pid"; [ -f "$f" ] || continue
  p="$(cat "$f")"
  pkill -TERM -P "$p" 2>/dev/null; kill -TERM -- -"$p" 2>/dev/null; kill -TERM "$p" 2>/dev/null
  sleep 0.5; pkill -KILL -P "$p" 2>/dev/null; kill -KILL -- -"$p" 2>/dev/null; kill -KILL "$p" 2>/dev/null
  rm -f "$f"; echo "stopped $s"
done
pkill -f "$ROOT/sim/src/" 2>/dev/null || true
pkill -f "$ROOT/sim/node_modules/" 2>/dev/null || true   # tsx parents (run-all is started with a relative path)
pkill -f "$ROOT/firmware/host/build/tsdevice" 2>/dev/null || true
rm -f "$RUN/dashboard.opened"
[ "${1:-}" = --all ] && docker compose -f "$ROOT/docker-compose.yml" stop db && echo "stopped db"
exit 0

#!/usr/bin/env bash
# One-command startup: Docker/PostGIS -> firmware check -> Spring server -> simulator stack -> web app
# -> Observer dashboard -> live Wokwi ESP32 boards in VS Code (default).
#
# Default mode (live Wokwi, NO local firmware):
#   scripts/start.sh                          expects & auto-starts TRUCK-01,CAR-A,CAR-B in VS Code
#   TS_WOKWI_WAIT_S=120 scripts/start.sh      override bounded board connection wait
#
# Explicit local-firmware test mode (regression / headless trials):
#   TS_MODE=local scripts/start.sh            uses native firmware/host/build/tsdevice (LOCAL_FW)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RUN="$ROOT/.run"; mkdir -p "$RUN"
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:/usr/sbin:/sbin:/Applications/Docker.app/Contents/Resources/bin:$HOME/.docker/bin"

DOCKER_WAIT_S="${DOCKER_WAIT_S:-120}"
DB_WAIT_S="${DB_WAIT_S:-90}"
DASHBOARD_URL="http://127.0.0.1:5199/"
OPEN_MARKER="$RUN/dashboard.opened"
OPEN_MODE="${TS_OPEN_MODE:-never}"
[ "${TS_NO_OPEN:-0}" = "1" ] && OPEN_MODE="never"

TS_MODE="${TS_MODE:-wokwi}"
case "$TS_MODE" in
  wokwi)
    export TS_LIVE="${TS_LIVE:-TRUCK-01,CAR-A,CAR-B}"
    ;;
  local)
    if [ -n "${TS_LIVE:-}" ]; then
      printf '\033[1;31m[truckshield] ERROR:\033[0m TS_MODE=local cannot be combined with TS_LIVE=%s\n' "$TS_LIVE" >&2
      exit 2
    fi
    unset TS_LIVE || true
    ;;
  *)
    printf '\033[1;31m[truckshield] ERROR:\033[0m unknown TS_MODE=%s (expected wokwi or local)\n' "$TS_MODE" >&2
    exit 2
    ;;
esac

say() { printf '\033[1m[truckshield]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[truckshield] ERROR:\033[0m %s\n' "$*" >&2; exit 1; }
need_cmd() { command -v "$1" >/dev/null 2>&1 || die "missing prerequisite '$1' ($2)"; }

port_pids() { lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null | sort -u || true; }
pid_cmd() { ps -p "$1" -o command= 2>/dev/null || true; }

check_port_owner() {
  local port="$1" pattern="$2" label="$3" p cmd
  for p in $(port_pids "$port"); do
    cmd="$(pid_cmd "$p")"
    if [ -n "$cmd" ] && ! printf '%s\n' "$cmd" | grep -Eq "$pattern"; then
      die "port 127.0.0.1:$port is in use by another process (PID $p: $cmd). Stop it before starting $label."
    fi
  done
}

stop_pid() {
  local p="$1"
  [ -n "$p" ] && kill -0 "$p" 2>/dev/null || return 0
  pkill -TERM -P "$p" 2>/dev/null || true
  kill -TERM -- -"$p" 2>/dev/null || true
  kill -TERM "$p" 2>/dev/null || true
  for _ in 1 2 3 4 5; do kill -0 "$p" 2>/dev/null || return 0; sleep 0.2; done
  pkill -KILL -P "$p" 2>/dev/null || true
  kill -KILL -- -"$p" 2>/dev/null || true
  kill -KILL "$p" 2>/dev/null || true
}

spawn_detached() {
  local cwd="$1" log="$2" pidfile="$3"; shift 3
  node -e '
    const fs = require("node:fs");
    const { spawn } = require("node:child_process");
    const [cwd, log, pidfile, cmd, ...args] = process.argv.slice(1);
    const out = fs.openSync(log, "w");
    const child = spawn(cmd, args, { cwd, detached: true, stdio: ["ignore", out, out], env: process.env });
    fs.writeFileSync(pidfile, `${child.pid}\n`);
    child.unref();
  ' "$cwd" "$log" "$pidfile" "$@"
}

stop_matching_port_pids() {
  local port="$1" pattern="$2" p cmd
  for p in $(port_pids "$port"); do
    cmd="$(pid_cmd "$p")"
    if [ -n "$cmd" ] && printf '%s\n' "$cmd" | grep -Eq "$pattern"; then
      stop_pid "$p"
    fi
  done
}

wait_port_free() {
  local port="$1"
  for _ in $(seq 1 25); do
    [ -z "$(port_pids "$port")" ] && return 0
    sleep 0.2
  done
  die "port 127.0.0.1:$port did not become free after stopping stale process"
}

wait_http() {
  local url="$1" label="$2" timeout_s="${3:-90}" match="${4:-}" log_file="${5:-}" out
  for _ in $(seq 1 "$timeout_s"); do
    if out=$(curl -fsS --max-time 2 "$url" 2>/dev/null) && { [ -z "$match" ] || printf '%s' "$out" | grep -q "$match"; }; then
      return 0
    fi
    sleep 1
  done
  if [ -n "$log_file" ] && [ -f "$log_file" ]; then
    printf '\n--- last 25 lines of %s ---\n' "$log_file" >&2
    tail -n 25 "$log_file" >&2 || true
  fi
  die "timed out after ${timeout_s}s waiting for $label ($url)"
}

normalize_csv() {
  printf '%s' "$1" | tr ',' '\n' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//' | sed '/^$/d' | sort -u | paste -sd, -
}

server_healthy() {
  curl -fsS --max-time 2 http://127.0.0.1:8080/actuator/health 2>/dev/null | grep -q '"status":"UP"' \
    && curl -fsS --max-time 2 http://127.0.0.1:8080/api/status 2>/dev/null | grep -q '"subscriptions"'
}

web_healthy() {
  curl -fsS --max-time 2 http://127.0.0.1:5199/ 2>/dev/null | grep -q 'TruckShield'
}

sim_state_info() {
  local state_json
  state_json="$(curl -fsS --max-time 2 http://127.0.0.1:8790/api/state 2>/dev/null)" || return 1
  node -e '
    const s = JSON.parse(process.argv[1]);
    const devs = Array.isArray(s.devices) ? s.devices : [];
    const live = devs.filter(d => d.backend === "wokwi-live" && d.expectedBackend === "wokwi-live").map(d => d.id).sort().join(",");
    const hasLocal = devs.some(d => d.backend === "local-firmware") ? 1 : 0;
    const hasWokwi = devs.some(d => d.expectedBackend === "wokwi-live") ? 1 : 0;
    const liveReady = devs.filter(d => d.backend === "wokwi-live" && d.hello && d.roundtrip && d.fresh && !d.stale).map(d => d.id).sort().join(",");
    console.log([s.runId || "", s.scenario || "", s.status || "", live, hasLocal, hasWokwi, liveReady].join("|"));
  ' "$state_json" 2>/dev/null
}

sim_healthy() {
  curl -fsS --max-time 2 http://127.0.0.1:9001/ 2>/dev/null | grep -q 'truckshield broker ok' || return 1
  curl -fsS --max-time 2 http://127.0.0.1:9001/clients 2>/dev/null | grep -q '"ok":true' || return 1
  [ -n "$(port_pids 1883)" ] || return 1
  curl -fsS --max-time 2 http://127.0.0.1:8790/api/health 2>/dev/null | grep -q '"ok":true' || return 1

  local info run_id sc_id st active_live has_local has_wokwi live_ready
  info="$(sim_state_info)" || return 1
  IFS='|' read -r run_id sc_id st active_live has_local has_wokwi live_ready <<< "$info"

  pgrep -f "$ROOT/sim/src/broker.ts" >/dev/null 2>&1 || return 1
  pgrep -f "$ROOT/sim/src/radio-sim.ts" >/dev/null 2>&1 || return 1
  pgrep -f "$ROOT/sim/src/device-host.ts" >/dev/null 2>&1 || return 1
  pgrep -f "$ROOT/sim/src/scenario-engine.ts" >/dev/null 2>&1 || return 1
  pgrep -f "$ROOT/sim/src/recorder.ts" >/dev/null 2>&1 || return 1

  if [ "$TS_MODE" = "wokwi" ]; then
    local req_live
    req_live="$(normalize_csv "$TS_LIVE")"
    if [ "$has_local" = "1" ] || pgrep -f "$ROOT/firmware/host/build/tsdevice" >/dev/null 2>&1; then
      say "    transitioning from local firmware to live Wokwi ($req_live)"
      return 1
    fi
    if [ "$req_live" != "$active_live" ]; then
      say "    switching simulator firmware mode (active live: ${active_live:-none} -> requested TS_LIVE: $req_live)"
      return 1
    fi
    pgrep -f "$ROOT/sim/src/wokwi-bridge.ts" >/dev/null 2>&1 || return 1
  else
    if [ "$has_wokwi" = "1" ] || [ "$has_local" != "1" ]; then
      say "    switching simulator firmware mode to explicit LOCAL_FW test mode"
      return 1
    fi
    pgrep -f "$ROOT/firmware/host/build/tsdevice" >/dev/null 2>&1 || return 1
  fi
  return 0
}

cleanup_stale_sim() {
  check_port_owner 1883 "$ROOT/sim/|mosquitto" "MQTT broker"
  check_port_owner 9001 "$ROOT/sim/|mosquitto" "MQTT WebSocket broker"
  check_port_owner 8790 "$ROOT/sim/" "scenario engine"

  for s in sim wokwi-bridge; do
    if [ -f "$RUN/$s.pid" ]; then
      local p; p="$(cat "$RUN/$s.pid" 2>/dev/null || true)"
      if [ -n "$p" ] && printf '%s\n' "$(pid_cmd "$p")" | grep -Eq "$ROOT/sim/|src/run-all\.ts|npm exec tsx|wokwi-bridge"; then
        stop_pid "$p"
      fi
      rm -f "$RUN/$s.pid"
    fi
  done

  pkill -TERM -f "$ROOT/sim/src/" 2>/dev/null || true
  pkill -TERM -f "$ROOT/sim/node_modules/" 2>/dev/null || true
  pkill -TERM -f "$ROOT/firmware/host/build/tsdevice" 2>/dev/null || true
  sleep 0.5
  pkill -KILL -f "$ROOT/sim/src/" 2>/dev/null || true
  pkill -KILL -f "$ROOT/sim/node_modules/" 2>/dev/null || true
  pkill -KILL -f "$ROOT/firmware/host/build/tsdevice" 2>/dev/null || true
  wait_port_free 1883
  wait_port_free 9001
  wait_port_free 8790
}

refresh_pid_from_port() {
  local name="$1" port="$2" pattern="$3" p cmd
  if [ -f "$RUN/$name.pid" ] && kill -0 "$(cat "$RUN/$name.pid" 2>/dev/null || true)" 2>/dev/null; then
    return 0
  fi
  for p in $(port_pids "$port"); do
    cmd="$(pid_cmd "$p")"
    if [ -n "$cmd" ] && printf '%s\n' "$cmd" | grep -Eq "$pattern"; then
      printf '%s\n' "$p" > "$RUN/$name.pid"
      return 0
    fi
  done
}

open_dashboard_if_needed() {
  [ "$OPEN_MODE" = "never" ] && return 0
  local web_pid prev_pid
  web_pid="$(/usr/sbin/lsof -nP -iTCP:5199 -sTCP:LISTEN -t 2>/dev/null | head -n 1 || true)"
  [ -z "$web_pid" ] && [ -f "$RUN/web.pid" ] && web_pid="$(cat "$RUN/web.pid" 2>/dev/null || true)"
  prev_pid="$(cat "$OPEN_MARKER" 2>/dev/null || true)"

  if [ "$OPEN_MODE" = "always" ] || [ -z "$web_pid" ] || [ "$prev_pid" != "$web_pid" ]; then
    if [ "$(uname -s)" = Darwin ] && command -v open >/dev/null 2>&1; then
      open "$DASHBOARD_URL" </dev/null >/dev/null 2>&1 || true
      [ -n "$web_pid" ] && printf '%s\n' "$web_pid" > "$OPEN_MARKER"
      say "    opened dashboard: $DASHBOARD_URL"
    elif command -v xdg-open >/dev/null 2>&1; then
      xdg-open "$DASHBOARD_URL" </dev/null >/dev/null 2>&1 || true
      [ -n "$web_pid" ] && printf '%s\n' "$web_pid" > "$OPEN_MARKER"
      say "    opened dashboard: $DASHBOARD_URL"
    fi
  else
    say "    dashboard already opened for this session (pass --open to open again)"
  fi
}

need_cmd docker "install Docker Desktop"
need_cmd java "install Java 21"
need_cmd node "install Node.js 20+"
need_cmd npm "install Node.js 20+"

TOTAL_STEPS=6
[ "$TS_MODE" = "local" ] && TOTAL_STEPS=5

say "1/$TOTAL_STEPS database (PostGIS in Docker, 127.0.0.1:55432)"
if ! docker info >/dev/null 2>&1; then
  if [ "$(uname -s)" = Darwin ]; then
    [ -d "/Applications/Docker.app" ] || open -Ra Docker >/dev/null 2>&1 || die "Docker daemon is not running and Docker Desktop was not found."
    say "    starting Docker Desktop (bounded wait: ${DOCKER_WAIT_S}s)..."
    open -g -a Docker || die "failed to launch Docker Desktop"
  else
    die "Docker daemon is not running. Start Docker and retry."
  fi
  for _ in $(seq 1 $((DOCKER_WAIT_S / 2))); do
    docker info >/dev/null 2>&1 && break
    sleep 2
  done
  docker info >/dev/null 2>&1 || die "Docker Desktop did not become ready within ${DOCKER_WAIT_S}s."
fi

if ! docker compose -f "$ROOT/docker-compose.yml" up -d db >/dev/null; then
  die "failed to start PostGIS container. Check: docker compose -f \"$ROOT/docker-compose.yml\" logs db"
fi
db_cid="$(docker compose -f "$ROOT/docker-compose.yml" ps -q db)"
[ -n "$db_cid" ] || die "PostGIS container is not present after docker compose up."
db_status=""
for _ in $(seq 1 $((DB_WAIT_S / 2))); do
  db_status="$(docker inspect -f '{{.State.Health.Status}}' "$db_cid" 2>/dev/null || true)"
  [ "$db_status" = healthy ] && break
  sleep 2
done
[ "$db_status" = healthy ] || die "PostGIS container did not become healthy within ${DB_WAIT_S}s (status: ${db_status:-unknown}). Check: docker compose -f \"$ROOT/docker-compose.yml\" logs --tail 20 db"

sim_was_healthy=0
if sim_healthy; then
  sim_was_healthy=1
fi

if [ "$TS_MODE" = "wokwi" ]; then
  say "2/$TOTAL_STEPS Wokwi ESP32 firmware binaries (wokwi-truck, wokwi-car-a, wokwi-car-b)"
  need_fw_build=0
  for env_name in wokwi-truck wokwi-car-a wokwi-car-b; do
    if [ ! -f "$ROOT/firmware/esp32/.pio/build/$env_name/firmware.bin" ] || [ ! -f "$ROOT/firmware/esp32/.pio/build/$env_name/firmware.elf" ]; then
      need_fw_build=1
    fi
  done
  if [ "$need_fw_build" = "1" ]; then
    say "    building missing Wokwi ESP32 firmware images..."
    "$ROOT/scripts/wokwi.sh" build || die "failed to build Wokwi ESP32 firmware images"
  else
    say "    all 3 Wokwi ESP32 firmware images present (NO local native firmware)"
  fi
else
  say "2/$TOTAL_STEPS firmware host build (explicit LOCAL_FW test mode, native)"
  if [ "$sim_was_healthy" = "1" ] && [ -x "$ROOT/firmware/host/build/tsdevice" ]; then
    say "    firmware binary present and simulator running (skipped rebuild)"
  else
    need_cmd make "install Xcode Command Line Tools"
    make -s -C "$ROOT/firmware/host" build/tsdevice || die "failed to build native firmware host binary"
  fi
fi

say "3/$TOTAL_STEPS cloud server (Spring Boot, :8080)"
if server_healthy; then
  refresh_pid_from_port server 8080 'truckshield-server'
  say "    already running (healthy)"
else
  check_port_owner 8080 'truckshield-server' "Spring Boot server"
  if [ -f "$RUN/server.pid" ]; then
    p="$(cat "$RUN/server.pid" 2>/dev/null || true)"
    if [ -n "$p" ] && printf '%s\n' "$(pid_cmd "$p")" | grep -q 'truckshield-server'; then
      say "    cleaning stale/unhealthy server process (PID $p)"
      stop_pid "$p"
    fi
    rm -f "$RUN/server.pid"
  fi
  stop_matching_port_pids 8080 'truckshield-server'
  wait_port_free 8080
  if [ ! -f "$ROOT/server/target/truckshield-server-1.0.0.jar" ]; then
    need_cmd mvn "install Maven to build server JAR"
    say "    building Spring Boot JAR..."
    (cd "$ROOT/server" && mvn -q -DskipTests package) || die "Maven build failed"
  fi
  spawn_detached "$ROOT/server" "$RUN/server.log" "$RUN/server.pid" java -jar target/truckshield-server-1.0.0.jar
fi

say "4/$TOTAL_STEPS simulator stack (broker :1883/:9001, radio, engine :8790, recorder${TS_LIVE:+, wokwi-bridge})"
if [ "$sim_was_healthy" = "1" ]; then
  if [ ! -f "$RUN/sim.pid" ] || ! kill -0 "$(cat "$RUN/sim.pid" 2>/dev/null || true)" 2>/dev/null; then
    sim_p="$(pgrep -f "src/run-all\.ts" | head -n 1 || true)"
    [ -n "$sim_p" ] && printf '%s\n' "$sim_p" > "$RUN/sim.pid"
  fi
  say "    already running (healthy; preserving active scenario)"
else
  [ -d "$ROOT/sim/node_modules" ] || (cd "$ROOT/sim" && npm install --silent) || die "npm install failed in sim/"
  if [ -n "$(port_pids 1883)$(port_pids 9001)$(port_pids 8790)" ] || pgrep -f "$ROOT/sim/src/" >/dev/null 2>&1 || pgrep -f "$ROOT/firmware/host/build/tsdevice" >/dev/null 2>&1 || [ -f "$RUN/sim.pid" ]; then
    say "    cleaning stale/previous simulator processes"
  fi
  cleanup_stale_sim
  if [ "$TS_MODE" = "wokwi" ]; then
    TS_LIVE="$TS_LIVE" TS_AUTOPLAY="${TS_AUTOPLAY:-0}" spawn_detached "$ROOT/sim" "$RUN/sim.log" "$RUN/sim.pid" "$ROOT/sim/node_modules/.bin/tsx" "$ROOT/sim/src/run-all.ts"
  else
    env -u TS_LIVE TS_AUTOPLAY="${TS_AUTOPLAY:-0}" spawn_detached "$ROOT/sim" "$RUN/sim.log" "$RUN/sim.pid" "$ROOT/sim/node_modules/.bin/tsx" "$ROOT/sim/src/run-all.ts"
  fi
fi

say "5/$TOTAL_STEPS web app (Vite, :5199)"
if web_healthy; then
  refresh_pid_from_port web 5199 "$ROOT/web/"
  say "    already running (healthy)"
else
  check_port_owner 5199 "$ROOT/web/" "Vite web app"
  if [ -f "$RUN/web.pid" ]; then
    p="$(cat "$RUN/web.pid" 2>/dev/null || true)"
    if [ -n "$p" ] && printf '%s\n' "$(pid_cmd "$p")" | grep -Eq "$ROOT/web/|vite|npm run dev"; then
      say "    cleaning stale/unhealthy web process (PID $p)"
      stop_pid "$p"
    fi
    rm -f "$RUN/web.pid"
  fi
  stop_matching_port_pids 5199 "$ROOT/web/"
  wait_port_free 5199
  [ -d "$ROOT/web/node_modules" ] || (cd "$ROOT/web" && npm install --silent) || die "npm install failed in web/"
  spawn_detached "$ROOT/web" "$RUN/web.log" "$RUN/web.pid" npm run dev
fi

wait_http http://127.0.0.1:8080/actuator/health "server" 120 '"status":"UP"' "$RUN/server.log"
wait_http http://127.0.0.1:9001/ "broker" 30 'truckshield broker ok' "$RUN/sim.log"
wait_http http://127.0.0.1:8790/api/health "engine" 60 '"ok":true' "$RUN/sim.log"
wait_http http://127.0.0.1:5199/ "web" 60 'TruckShield' "$RUN/web.log"
wait_http http://127.0.0.1:8080/api/status "server MQTT ingest" 20 '"mqttConnected":true' "$RUN/server.log"

"$ROOT/scripts/health.sh"
open_dashboard_if_needed

if [ "$TS_MODE" = "wokwi" ]; then
  say "6/$TOTAL_STEPS live Wokwi ESP32 boards in VS Code ($TS_LIVE)"
  autostart_args=(--devices "$TS_LIVE" --wait "${TS_WOKWI_WAIT_S:-120}")
  [ "${TS_WOKWI_FORCE_RESTART:-0}" = "1" ] && autostart_args+=(--force-restart)
  if ! node "$ROOT/scripts/wokwi-autostart.mjs" "${autostart_args[@]}"; then
    die "live Wokwi startup incomplete: one or more boards did not connect (NO local fallback applied). Fix the reported board above and re-run ./launch."
  fi
fi

if info="$(sim_state_info)"; then
  IFS='|' read -r run_id sc_id st active_live has_local has_wokwi live_ready <<< "$info"
  if [ "$TS_MODE" = "wokwi" ]; then
    req_live="$(normalize_csv "$TS_LIVE")"
    if [ "$live_ready" != "$req_live" ] || [ "$has_local" = "1" ] || pgrep -f "$ROOT/firmware/host/build/tsdevice" >/dev/null 2>&1; then
      die "post-check failed: expected live Wokwi ($req_live) with 0 local firmware, got ready=${live_ready:-none} hasLocal=$has_local"
    fi
    say "ready: run=$run_id scenario=$sc_id status=$st firmware=LIVE_WOKWI($live_ready) [0 native tsdevice]"
  else
    say "ready: run=$run_id scenario=$sc_id status=$st firmware=LOCAL_FW (explicit test mode)"
  fi
else
  die "unable to read simulator state after startup"
fi

cat <<MSG

  Observer        http://127.0.0.1:5199/
  Patrol          http://127.0.0.1:5199/patrol.html
  Phone (PWA)     http://127.0.0.1:5199/phone.html?rx=CAR-B
  Comparison      http://127.0.0.1:5199/compare.html
  Video director  http://127.0.0.1:5199/director.html
  Server health   http://127.0.0.1:8080/actuator/health
  Engine health   http://127.0.0.1:8790/api/health
  Logs            $RUN/*.log      Stop: ./scripts/stop.sh
MSG

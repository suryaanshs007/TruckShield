#!/usr/bin/env bash
# Full test suite: firmware unit tests (ASan/UBSan), server unit tests, typechecks, web unit tests,
# web production build, and the integrated scenario trials (needs scripts/start.sh running).
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
fail=0
step() { printf '\n\033[1m== %s\033[0m\n' "$1"; shift; if "$@"; then echo "-> PASS"; else echo "-> FAIL"; fail=1; fi; }
step "firmware core tests"      make -s -C "$ROOT/firmware/host" test
step "server unit tests"        bash -c "cd '$ROOT/server' && mvn -q test"
step "simulator typecheck"      bash -c "cd '$ROOT/sim' && npx tsc --noEmit -p ."
step "web typecheck + unit"     bash -c "cd '$ROOT/web' && npx tsc --noEmit -p . && npx tsx --test test/*.test.ts"
step "web production build"     bash -c "cd '$ROOT/web' && npx vite build --logLevel error"
step "wokwi circuits vs firmware pins" node "$ROOT/scripts/validate-wokwi.mjs"
if [ -x "$ROOT/.tools/pio-venv/bin/pio" ]; then
  step "ESP32 firmware build (5 envs)" bash -c "cd '$ROOT/firmware/esp32' && PLATFORMIO_CORE_DIR='$ROOT/.tools/platformio' '$ROOT/.tools/pio-venv/bin/pio' run -s -e wokwi-truck -e wokwi-car-a -e wokwi-car-b -e hw-truck -e hw-receiver"
else
  echo "(PlatformIO not installed in .tools: skipping ESP32 build; see docs/WOKWI.md)"
fi
if curl -fsS --max-time 2 http://127.0.0.1:8790/api/health >/dev/null; then
  step "api e2e (ingest, dedupe, ack, isolation)" bash -c "cd '$ROOT/sim' && npx tsx src/e2e-api.ts"
  step "wokwi bridge allowlist + cell gate (fake board)" bash -c "cd '$ROOT/sim' && npx tsx src/e2e-wokwi-bridge.ts"
  step "mute all sounds e2e (browser, engine, MQTT, firmware)" bash -c "cd '$ROOT/web' && node scripts/e2e-mute.mjs"
  step "integrated scenario trials (9 scenarios + negative controls)" bash -c "cd '$ROOT/sim' && npx tsx src/trials.ts ${TRIALS:-}"
else
  echo "(stack not running: skipping e2e and integrated trials; run TS_MODE=local scripts/start.sh first)"; fail=1
fi
exit $fail

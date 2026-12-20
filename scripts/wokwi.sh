#!/usr/bin/env bash
# Build the three Wokwi firmware images and print how to run them live against the local stack.
#   scripts/wokwi.sh build           pio run for wokwi-truck, wokwi-car-a, wokwi-car-b (project-local PlatformIO)
#   scripts/wokwi.sh check           static circuit/pin validation (96 checks) + wokwi-cli lint (no account needed)
#   scripts/wokwi.sh open            open all 3 Wokwi board folders in separate new VS Code windows
# Wokwi for VS Code 5.x bundles the Private IoT Gateway automatically -> host.wokwi.internal:1883 (local broker).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PIO="$ROOT/.tools/pio-venv/bin/pio"
WCLI="$ROOT/.tools/bin/wokwi-cli"
VSCODE="/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"
lint_all() {
  if [ -x "$WCLI" ]; then
    for d in wokwi/truck-unit wokwi/car-receiver-a wokwi/car-receiver-b; do
      "$WCLI" lint "$ROOT/$d"
    done
  fi
}
case "${1:-build}" in
  build)
    if [ ! -x "$PIO" ]; then
      echo "PlatformIO not found. Install project-locally:"
      echo "  uv venv --python 3.12 $ROOT/.tools/pio-venv && uv pip install --python $ROOT/.tools/pio-venv/bin/python platformio==6.2.0"
      exit 1
    fi
    cd "$ROOT/firmware/esp32"
    PLATFORMIO_CORE_DIR="$ROOT/.tools/platformio" "$PIO" run -e wokwi-truck -e wokwi-car-a -e wokwi-car-b
    node "$ROOT/scripts/validate-wokwi.mjs" | tail -1
    lint_all
    cat <<MSG

Built. To run all 3 live boards interactively (labelled LIVE WOKWI; no silent fallback):
  1. TS_LIVE=TRUCK-01,CAR-A,CAR-B scripts/start.sh
  2. scripts/wokwi.sh open   (opens 3 separate VS Code windows: truck-unit, car-receiver-a, car-receiver-b)
  3. In each VS Code window, press F1 -> "Wokwi: Start Simulator" (bundled Private IoT Gateway routes
     host.wokwi.internal:1883 to the local broker automatically).
MSG
    ;;
  check)
    node "$ROOT/scripts/validate-wokwi.mjs"
    lint_all
    ;;
  open)
    if [ ! -x "$VSCODE" ]; then
      echo "VS Code CLI not found at $VSCODE"
      exit 1
    fi
    "$VSCODE" -n "$ROOT/wokwi/truck-unit"
    "$VSCODE" -n "$ROOT/wokwi/car-receiver-a"
    "$VSCODE" -n "$ROOT/wokwi/car-receiver-b"
    ;;
  start)
    node "$ROOT/scripts/wokwi-autostart.mjs" "${@:2}"
    ;;
  *) echo "usage: scripts/wokwi.sh [build|check|open|start]"; exit 2 ;;
esac

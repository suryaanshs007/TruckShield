# Wokwi Circuits, Firmware Builds & Live Three-Board Procedure

TruckShield compiles **one shared C++17 core** (`firmware/lib/TruckShieldCore`) into:
- **ESP32 firmware for Wokwi** (`wokwi-truck`, `wokwi-car-a`, `wokwi-car-b`),
- **ESP32 firmware for real SX1276 + NEO-6M hardware** (`hw-truck`, `hw-receiver`), and
- **Native host binary** (`firmware/host/build/tsdevice`), which powers the credential-free local mode using the exact same state machine, packet codec, route projection, relay backoff/cancellation, and data-mule logic.

## 1. Three Wokwi Projects

| Project Folder (VS Code Root) | Device ID | Role | Key Parts | PlatformIO Env |
|---|---|---|---|---|
| `wokwi/truck-unit/` | `TRUCK-01` | Truck unit | ESP32 DevKitC v4, SSD1306 OLED (`0x3c`), 16-pixel NeoPixel ring (strobe, GPIO4), photoresistor LDR module (GPIO34), push button (manual breakdown, GPIO27), NETWORK slide switch (GPIO26, defaults HIGH/ON) | `wokwi-truck` |
| `wokwi/car-receiver-a/` | `CAR-A` | Car receiver (relay + mule) | ESP32 DevKitC v4, SSD1306 OLED (`0x3c`), common-cathode RGB LED + 220 Ω resistors (GPIO25/33/32), buzzer (GPIO18), NETWORK slide switch (GPIO26, defaults HIGH/ON) | `wokwi-car-a` |
| `wokwi/car-receiver-b/` | `CAR-B` | Car receiver (target) | Same as `car-receiver-a` | `wokwi-car-b` |

## 2. Building & Validating Without Any Account

```bash
# Static circuit/pin check (96 assertions across all 3 projects) + wokwi-cli lint
scripts/wokwi.sh check

# Build all 3 Wokwi firmware images (and 2 hardware images via test.sh)
scripts/wokwi.sh build
```

Project-local tooling under `.tools/`:
- PlatformIO: `.tools/pio-venv/bin/pio` (core dir `.tools/platformio`)
- Official Wokwi CLI (`v0.29.1`, darwin-arm64): `.tools/bin/wokwi-cli` (used for offline `wokwi-cli lint` and headless CI when `WOKWI_CLI_TOKEN` is exported)

## 3. Comparing Live Wokwi Paths (Verified Against Official Wokwi Docs)

| Path | Interactive Circuit Visuals? | Local Private IoT Gateway (`host.wokwi.internal:1883`)? | Minimum Account / License | Simultaneous 3 Boards |
|---|---|---|---|---|
| **Wokwi for VS Code 5.x (Recommended)** | **Yes** — full interactive OLED, NeoPixel strobe, RGB LED, buzzer, push button, slide switch | **Yes, bundled automatically** (`engine.wasm` built-in `wokwigw` — no external daemon and no `gateway = true` key in `wokwi.toml`) | **Free 30-day renewable personal license** for open-source projects via `F1 → Wokwi: Request a New License` (`wokwi.com/license`) — no purchase needed | **3 separate VS Code windows** (`code -n wokwi/<project>`), one per board folder |
| **Wokwi Web Browser (`wokwi.com`)** | **Yes** | Only with standalone `wokwigw` daemon (`ws://localhost:9011`, Chrome/Firefox/Edge, not Safari) + **paid Hobby/Hobby+/Pro plan**. Free tier uses Public Gateway only (requires public-broker bridge). | Free (public broker bridge) or **Paid Hobby (€7/mo)** for Private IoT Gateway | 3 separate browser tabs |
| **`wokwi-cli` (`WOKWI_CLI_TOKEN`)** | **No** — headless cloud simulation (serial stdout + optional single-part `--screenshot-part` PNG) | **No** — runs on Wokwi cloud servers with no local Private IoT Gateway; cannot reach `host.wokwi.internal:1883` directly (requires public-broker build) | Free Wokwi account + `WOKWI_CLI_TOKEN` from `wokwi.com/dashboard/ci` (50 free CI min / 30 days, 5 min max/session) | 3 parallel CLI processes (headless only) |

> **Why 3 separate VS Code windows?** Wokwi for VS Code 5.x's multi-board `[[mcu]]` mode supports at most **2** ESP32-family boards in one circuit, and Wi-Fi forwarding supports at most **1** Wi-Fi board per circuit. Opening each `wokwi/<project>` folder in its own VS Code window gives all 3 ESP32s independent virtual Wi-Fi connections through the bundled Private IoT Gateway to `host.wokwi.internal:1883` (`127.0.0.1:1883`).

## 4. Automatic Three-Board Live Launch in VS Code on macOS (Default `./launch`)

Running `./launch` (or clicking **Launch TruckShield** in T3 Code) now defaults to **live 3-board Wokwi mode (`TS_MODE=wokwi`, `TS_LIVE=TRUCK-01,CAR-A,CAR-B`)** with **zero native `tsdevice` processes**:

1. Starts/verifies PostGIS, checks that all 3 compiled Wokwi ESP32 binaries exist (building via `scripts/wokwi.sh build` if missing), starts Spring Boot (`:8080`), transitions any prior `LOCAL_FW` simulator session to live Wokwi (`broker :1883/:9001`, `radio`, `engine :8790`, `wokwi-bridge`, `recorder`), starts Vite (`:5199`), and opens the Observer (`http://127.0.0.1:5199/`).
2. Runs `scripts/wokwi-autostart.mjs`, which starts **each board in its own small, dedicated VS Code instance** (`--user-data-dir ~/.truckshield/wokwi-boards/<board>`), launched with Chromium's background/occlusion throttling disabled (`--disable-renderer-backgrounding --disable-background-timer-throttling --disable-backgrounding-occluded-windows`). Your normal VS Code instance and its windows are never touched.
   - **Why:** the Wokwi simulator runs in a wokwi.com iframe inside the VS Code window. When the browser (dashboard) covers ordinary VS Code windows, macOS/Chromium throttles them and the simulated ESP32s practically stop (measured: LDR telemetry every 2.2 s while visible, then ~100 s gaps, no tick acks, MQTT keep-alive timeouts). One instance per board, rather than three windows in one instance, because Chromium hosts same-site iframes in **one shared renderer process**: the three simulators then share one CPU thread (measured ~3.5 lockstep ticks/s vs ~6–10 with separate instances).
   - The Wokwi license is linked into each board profile **once** by copying only the still-encrypted `wokwiLicense` entry from your default VS Code profile (never decrypted). If that is not possible, the board window shows Wokwi's normal license prompt.
   - The narrowly scoped local helper extension (`tools/wokwi-autostart`, `truckshield-local.truckshield-wokwi-autostart`) activates only in `wokwi/truck-unit`, `wokwi/car-receiver-a`, `wokwi/car-receiver-b` of this repository **and** only inside that board's dedicated instance (`.run/wokwi-instance.json`). In any other VS Code instance it is dormant. It never bypasses **Workspace Trust**: an untrusted window is reported as `AWAITING_TRUST` and starts as soon as you click Trust.
   - Already-open board windows are reused (no duplicates); boards that are already live are left running. Requests go through `.run/wokwi-board-triggers/<id>.json`, state comes back through `.run/wokwi-board/<id>.json`.
3. Waits with bounded progress (`TS_WOKWI_WAIT_S=120`) until every board is **LIVE = hello + a fresh roundtrip through the real firmware**: the engine sends `sim/ping/<id>` every 2 s in every state (waiting, ready, paused, running) and the firmware answers `sim/pong/<id>` with its current run id. A hello alone never counts; a board that stops answering for 8 s is marked `STALE` (also while paused) and recovers automatically when it answers again.
4. **No native fallback, ever, in live mode:** if a board is not live in time, `./launch` exits non-zero with per-board diagnostics (`AWAITING_TRUST`, `SIM_STARTING`, `MQTT_UP_WAIT_HELLO`, `HELLO_WAIT_ROUNDTRIP`, `EXTHOST_HUNG`, ...) and the exact action needed. The engine refuses the `fallback` control in live mode (HTTP 409) and the Observer hides that button; only `TS_ALLOW_FALLBACK=1` re-enables it.

Run-time guarantees for live boards:
- **True lockstep.** The scenario clock never advances without an ack from every live board. A missing ack marks the board `STALE` and **holds** the run; the tick input is re-sent every 2 s and the firmware re-acks duplicates without re-running them, so a board that reconnects resumes exactly where it was.
- **One firmware instance per device.** The broker accepts a `ts-wokwi-<id>-*` connection only if its Wokwi gateway (extension-host process) belongs to a TruckShield board instance (checked by process ancestry), so a stale copy left open in another VS Code window can never join; a reconnecting board replaces its own previous session.
- **Self-recovery.** If a board window's extension host hangs (observed once: the vendor Wokwi gateway spun at 100% CPU after a broker restart), `./launch` restarts only that extension host (verified to belong to the TruckShield instance); VS Code brings it back and the helper restarts the simulator.
- Firmware: `loop()` yields (`delay(1)`) so Wokwi can fast-forward idle time, TCP_NODELAY on the MQTT socket, and the scenario clock is reset on every new run.

Manual commands:
- Force-restart all 3 boards in-place: `./launch --force-restart`
- Build & lint firmware: `./scripts/wokwi.sh build` / `./scripts/wokwi.sh check` (a running simulator keeps the firmware it was started with; use `--force-restart` after a rebuild)
- Quit the board instances: close their three VS Code windows (they are separate apps in the Dock named Visual Studio Code).
- Uninstall the local helper extension: `"/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" --uninstall-extension truckshield-local.truckshield-wokwi-autostart`; board profiles live in `~/.truckshield/wokwi-boards/` and can be deleted.

### Optional Path B: Public Broker Bridge (Browser Free Tier or Headless `wokwi-cli`)

If running without VS Code's bundled Private IoT Gateway:
1. Choose a random namespace `TS_WOKWI_NS` (`ts-<16+ hex>`) and a public MQTT broker `TS_WOKWI_BROKER` (only synthetic scenario data traverses this link — never credentials or real user data).
2. Rebuild with `TS_WOKWI_BROKER` and `TS_WOKWI_NS` exported (`firmware/esp32/platformio.ini` embeds both).
3. Run `npx tsx sim/src/wokwi-bridge.ts --devices TRUCK-01,CAR-A,CAR-B --broker mqtt://<broker>:1883 --ns "$TS_WOKWI_NS" --public`.

## 5. Explicit Local-Firmware Test Mode (`--local` / `TS_MODE=local`)

For deterministic headless regression testing (`scripts/test.sh`, multi-seed `trials.ts`), run:
```bash
./launch --local           # or: TS_MODE=local ./scripts/start.sh
```
This spawns `firmware/host/build/tsdevice` natively (shared `TruckShieldCore` C++ library) and is explicitly labelled **`LOCAL FW`**. Running `./launch` without `--local` automatically transitions back to live 3-board Wokwi.

## 6. Buzzer Mute Over Firmware (`sim/mute`)

Pressing **Mute all sounds** (or `M`) in any browser view sends `POST /engine/api/control { "action": "mute", "muted": true }`, which publishes a **retained** MQTT message on `sim/mute` (and forwards it via `wokwi-bridge.ts` to `<ns>/sim/mute` for connected Wokwi boards):
- Connected Wokwi boards immediately call `noTone(PIN_BUZZ)` to cut any sounding beep, suppress future `tone()` calls while muted, keep driving the RGB LED + OLED visual warnings, and acknowledge on `obs/<id>/mute`.
- Late-joining boards receive the retained `sim/mute` state upon MQTT subscribe.

## 7. External Simulator Limitations

- **LoRa & cellular are simulated over MQTT**, not RF. Range (1.5 km), airtime, collisions, latency, and packet loss are enforced by `sim/src/radio-sim.ts`; cellular availability is enforced by both the firmware `NETWORK` slide switch (`PIN_NET`) and `wokwi-bridge.ts`.
- **Execution speed**: simulated ESP32s are slower than real silicon. With one unthrottled instance per board, a lockstep tick (engine → bridge → Wokwi gateway → webview → firmware → ack) takes ~70–90 ms at p50 (measured with the browser in front), so the scenario runs at roughly 0.5–1× real time depending on machine load; it never skips firmware. Avoid `speed=0` (uncapped) with live boards. Deterministic multi-seed trials use `--local` (`tsdevice`).
- **Unconnected Wokwi UI**: If an external Wokwi browser tab is disconnected from the local MQTT bridge, the dashboard's Mute toggle cannot silence that tab's audio; use the browser tab's mute button in that case.

# Parked-Truck Shield (TruckShield)

![TruckShield tracking Car A on NH48 with the truck’s amber strobe active and the paired phone warning of a stopped truck 33 metres ahead](docs/truckshield-car-a.png)

**IIT Madras CoERS Road Safety Hackathon 2027 — Theme 1 (Safer Speeds on Rural Roads and Highways)**

> **The story in one sentence:** A stopped truck warns a car beyond direct radio range because another vehicle passes the message back, even when all three have lost mobile service.

TruckShield is a runnable, end-to-end software-and-firmware proof of concept combining **shared ESP32 C++17 firmware** (with 3 validated Wokwi circuits + credential-free native host build), a **range-limited radio & scenario simulator**, a **Spring Boot (Java 21) + PostGIS + MQTT + STOMP cloud backend**, a **3D MapLibre + Three.js Observer dashboard**, an **isolated Highway Patrol dashboard**, an **iPhone 15-framed Phone PWA**, a **matched 3D kinematic stopping comparison**, and a **frame-exact 2-minute video capture pipeline**.

---

## Quickstart (One Command, Live 3-Board Wokwi Default)

**Prerequisites:** Docker Desktop, Java 21 + Maven, Node.js 20+, VS Code with official **Wokwi Simulator (`wokwi.wokwi-vscode` 5.x)** and activated personal license (free open-source license via `Wokwi: Request a New License`). For `--local` native test mode: C++17 compiler (`clang++`/`g++`).

```bash
# 1. Default live Wokwi launch (also used by the T3 Code "Launch TruckShield" script):
#    Starts/verifies Docker/PostGIS, Spring Boot API (:8080), MQTT broker (:1883/:9001),
#    engine (:8790) + wokwi-bridge, and Vite web app (:5199); opens the Observer dashboard;
#    then opens, STARTS, and verifies all three live Wokwi ESP32 boards in VS Code
#    (TRUCK-01, CAR-A, CAR-B) with ZERO native local firmware processes:
./launch

# Explicit separate local-firmware test mode (native tsdevice; deterministic regression trials):
./launch --local          # or: TS_MODE=local ./scripts/start.sh

# 2. Verify every component (and live board connection status) at any time
./scripts/health.sh
./scripts/health.sh --require-live

# 3. Run the entire test suite (start with TS_MODE=local ./scripts/start.sh for headless trials)
./scripts/test.sh

# 4. Stop all background services cleanly
./scripts/stop.sh
```

> **Idempotent & safe re-runs:** Running `./launch` (or the **Launch TruckShield** T3 Code project script) transitions any existing `LOCAL_FW` session to live 3-board Wokwi (`TRUCK-01,CAR-A,CAR-B`), resumes already-healthy live Wokwi sessions without duplicating VS Code windows or browser tabs, restarts stopped/stale boards in-place via the narrowly scoped local VS Code helper (`tools/wokwi-autostart`, respecting Workspace Trust), and exits non-zero with exact per-board diagnostics if any board fails to connect (no automatic native fallback). Use `./launch --open`, `./launch --no-open` (`TS_NO_OPEN=1`), `./launch --force-restart`, or `./launch --local`. `./scripts/start.sh` remains the underlying startup script.

| View | URL | Role & Data Boundary |
|---|---|---|
| **Observer** | `http://127.0.0.1:5199/` | 3D NH48 corridor, live firmware OLED/LED/strobe/buzzer mimics, receipt-driven radio arcs, operator panel, embedded phone |
| **Highway Patrol** | `http://127.0.0.1:5199/patrol.html` | **Strictly isolated**: consumes only Spring Boot REST + STOMP (`/topic/hazards`, `/topic/alerts`) — zero access to simulator/radio telemetry |
| **Phone PWA** | `http://127.0.0.1:5199/phone.html?rx=CAR-B` | iPhone 15-style frame driven by labelled simulated BLE receiver bridge (`bridge/<rx>`), live countdown, clearance, stale-cache guard |
| **Matched Comparison** | `http://127.0.0.1:5199/compare.html` | Synchronised 3D dry/wet kinematic comparison using recorded Car B receipt distance (`shared/physics.ts`) |
| **Video Director** | `http://127.0.0.1:5199/director.html` | Interactive preview & headless capture entrypoint for the 120 s (20/70/30) product video |

Helper scripts:
- `./scripts/reset.sh [scenario] [seed]` — reset world and server demo state (`relay-main`, `no-relay`, `opposite`, `safe-stop`, `jam`, `dense`, `loss-5`, `loss-20`, `faults`).
- `./scripts/seed.sh` — record a fresh hero run (`relay-main`, seed 48) including a real REST patrol acknowledgement.
- `./scripts/wokwi.sh [build|check]` — compile Wokwi ESP32 binaries via project-local PlatformIO and run the 93-check circuit/pin validator.

---

## Key Proof: Hero Run (`relay-main`, seed 48)

Recordings and run logs stay local. To recreate the demonstration on a fresh clone, start with `./launch --local`, run `./scripts/seed.sh` in a second terminal and open `http://127.0.0.1:5199/director.html?run=RUN_ID` using the printed run ID. Historical run IDs in the documentation refer to the original test machine.

In the original recorded run (**14/14 checks PASS**):
1. **All cellular links drop at `T+0.1 s`** (before the truck stops) inside the modelled NH48 NB dead zone (`3.0`–`11.6 km`).
2. **`TRUCK-01` stops on the left shoulder at NB 10.8 km** in darkness (`21:40 IST`). After 3 consecutive GPS fixes `< 2 km/h` (`T+42 s`) and 5 s provisional dwell (`T+45 s`), firmware transitions to `PROVISIONAL`, fires local `CAUTION` strobe, and broadcasts a 51-byte radio packet (SF9 airtime `328.7 ms`). At `T+60 s` (20 s dwell outside safe zones), firmware escalates to `HAZARD` with `FULL` strobe.
3. **Range-limited multi-hop relay (`1.5 km` modelled range):** At first transmit (`T+45 s`), `CAR-A` is **`1,257 m`** behind the truck (in range) and `CAR-B` is **`2,401 m`** behind (outside direct range).
   - `TRUCK-01 → CAR-A`: direct hop 0 at `T+45.5 s` (`1,255 m`, `476 ms` latency). `CAR-A` alerts driver and schedules backoff relay.
   - `CAR-A → CAR-B`: hop 1 relay at `T+46.3 s → T+46.8 s` (`1,141 m` A→B, **`2,359 m`** truth / **`2,379 m`** firmware route distance from truck). `CAR-B` warns via RGB LED, buzzer, and paired Phone PWA via simulated BLE bridge.
4. **Patrol isolation & delayed data-mule upload:** Zero cloud messages exist while all devices are offline. At `T+178.8 s`, `CAR-A` leaves the dead zone and its paired phone uploads the queued `HAZARD` incident (`held 112.3 s`) once on `v1/mule/CAR-A`. Patrol receives one `LATE_REPORT` showing both detection (`21:40:40 IST`) and receipt (`21:42:58 IST`) timestamps and acknowledges it via `POST /api/alerts/1/ack`.
5. **Clearance:** At `T+245 s`, after `TRUCK-01` moves `> 10 km/h` for 10 s, firmware broadcasts `CLEARED` (rev 3) and turns off the strobe; `CAR-B` uploads the clearance (`T+247.8 s`).

---

## Audio & Presenter Override ("Mute All Sounds")

- **Zero narration, zero TTS, zero spoken driver alerts, zero narrative captions, and zero explainer slides** appear anywhere in the app or captured video — the presenter narrates live.
- An accessible **Mute / SOUND MUTED** toggle (keyboard shortcut **`M`**) is visible across every interactive view (Observer including clean mode, Patrol, Phone desktop & mobile, Comparison, Director).
- Muting immediately cuts sounding chimes/buzzers, drops future requests (never queues audio for unmute), persists across reloads/resets/view switches, and publishes retained `sim/mute` so local firmware and connected Wokwi boards execute `noTone(PIN_BUZZ)` while keeping all visual warnings active.

---

## Architecture & Repository Layout

```text
├── docker-compose.yml        # PostGIS 17 (127.0.0.1:55432) + optional Mosquitto profile
├── firmware/
│   ├── lib/TruckShieldCore/  # Shared C++17 core: state machine, 51 B CRC-16 packet, road model, relay/mule
│   ├── esp32/                # PlatformIO sketch (5 envs: wokwi-truck/car-a/car-b, hw-truck/receiver)
│   ├── host/                 # Native host binary (tsdevice) running identical TruckShieldCore
│   └── test/                 # 73 ASan/UBSan C++ unit tests
├── wokwi/                    # 3 complete Wokwi projects (truck-unit, car-receiver-a, car-receiver-b)
├── server/                   # Spring Boot 3.5 (Java 21), Flyway + PostGIS, Paho MQTT, STOMP WS, TomTom hook
├── sim/                      # Embedded Aedes MQTT broker, radio-sim, device-host, scenario-engine,
│                             # wokwi-bridge, recorder, analyzer, trials & E2E runners
├── shared/                   # Shared TS types, route projection, kinematic physics, phone alert policy, scenarios
├── web/                      # React 18 + TS + Vite: MapLibre GL JS + Three.js 3D models, Observer, Patrol,
│                             # Phone PWA, Matched Comparison, Video Director, capture & mute E2E scripts
├── data/nh48/                # Real OpenStreetMap NH48 corridor geometry (26.4 km NB/SB) + 19 safe zones
├── scripts/                  # One-command start, stop, health, reset, seed, test, wokwi build/validate
└── docs/                     # WOKWI.md, ASSUMPTIONS.md, LIMITATIONS.md, BOM.md, DEMO.md, TESTS.md
```

---

## Documentation Index

- **[docs/DEMO.md](docs/DEMO.md)** — Live demo runbook, keyboard shortcuts, mute toggle behaviour, and 20/70/30 video breakdown.
- **[docs/WOKWI.md](docs/WOKWI.md)** — Compiling & running the 3 Wokwi circuits (Private IoT Gateway vs public broker), `TS_LIVE` mode, explicit fallback, and Wokwi limitations.
- **[docs/TESTS.md](docs/TESTS.md)** — Complete unit, E2E, mute, Wokwi validation, and 9-scenario integrated trial evidence.
- **[docs/ASSUMPTIONS.md](docs/ASSUMPTIONS.md)** — Exact kinematic formulas, dry/wet constants, obstruction geometry, and worked hero-run outcomes.
- **[docs/BOM.md](docs/BOM.md)** — Prototype BOM, deployment cost tiers (Tier 0 / 1 / 2), and verified ESP32 GPIO pinout.
- **[docs/LIMITATIONS.md](docs/LIMITATIONS.md)** — Honest simulator boundaries, unbuilt hardware items, and Indian regulatory checks required before road pilot.
- **[data/nh48/ATTRIBUTION.md](data/nh48/ATTRIBUTION.md)** — OpenStreetMap (ODbL 1.0), optional TomTom Traffic Flow API, and self-hosted font licences (SIL OFL 1.1).

---

## Optional Live Traffic Calibration (TomTom)

By default, no API keys are required and traffic is labelled **`traffic synthetic`** (offline seeded night profile). To calibrate background speeds against live NH48 segment flow, set `TOMTOM_API_KEY` on the Spring Boot server process only (never in frontend code); `TomTomService` fetches flow segment data server-side with a 5-minute in-memory cache and exposes freshness/provider attribution.

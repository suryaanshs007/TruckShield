# Verification & Test Evidence

Run the full automated suite (with `./scripts/start.sh` running) via:

```bash
./scripts/test.sh
```

## 1. Automated Suite Results

| Layer | Command / Script | Result | Coverage |
|---|---|---|---|
| **Shared C++17 firmware core (ASan + UBSan)** | `make -C firmware/host test` | **73 passed, 0 failed** | 51-byte packet codec + CRC-16 + LoRa airtime (SF7 102.7 ms / SF9 328.7 ms), road projection, truck state machine (`MOVING → STOP_CANDIDATE → PROVISIONAL → HAZARD → CLEARED`), safe-zone stop, brief stop, GPS HDOP/jump sanity, manual breakdown override, receiver alerting, dedupe, revision ordering, 30 s TTL expiry, clearance tombstone, opposite carriageway, relay eligibility/backoff/cancellation/3-hop limit, queue detection |
| **Spring Boot server unit tests** | `cd server && mvn test` | **PASS** | `MergePolicyTest` (event/revision/sequence dedupe, clearance preservation, jam flagging), `ReportParserTest`, `TomTomServiceTest` (unconfigured fallback, live Flow Segment JSON parsing, 5-min in-memory cache, freshness fields, no key leakage) |
| **Simulator TypeScript check** | `cd sim && npx tsc --noEmit` | **PASS** | Engine, broker, radio simulator, analyzer, recorder, Wokwi bridge |
| **Web TypeScript + unit tests** | `cd web && npx tsc --noEmit && npx tsx --test test/*.test.ts` | **17 passed, 0 failed** | `audio-gate.test.ts` (6 tests), `phone-logic.test.ts` (6 tests), `physics.test.ts` (5 tests: dry/wet 80 km/h @ 2,379 m, 90 km/h @ 2,000 m `+78 s`, synced 200 m gate zero-offset verification, short receipt `< 200 m`) |
| **Web production build** | `cd web && npx vite build` | **PASS** | All 5 entrypoints (`index`, `patrol`, `phone`, `compare`, `director`) |
| **Wokwi circuit & pin validation + CLI lint** | `scripts/wokwi.sh check` | **96 passed, 0 failed; `wokwi-cli lint` 0 warnings** | All 3 `diagram.json` + `wokwi.toml` files verified against `firmware/esp32/src/main.cpp` `#define PIN_*` macros, supply rails (`net:1 -> 3V3` default HIGH/ON), series resistors, input-only GPIO34, RGB common-cathode polarity, NeoPixel 16-px ring, OLED `0x3C`, valid `wokwi.toml` schema (bundled VS Code Private IoT Gateway -> `host.wokwi.internal`) |
| **ESP32 PlatformIO builds (5 envs)** | `pio run -e wokwi-truck -e wokwi-car-a -e wokwi-car-b -e hw-truck -e hw-receiver` | **PASS** | All 3 Wokwi `.bin`/`.elf` images + 2 hardware SX1276/NEO-6M builds compile cleanly |
| **Cloud API & isolation E2E (+ downtime)** | `cd sim && npx tsx src/e2e-api.ts --downtime` | **18 passed, 0 failed** | MQTT ingest, dedupe, stale-revision rejection, mule merge, scenario-clock ack, 409 double-ack, 400 invalid officer, strict observer/radio/truth/bridge isolation, server stop/restart QoS1 persistent-session redelivery |
| **Wokwi bridge E2E (fake board)** | `cd sim && npx tsx src/e2e-wokwi-bridge.ts` | **7 passed, 0 failed** | Namespaced downlink/uplink allowlist, modelled cellular gate drop + `obs/<id>/violation`, arbitrary topic blocking, retained `sim/mute` forwarding |
| **Mute all sounds E2E** | `cd web && node scripts/e2e-mute.mjs` | **21 passed, 0 failed** | Visible toggle on dashboard/phone, cuts 4 active voices immediately, cross-tab `BroadcastChannel` sync, engine state + retained `sim/mute`, all 3 firmware instances ack `obs/<id>/mute`, dropped requests while muted, survives page reload + engine reset + fresh browser profile, Car B relayed alert + LED + `beep.muted=true` still active while muted, keyboard `M` unmute, zero queued audio on unmute, zero page errors |

## 2. Integrated 9-Scenario Trials (`runs/trials-2026-12-20T12-59-27.json`)

All 9 integrated scenarios run the full stack (PostGIS + Spring Boot + MQTT broker + range-limited radio simulator + native compiled `TruckShieldCore` firmware + recorder + analyzer):

| Scenario | Seed | Verdict | Checks | Car B First Receipt | Radio tx / delivered / dropped / collisions | Purpose |
|---|---|---|---|---|---|---|
| `relay-main` | 48 | **PASS** | 14/14 | hop 1, **2,359 m** truth (2,379 m fw), `t=46.8 s` | 71 / 113 / 0 / 1 | Key proof: dead zone before stop, A@1,257 m relays to B@2,401 m (outside 1.5 km), A uploads at `t=178.8 s`, patrol sees 1 incident, clearance at `t=245 s` |
| `no-relay` | 48 | **PASS** | 8/8 | hop 0, **1,436 m**, `t=106.1 s` | 42 / 30 / 0 / 0 | Negative control: no Car A; B hears nothing while > 1.5 km away; first receipt is direct inside range |
| `opposite` | 48 | **PASS** | 3/3 | hop 0, 1,475 m, `t=84.1 s` *(ignored)* | 29 / 49 / 0 / 0 | Negative control: SB truck; NB cars log opposite carriageway and raise 0 driver alerts |
| `safe-stop` | 7 | **PASS** | 6/6 | none | 0 / 0 / 0 / 0 | Negative control: stop at OSM Bharat Petroleum forecourt → `SAFE_STOP`, 0 radio tx, 0 patrol alerts |
| `jam` | 11 | **PASS** | 8/8 | hop 0, 1,472 m, `t=70.5 s` | 87 / 314 / 0 / 28 | 4-truck queue (`QUEUE`) + `TRUCK-03` manual breakdown button (`HAZARD`, `manual: true`); server flags jam while retaining manual breakdown |
| `dense` | 8 | **PASS** | 15/15 | hop 1, 2,361 m, `t=46.7 s` | 79 / 403 / 0 / 20 | 8 equipped receivers; duplicate suppression, redundant-forward cancellation, hop count ≤ 3 |
| `loss-5` | 5 | **PASS** | 12/12 | hop 1, 2,364 m, `t=46.5 s` | 57 / 89 / 8 / 0 | 5% independent packet loss; 8 drops logged; B still warned beyond direct range |
| `loss-20` | 20 | **PASS** | 12/12 | hop 1, 2,229 m, `t=52.7 s` | 52 / 74 / 14 / 1 | 20% independent packet loss; 14 drops logged; repeated 5 s broadcasts still deliver via relay |
| `faults` | 33 | **PASS** | 16/16 | hop 1, 2,364 m, `t=46.6 s` | 55 / 126 / 0 / 0 | 30% duplicates, 25% reordered revisions, late provisional, 3% CRC corruption, 40 s delayed expired packet; zero double alerts or downgrades |

## 3. Multi-Seed Stress Sweep (`runs/trials-2026-12-20T11-27-19.md`)

An earlier 34-run multi-seed sweep (`relay-main` ×12 seeds, `no-relay` ×6 seeds, `loss-5` ×6 seeds, `loss-20` ×10 seeds) achieved **33/34 PASS**, with **1 honest failure** (`loss-20-s1`, 11/12 checks): under 20% independent loss on seed 1, consecutive drops briefly delayed confirmation/delivery geometry — reported transparently as expected under heavy unacknowledged broadcast loss.

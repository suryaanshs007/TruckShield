# Presenter & Live Demo Guide

TruckShield's live demo and 2-minute product video are built for **live human narration**: there is **no TTS, no synthetic voice, no spoken driver alert, no narrative caption, and no explainer slide** anywhere in the app or captured video. Only functional labels, measurements, source/connectivity chips, and visual warnings appear on screen.

## 1. Quick Launch

```bash
# Start PostGIS, Spring Boot server (:8080), simulator/broker/engine (:8790), and web UI (:5199)
./scripts/start.sh

# Check every service is UP
./scripts/health.sh

# Record a fresh hero run (relay-main, seed 48, with real REST patrol acknowledgement)
./scripts/seed.sh
```

Open the views in separate windows or tabs:
- **Observer (3D corridor, firmware displays, radio log, operator panel):** `http://127.0.0.1:5199/`
- **Highway Patrol (isolated cloud-only dashboard):** `http://127.0.0.1:5199/patrol.html`
- **Phone PWA (iPhone 15-style frame, paired to Car B):** `http://127.0.0.1:5199/phone.html?rx=CAR-B`
- **Matched 3D Comparison (dry/wet toggle):** `http://127.0.0.1:5199/compare.html`
- **2-Minute Product Video Director (interactive preview):** `http://127.0.0.1:5199/director.html`

## 2. Global "Mute All Sounds" Toggle

An accessible **Mute / SOUND MUTED** button (`data-testid="mute-toggle"`, keyboard shortcut **`M`**) is visible on every interactive view (Observer, Patrol, Phone, Comparison, Director):
- Immediately silences any active chime or receiver buzzer tone (cuts oscillators and suspends WebAudio).
- Drops all future sound requests while muted (never queues audio; unmuting never bursts missed tones).
- Synchronises across tabs (`localStorage` + `BroadcastChannel`), survives page reloads and scenario resets, and publishes a **retained** `sim/mute` MQTT message so local firmware and connected Wokwi boards call `noTone(PIN_BUZZ)`.
- All visual warnings (truck strobe, receiver RGB LED, OLED text, phone alert banners, patrol cards) remain 100% active while muted.

## 3. Observer Keyboard Shortcuts

| Key | Action |
|---|---|
| `Space` | Play / Pause scenario clock |
| `M` | Toggle **Mute all sounds** (global across views + firmware) |
| `H` | Hide / show operator sidebars (keeps top source labels + Mute toggle visible) |
| `P` | Toggle embedded paired-phone frame |
| `1` | Overview camera |
| `2` | Range boundary reveal camera |
| `3` | Truck unit close-up with technical callouts |
| `4` | Follow Car B |
| `5` | Car B road-level driver POV |
| `6` | Follow Car A |
| `0` | Free camera |

## 4. Two-Minute Video Sequence (20 s / 70 s / 30 s Split)

The captured video (`media/truckshield-demo-relay-main-s48-20261220-172830.mp4`, 1920×1080 @ 30 fps) follows the hackathon split with live presenter narration cues:

| Video Time | Act | On-Screen View (Zero Narration / Zero Explainer Slides) | What to Explain Live |
|---|---|---|---|
| **0–7 s** | PROBLEM | NH48 Nelamangala–Dobbaspet night corridor overview (`1× real time`) | Real NH48 geometry; unlit trucks stopped on shoulders at night cause fatal rear-end collisions. |
| **7–20 s** | PROBLEM | Road-level night driver POV at 80 km/h, 50 m low-beam sighting, scale stopping-distance bar (`69.3 m` needed vs `50 m` visible → `IMPACT AT 59 KM/H`) | Why low beam leaves too little room to stop at highway speed. |
| **20–30 s** | SOLUTION WORKING | Truck unit close-up with technical callouts (`1×`); cellular already DOWN; firmware transitions `STOP_CANDIDATE → PROVISIONAL`, local strobe fires | 100% local automatic stop detection after 5 s provisional dwell in darkness outside any safe zone — no network required. |
| **30–40 s** | SOLUTION WORKING | Corridor reveal (`PAUSED` at `T+44.95 s`); 1.5 km modelled radio boundary; Car A at 1.26 km (in range), Car B at 2.40 km (outside direct range) | Establish geometry before first packet: Car B cannot hear the truck directly, and patrol has zero reports. |
| **40–55 s** | SOLUTION WORKING | Packet delivery (`0.2× slow motion`); receipt-driven arcs: `TRUCK-01 → CAR-A` (hop 0, 1,255 m, 476 ms) → `CAR-A → CAR-B` (hop 1, 2,359 m from truck, 420 ms) | Firmware owns relay decisions; simulator enforces 1.5 km range; Car B receives warning well outside direct range. |
| **55–75 s** | SOLUTION WORKING | Car B windscreen POV + Car B OLED/LED/buzzer mimic + live iPhone 15-frame Phone PWA (`1×`); warning banner counts down from `2.38 km`, Car B slows | Visual + buzzer + phone alert via labelled simulated BLE bridge; still `No Service` on cellular. |
| **75–90 s** | SOLUTION WORKING | Split view (`2× speed`): Car A exits dead zone, paired phone uploads queued incident (`held 112.3 s`), Patrol dashboard receives single `LATE_REPORT` with both detection (`21:40:40`) and receipt (`21:42:58`) times and acknowledges it | Data-mule backhaul proves patrol isolation: patrol learns only upon real upload, never from simulator telemetry. |
| **90–110 s** | IMPACT | Synchronised 3D matched comparison (zoomed final `200 m` gate, both starting at `80 km/h` at `2,379 m`, zero offset): unwarned enters `200 m` at `80 km/h`, brakes at `16.7 m`, impacts at `59 km/h`; relayed warning (`+104.8 s`) slowed `80→40 km/h` by `2.25 km`, brakes at `33.3 m`, stops `24.3 m` short | Quantified lead time (`+104.8 s` at 80 km/h) and exact braking onset under explicit kinematic assumptions (`docs/ASSUMPTIONS.md`). |
| **110–120 s** | IMPACT | Truck resumes (`T+238–258 s`, `2×`), firmware broadcasts `CLEARED` (rev 3), strobe turns off, Car B uploads clearance, Patrol incident transitions to `CLEARED` | End-to-end lifecycle closes cleanly; speak to pilot roadmap, cost tiers, and required RF field tests. |

## 5. Re-Capturing the Video

```bash
# With scripts/start.sh running:
cd web
# Standard (functional chimes + receiver buzzer tones only, zero speech)
node scripts/capture.mjs --run relay-main-s48-20261220-172830
# Completely silent audio track (--mute)
node scripts/capture.mjs --run relay-main-s48-20261220-172830 --mute
```

## 6. Live Failure-Case Walkthroughs

Use the **Scenario** dropdown in the Observer left rail (or `./scripts/reset.sh <scenario>`):
- `no-relay`: Negative control without Car A — Car B receives nothing while > 1.5 km away; first receipt is direct (hop 0) at ~1.44 km.
- `safe-stop`: Truck pulls into Bharat Petroleum forecourt (OSM NB 5.4 km) → `SAFE_STOP`, zero strobe, zero radio broadcast, zero patrol alert.
- `opposite`: Truck stops on SB carriageway → NB cars hear packet, log opposite carriageway, raise zero alerts.
- `jam`: Four trucks stop in a queue (`QUEUE` caution) while `TRUCK-03` presses manual breakdown button (`HAZARD`, `manual: true`); queue dissolves and `TRUCK-03` remains flagged.
- `loss-20` / `faults`: Packet drops, duplicates, reordered revisions, and expired packets (> 30 s TTL) handled cleanly without duplicate alerts or stale-revision downgrades.

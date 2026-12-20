# Kinematic Comparison Assumptions & Traffic Calibration Provenance

All stopping-distance and impact-speed figures in the matched 3D comparison (`web/compare.html`), the 2-minute product video (`web/director.html`), and this repository come from one shared module: `shared/physics.ts`.

**Important:** These numbers come from a deterministic 1-D kinematic model under stated assumptions. They are **not** crash-test measurements and cannot establish a reduction in real-world crashes.

## 1. Formulas

Let $v_0$ be initial approach speed ($\text{m/s}$), $t_r$ perception-reaction time ($\text{s}$), $\mu$ tyre-road friction coefficient, $g = 9.81\ \text{m/s}^2$, and $d_{\text{vis}}$ the sighting distance at which the unlit truck becomes visible on low beam ($\text{m}$):

$$\text{reaction distance} = v \cdot t_r$$
$$\text{braking distance} = \frac{v^2}{2 \mu g}$$
$$\text{stopping distance} = v \cdot t_r + \frac{v^2}{2 \mu g}$$
$$\text{impact speed} = \sqrt{\max\!\left(0,\; v^2 - 2 \mu g \cdot \max(0,\; d_{\text{vis}} - v \cdot t_r)\right)}$$

For a warned driver who receives the relayed alert at recorded receipt distance $d_{\text{rx}}$:
1. After reaction time $t_r$ (travelling $v_0 t_r$ to $d_{\text{rx}} - v_0 t_r$), the driver decelerates smoothly at comfortable service deceleration $a_{\text{warn}}$ down to target caution speed $v_{\text{target}}$ (clamped if $d_{\text{rx}}$ is too short to finish slowing before $d_{\text{vis}}$).
2. The driver then cruises at $v_{\text{target}}$ down to sighting distance $d_{\text{vis}}$, where the same perception-reaction time $t_r$ and emergency braking deceleration $\mu g$ are applied from $v_{\text{sight}}$.
3. **Lead time gained** ($\Delta t = (d_{\text{rx}} - d_{\text{vis}}) / v_0$) is reported separately from any assumption that a human driver will comply with the warning.

## 2. Default Constants (`DEFAULT_ASSUMPTIONS`)

| Parameter | Value | Basis / Note |
|---|---|---|
| $g$ | $9.81\ \text{m/s}^2$ | Standard gravity |
| Perception-reaction time $t_r$ | $1.5\ \text{s}$ | Standard attentive night-highway baseline (IRC:73 / AASHTO uses 2.5 s conservative design; 1.5 s is favourable to the unwarned baseline) |
| Dry tyre-road friction $\mu_{\text{dry}}$ | $0.70$ | Typical dry asphalt passenger-car emergency braking ($a = \mu g = 6.867\ \text{m/s}^2$) |
| Wet tyre-road friction $\mu_{\text{wet}}$ | $0.40$ | Wet asphalt assumption ($a = 3.924\ \text{m/s}^2$, toggleable on `compare.html`) |
| Low-beam unlit-truck recognition $d_{\text{vis}}$ | $50\ \text{m}$ | Assumed recognition distance for a dark, unlit, reflector-degraded truck rear on dipped/low beam |
| Warned target speed $v_{\text{target}}$ | $40\ \text{km/h}$ ($11.11\ \text{m/s}$) | Speed advised on the Phone PWA warning card ("Slow down to 40 km/h and keep right") |
| Warned comfortable deceleration $a_{\text{warn}}$ | $2.0\ \text{m/s}^2$ | Gentle, non-emergency service braking |
| Obstruction geometry | Truck intrudes $1.45\ \text{m}$ into lane 1 | Truck centre at `-3.3 m` (width `2.5 m`), car in lane 1 at `-1.75 m` (width `1.8 m`); explicitly models an obstructing truck rather than a shoulder-only stop |
| Truck strobe credit | **Not credited** ($0\ \text{m}$) | Although the strobe renders visually in the warned scene, $d_{\text{vis}}$ is held at $50\ \text{m}$ for both sides so the comparison isolates the early radio warning |

## 3. Full-Journey Breakdown from Initial Notification ($2{,}379\ \text{m}$) & Zoomed Final $200\ \text{m}$ Gate

In the recorded hero run (`relay-main-s48-20261220-172830`), Car B is travelling at **$80\ \text{km/h}$** ($22.22\ \text{m/s}$) and first receives the relayed alert via Car A (hop 1) at **$2{,}379\ \text{m}$** (firmware route distance; $2{,}359\ \text{m}$ straight-line / $2{,}362\ \text{m}$ route ground truth).

Both scenarios start at the **same initial speed ($80\ \text{km/h}$) and reference distance ($2{,}379\ \text{m}$)**, calculated consistently from initial notification to hazard via `shared/physics.ts`:

- **Unwarned (first notice at $50\ \text{m}$ low-beam sighting):**
  - Cruises $2{,}379 \to 50\ \text{m}$ at $80\ \text{km/h}$ ($104.81\ \text{s}$).
  - Sees truck at $50\ \text{m}$, reacts for $1.5\ \text{s}$ ($33.33\ \text{m}$).
  - **Actual driver braking begins at $16.67\ \text{m}$ from the truck** ($106.31\ \text{s}$ from $2{,}379\ \text{m}$).
  - Needs $33.33 + 35.96 = 69.29\ \text{m}$ (dry) vs $50\ \text{m}$ available $\implies$ **impacts at $58.6\ \text{km/h}$ ($\approx 59\ \text{km/h}$)** after $0.87\ \text{s}$ of emergency braking (total $107.17\ \text{s}$ from $2{,}379\ \text{m}$; $2.37\ \text{s}$ from $50\ \text{m}$ sighting).
- **Warned via relay (first notice at $2{,}379\ \text{m}$, $+104.8\ \text{s}$ earlier notice):**
  - Reacts to alert for $1.5\ \text{s}$ at $80\ \text{km/h}$ ($33.33\ \text{m}$, reaching $2{,}345.67\ \text{m}$).
  - **Service deceleration ($2.0\ \text{m/s}^2$) runs from $2{,}345.67\ \text{m}$ to $2{,}253.07\ \text{m}$** ($92.59\ \text{m}$ over $5.56\ \text{s}$), bringing speed down to $40\ \text{km/h}$ more than $2.25\ \text{km}$ ahead of the truck.
  - Cruises at $40\ \text{km/h}$ from $2{,}253.07\ \text{m}$ to $50\ \text{m}$ ($198.28\ \text{s}$).
  - Sees truck at $50\ \text{m}$ at $40\ \text{km/h}$, reacts for $1.5\ \text{s}$ ($16.67\ \text{m}$).
  - **Emergency braking begins at $33.33\ \text{m}$ from the truck** and takes $8.99\ \text{m}$ ($1.62\ \text{s}$, dry) $\implies$ total stopping distance from sighting $= 25.66\ \text{m}$ vs $50\ \text{m}$ $\implies$ **stops $24.34\ \text{m}$ ($\approx 24.3\ \text{m}$) short** (total $208.45\ \text{s}$ from $2{,}379\ \text{m}$).

### Why the 3D Comparison Shows a Zoomed Final $200\ \text{m}$ Gate

The full $2{,}379\ \text{m}$ approach takes $107.2\ \text{s}$ (unwarned) and $208.5\ \text{s}$ (warned), and the unlit truck is sub-pixel at $2.4\ \text{km}$. `windowedTrajectory()` in `shared/physics.ts` therefore computes the full trajectory from $2{,}379\ \text{m}$ and **synchronises both 3D cameras at the spatial gate $200\ \text{m}$ before the truck rear ($t = 0$)**:
- Unwarned enters the $200\ \text{m}$ gate at **$80\ \text{km/h}$**, sees the truck at $6.75\ \text{s}$ ($50\ \text{m}$), starts braking at $8.25\ \text{s}$ ($16.7\ \text{m}$), and impacts at $9.12\ \text{s}$ ($59\ \text{km/h}$).
- Warned enters the $200\ \text{m}$ gate **already slowed to $40\ \text{km/h}$** (slowdown completed at $2{,}253\ \text{m}$), sees the truck at $13.50\ \text{s}$ ($50\ \text{m}$), starts emergency braking at $15.00\ \text{s}$ ($33.3\ \text{m}$), and stops $24.3\ \text{m}$ short at $16.62\ \text{s}$ (dry) / $17.83\ \text{s}$ (wet) — fitting inside the 20 s video segment with **zero time offset** so both vehicles start at exactly $200\ \text{m}$ on frame 0.
- If a shorter receipt distance ($< 200\ \text{m}$) is passed, `windowedTrajectory()` enters at full $80\ \text{km/h}$ and performs the reaction/slowdown inside the window without jumping speed.

### Summary Table (`relay-main-s48-20261220-172830`)

| Case | Condition | Notice | Speed at $200\ \text{m}$ / $50\ \text{m}$ | Emergency brake start | Stopping vs $50\ \text{m}$ | Outcome |
|---|---|---|---|---|---|---|
| **No warning** | Dry ($\mu = 0.7$) | $50\ \text{m}$ | $80$ / $80\ \text{km/h}$ | $16.7\ \text{m}$ | $69.3\ \text{m}$ vs $50\ \text{m}$ | **Impact at $59\ \text{km/h}$** |
| **Warned via relay** | Dry ($\mu = 0.7$) | $2{,}379\ \text{m}$ ($+104.8\ \text{s}$) | $40$ / $40\ \text{km/h}$ | $33.3\ \text{m}$ | $25.7\ \text{m}$ vs $50\ \text{m}$ | **Stops $24.3\ \text{m}$ short** |
| **No warning** | Wet ($\mu = 0.4$) | $50\ \text{m}$ | $80$ / $80\ \text{km/h}$ | $16.7\ \text{m}$ | $96.3\ \text{m}$ vs $50\ \text{m}$ | **Impact at $69\ \text{km/h}$** |
| **Warned via relay** | Wet ($\mu = 0.4$) | $2{,}379\ \text{m}$ ($+104.8\ \text{s}$) | $40$ / $40\ \text{km/h}$ | $33.3\ \text{m}$ | $32.4\ \text{m}$ vs $50\ \text{m}$ | **Stops $17.6\ \text{m}$ short** |

- **Benchmark check (`build.md`):** At $90\ \text{km/h}$ and $2{,}000\ \text{m}$ receipt, $(2000 - 50) / 25 = \mathbf{+78.0\ \text{s}}$ earlier notice.
- **Caveat:** Early warning creates decision time; actual safety benefit depends on driver response, traffic density, sightline geometry, and real RF propagation.

## 4. Real Data vs Synthetic Traffic Provenance

| Component | Source / Provenance | What TomTom Live Flow Affects |
|---|---|---|
| **NH48 road geometry & 19 safe zones** | **Real OpenStreetMap data** (`data/osm/nh48_raw.json`, `context_raw.json` via Overpass API, ODbL 1.0) compiled deterministically by `scripts/data/build_nh48.py` into `data/nh48/route.json` and `ts_route_data.h`. | Unchanged (static OSM geometry). |
| **Background vehicle mix & speeds** (`sim/src/world.ts` `bgProfile()`) | **Synthetic offline seeded night mix** (not field-measured): 38% trucks $\mathcal{N}(56, 6)\ \text{km/h}$, 10% buses $\mathcal{N}(66, 6)$, 10% LCVs $\mathcal{N}(62, 7)$, 8% two-wheelers $\mathcal{N}(52, 6)$, 34% cars $\mathcal{N}(78, 8)$. | **Directly scaled** by `factor = clamp(currentSpeed / freeFlowSpeed, 0.3, 1.2)` fetched via `GET /api/traffic/flow` (`TomTomService.java`) on every scenario reset at NH48 NB vertex `13.16558,77.31517` (ch 9.14 km), 5-min in-memory cache, key server-side only. |
| **Car-following headway & density** (`sim/src/world.ts`, `shared/scenarios.ts`) | **Synthetic IDM parameters** ($a=1.2\ \text{m/s}^2$, $b=2.0\ \text{m/s}^2$, $T=1.4\ \text{s}$, $s_0=4\ \text{m}$, $\delta=4$) and seeded per-lane spacing (`260 m` in `relay-main`, `300 m` in `safe-stop`, jittered $0.55\text{–}1.6\times$). | **Not altered** by TomTom (remains synthetic IDM + seeded spacing). |
| **Lead scenario vehicles (`TRUCK-01`, `CAR-A`, `CAR-B`)** | **Scripted initial positions & cruise speeds** (`shared/scenarios.ts`: truck `54 km/h`, cars `80 km/h`) chosen to establish repeatable relay geometry (`A ~1.26 km`, `B ~2.40 km` at first TX). | **Not altered** by TomTom so relay proof geometry remains reproducible. |
| **Cellular dead zone & LoRa RF** | **Synthetic coverage model** (NB `3.0–11.6 km` down) and `sim/src/radio-sim.ts` (`1.5 km` range, SF9 airtime `328.7 ms`, `50–200 ms` latency). | Unchanged (simulated). |

# Corridor Data Attribution

- **Road geometry, carriageways, landuse, water, rail, and safe-zone POIs:**
  `data/nh48/route.json`, `data/nh48/context.geojson`, and `firmware/lib/TruckShieldCore/src/ts_route_data.h` are derived from OpenStreetMap data (`data/osm/nh48_raw.json`, `data/osm/context_raw.json`), fetched via the Overpass API for NH48 (Nelamangala to Dobbaspet toward Tumakuru, Karnataka, India — 26.37 km NB / 26.44 km SB, 19 mapped toll/fuel safe zones).
  - License: **Open Database License (ODbL 1.0)** — © OpenStreetMap contributors.
  - Regenerate deterministically from the cached OSM extracts with: `python3 scripts/data/build_nh48.py`.
- **Optional live traffic calibration:**
  When `TOMTOM_API_KEY` is configured server-side, segment speed calibration uses the **TomTom Traffic Flow API (Flow Segment Data)** (cached in memory for 5 minutes; not persisted). When unconfigured, the stack uses a labelled offline synthetic traffic mix.
- **Typography (self-hosted via `@fontsource`):**
  - **Saira Semi Condensed** — SIL Open Font License 1.1
  - **Atkinson Hyperlegible** — SIL Open Font License 1.1
  - **IBM Plex Mono** — SIL Open Font License 1.1

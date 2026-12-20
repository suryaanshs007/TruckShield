#!/usr/bin/env python3
"""Build TruckShield road data from OpenStreetMap extracts.

Inputs  (fetched once from the Overpass API, ODbL, see data/nh48/ATTRIBUTION.md):
  data/osm/nh48_raw.json     NH48 trunk/motorway ways (both carriageways)
  data/osm/context_raw.json  corridor context: roads, rail, water, landuse, POIs

Outputs:
  data/nh48/route.json                          directed carriageways + chainage + safe zones
  data/nh48/context.geojson                     basemap features for the custom MapLibre style
  firmware/lib/TruckShieldCore/src/ts_route_data.h   compact directed road model for firmware

Run:  python3 scripts/data/build_nh48.py
Pure standard library, deterministic output.
"""
import json, math, os, sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OSM = os.path.join(ROOT, "data", "osm")
OUT = os.path.join(ROOT, "data", "nh48")
FW = os.path.join(ROOT, "firmware", "lib", "TruckShieldCore", "src")

R = 6371008.8


def hav(a, b):
    (lon1, lat1), (lon2, lat2) = a, b
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * R * math.asin(math.sqrt(h))


def bearing(a, b):
    (lon1, lat1), (lon2, lat2) = a, b
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(y, x)) + 360) % 360


def to_xy(p, ref):
    lon, lat = p
    k = math.cos(math.radians(ref[1]))
    return ((lon - ref[0]) * math.radians(1) * R * k, (lat - ref[1]) * math.radians(1) * R)


def dp_simplify(pts, tol):
    """Douglas-Peucker in local metres."""
    if len(pts) < 3:
        return pts
    ref = pts[0]
    xy = [to_xy(p, ref) for p in pts]
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        i, j = stack.pop()
        (x1, y1), (x2, y2) = xy[i], xy[j]
        dx, dy = x2 - x1, y2 - y1
        L = math.hypot(dx, dy) or 1e-9
        best, bi = -1, -1
        for k in range(i + 1, j):
            x, y = xy[k]
            d = abs(dy * x - dx * y + x2 * y1 - y2 * x1) / L
            if d > best:
                best, bi = d, k
        if best > tol:
            keep[bi] = True
            stack += [(i, bi), (bi, j)]
    return [p for p, k in zip(pts, keep) if k]


def chain(ways, start_pred):
    """Chain one-way ways head-to-tail starting from the way satisfying start_pred."""
    by_start = {}
    for w in ways:
        g = w["geometry"]
        by_start.setdefault((round(g[0]["lon"], 7), round(g[0]["lat"], 7)), []).append(w)
    starts = [w for w in ways if start_pred(w)]
    starts.sort(key=lambda w: w["geometry"][0]["lat"])
    cur = starts[0]
    used = {cur["id"]}
    pts = [(n["lon"], n["lat"]) for n in cur["geometry"]]
    ids = [cur["id"]]
    while True:
        end = (round(pts[-1][0], 7), round(pts[-1][1], 7))
        nxt = [w for w in by_start.get(end, []) if w["id"] not in used]
        if not nxt:
            break
        # prefer continuing heading
        hb = bearing(pts[-2], pts[-1])
        def turn(w):
            g = w["geometry"]
            b = bearing((g[0]["lon"], g[0]["lat"]), (g[1]["lon"], g[1]["lat"]))
            return abs(((b - hb + 540) % 360) - 180)
        nxt.sort(key=turn)
        w = nxt[0]
        used.add(w["id"])
        ids.append(w["id"])
        pts += [(n["lon"], n["lat"]) for n in w["geometry"][1:]]
    return pts, ids


def cumulative(pts):
    c = [0.0]
    for a, b in zip(pts, pts[1:]):
        c.append(c[-1] + hav(a, b))
    return c


def project(pts, cum, p):
    """Return (chainage_m, lateral_m signed (+ = right of travel), seg_index)."""
    best = None
    for i in range(len(pts) - 1):
        a, b = pts[i], pts[i + 1]
        ax, ay = to_xy(a, p)
        bx, by = to_xy(b, p)
        dx, dy = bx - ax, by - ay
        L2 = dx * dx + dy * dy or 1e-9
        t = max(0, min(1, -(ax * dx + ay * dy) / L2))
        cx, cy = ax + t * dx, ay + t * dy
        d = math.hypot(cx, cy)
        if best is None or d < best[0]:
            cross = dx * (0 - ay) - dy * (0 - ax)  # z of (b-a) x (p-a)
            side = -1 if cross > 0 else 1  # left of travel => negative
            best = (d, cum[i] + t * math.sqrt(L2), side * d, i)
    return best[1], best[2], best[3]


def main():
    raw = json.load(open(os.path.join(OSM, "nh48_raw.json")))
    trunk = [e for e in raw["elements"] if e["tags"].get("highway") == "trunk"
             and e["tags"].get("oneway") == "yes"]
    # Northbound (toward Tumakuru) begins at the Nelamangala toll plaza approach (~13.115 N).
    nb_pts, nb_ids = chain(trunk, lambda w: 13.110 < w["geometry"][0]["lat"] < 13.1175
                           and w["geometry"][-1]["lat"] > w["geometry"][0]["lat"])
    sb_pts, sb_ids = chain(trunk, lambda w: w["geometry"][0]["lat"] > 13.26
                           and w["geometry"][-1]["lat"] < w["geometry"][0]["lat"])
    nb_cum, sb_cum = cumulative(nb_pts), cumulative(sb_pts)
    print(f"NB {len(nb_pts)} pts {nb_cum[-1]/1000:.2f} km from {len(nb_ids)} ways")
    print(f"SB {len(sb_pts)} pts {sb_cum[-1]/1000:.2f} km from {len(sb_ids)} ways")
    if nb_cum[-1] < 15000 or sb_cum[-1] < 15000:
        sys.exit("carriageway chain too short; OSM topology changed?")

    ctx = json.load(open(os.path.join(OSM, "context_raw.json")))
    safe = []
    for e in ctx["elements"]:
        t = e.get("tags", {})
        kind = "fuel" if t.get("amenity") == "fuel" else "toll" if t.get("barrier") == "toll_booth" else None
        if not kind:
            continue
        if e["type"] == "node":
            p = (e["lon"], e["lat"])
        else:
            g = e["geometry"]
            p = (sum(n["lon"] for n in g) / len(g), sum(n["lat"] for n in g) / len(g))
        ch, lat_off, _ = project(nb_pts, nb_cum, p)
        chs, lat_s, _ = project(sb_pts, sb_cum, p)
        near = min(abs(lat_off), abs(lat_s))
        if near > 90:  # only forecourts that open onto the highway
            continue
        side = "NB" if abs(lat_off) <= abs(lat_s) else "SB"
        safe.append({
            "id": f"SZ-{e['type'][0].upper()}{e['id']}",
            "name": t.get("name") or ("Toll plaza" if kind == "toll" else "Fuel station"),
            "type": kind, "lon": round(p[0], 7), "lat": round(p[1], 7),
            "radiusM": 70 if kind == "fuel" else 120,
            "carriageway": side,
            "chainageNbM": round(ch, 1), "lateralM": round(lat_off if side == "NB" else lat_s, 1),
            "osm": f"{e['type']}/{e['id']}",
        })
    # de-duplicate toll booths (several nodes at one plaza)
    dedup = []
    for s in sorted(safe, key=lambda s: s["chainageNbM"]):
        if any(d["type"] == s["type"] == "toll" and hav((d["lon"], d["lat"]), (s["lon"], s["lat"])) < 200 for d in dedup):
            continue
        dedup.append(s)
    safe = dedup
    print(f"{len(safe)} safe zones within 90 m of the carriageways")

    nb_s = dp_simplify(nb_pts, 2.5)
    sb_s = dp_simplify(sb_pts, 2.5)
    print(f"firmware model NB {len(nb_s)} / SB {len(sb_s)} vertices (DP 2.5 m)")

    os.makedirs(OUT, exist_ok=True)
    route = {
        "name": "NH48 Nelamangala - Dobbaspet (toward Tumakuru)",
        "source": "OpenStreetMap contributors, ODbL 1.0, via Overpass API",
        "osmWaysNB": nb_ids, "osmWaysSB": sb_ids,
        "carriageways": {
            "NB": {"desc": "Northbound toward Tumakuru", "coords": [[round(x, 7), round(y, 7)] for x, y in nb_pts],
                    "chainageM": [round(c, 2) for c in nb_cum], "lengthM": round(nb_cum[-1], 1)},
            "SB": {"desc": "Southbound toward Bengaluru", "coords": [[round(x, 7), round(y, 7)] for x, y in sb_pts],
                    "chainageM": [round(c, 2) for c in sb_cum], "lengthM": round(sb_cum[-1], 1)},
        },
        "safeZones": safe,
    }
    json.dump(route, open(os.path.join(OUT, "route.json"), "w"), separators=(",", ":"))

    # ---- basemap context ----
    feats = []
    def add(geom, props):
        feats.append({"type": "Feature", "geometry": geom, "properties": props})
    for e in ctx["elements"]:
        t = e.get("tags", {})
        if e["type"] == "node":
            if "place" in t and t.get("name"):
                add({"type": "Point", "coordinates": [e["lon"], e["lat"]]},
                    {"class": "place", "kind": t["place"], "name": t.get("name:en") or t["name"]})
            elif t.get("amenity") in ("fuel",) or t.get("barrier") == "toll_booth":
                add({"type": "Point", "coordinates": [e["lon"], e["lat"]]},
                    {"class": "poi", "kind": t.get("amenity") or "toll", "name": t.get("name", "")})
            continue
        g = [(n["lon"], n["lat"]) for n in e["geometry"]]
        if len(g) < 2:
            continue
        cls = None
        if "highway" in t:
            cls = "road"; kind = t["highway"]
            if kind == "service" and cumulative(g)[-1] < 120:
                continue
            g = dp_simplify(g, 1.5)
            add({"type": "LineString", "coordinates": [[round(x, 6), round(y, 6)] for x, y in g]},
                {"class": cls, "kind": kind, "name": t.get("name", ""), "ref": t.get("ref", "")})
        elif t.get("railway") == "rail":
            g = dp_simplify(g, 2)
            add({"type": "LineString", "coordinates": [[round(x, 6), round(y, 6)] for x, y in g]}, {"class": "rail"})
        elif "waterway" in t:
            g = dp_simplify(g, 3)
            add({"type": "LineString", "coordinates": [[round(x, 6), round(y, 6)] for x, y in g]},
                {"class": "waterway", "kind": t["waterway"]})
        elif t.get("natural") == "water" or "landuse" in t or t.get("amenity") == "fuel":
            if g[0] != g[-1]:
                continue
            # closed ring: simplify the two halves separately (DP degenerates when first == last)
            h = len(g) // 2
            g = dp_simplify(g[:h + 1], 3)[:-1] + dp_simplify(g[h:], 3)
            if len(g) < 4:
                continue
            kind = "water" if t.get("natural") == "water" else ("fuel" if t.get("amenity") == "fuel" else t["landuse"])
            add({"type": "Polygon", "coordinates": [[[round(x, 6), round(y, 6)] for x, y in g]]},
                {"class": "area", "kind": kind})
    for key, pts in (("NB", nb_pts), ("SB", sb_pts)):
        add({"type": "LineString", "coordinates": [[round(x, 7), round(y, 7)] for x, y in pts]},
            {"class": "nh48", "carriageway": key, "ref": "NH48"})
    json.dump({"type": "FeatureCollection", "features": feats,
               "attribution": "© OpenStreetMap contributors (ODbL)"},
              open(os.path.join(OUT, "context.geojson"), "w"), separators=(",", ":"))
    print(f"context features: {len(feats)}")

    # ---- firmware header ----
    def arr(name, pts):
        rows = ",\n".join(f"  {{{int(round(y * 1e6))}, {int(round(x * 1e6))}}}" for x, y in pts)
        return f"static const ts::RoutePointE6 {name}[] = {{\n{rows}\n}};\n"
    zones = "\n".join(
        f"  {{{int(round(s['lat']*1e6))}, {int(round(s['lon']*1e6))}, {int(s['radiusM'])}, {1 if s['type']=='toll' else 2}}},  // {s['name'][:40]}"
        for s in safe)
    hdr = f"""// GENERATED by scripts/data/build_nh48.py — do not edit by hand.
// Road geometry: (c) OpenStreetMap contributors, ODbL 1.0. See data/nh48/ATTRIBUTION.md
// NH48 Nelamangala -> Dobbaspet, two directed carriageways, Douglas-Peucker 2.5 m.
#pragma once
#include "ts_geo.h"
namespace ts {{
namespace routedata {{
{arr('kNB', nb_s)}
{arr('kSB', sb_s)}
static const SafeZoneE6 kSafeZones[] = {{
{zones}
}};
static const uint16_t kNBCount = {len(nb_s)};
static const uint16_t kSBCount = {len(sb_s)};
static const uint16_t kSafeZoneCount = {len(safe)};
static const uint16_t kSafeZoneVersion = 1;
}}  // namespace routedata
}}  // namespace ts
"""
    os.makedirs(FW, exist_ok=True)
    open(os.path.join(FW, "ts_route_data.h"), "w").write(hdr)
    print("wrote firmware route header")


if __name__ == "__main__":
    main()

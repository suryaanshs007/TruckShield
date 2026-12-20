#include "ts_geo.h"

#include <math.h>

#include "ts_route_data.h"

namespace ts {

static const double kR = 6371008.8;
static const double kDeg = 3.14159265358979323846 / 180.0;

double haversineM(LatLon a, LatLon b) {
  double p1 = a.lat * kDeg, p2 = b.lat * kDeg;
  double dp = p2 - p1, dl = (b.lon - a.lon) * kDeg;
  double h = sin(dp / 2) * sin(dp / 2) + cos(p1) * cos(p2) * sin(dl / 2) * sin(dl / 2);
  return 2 * kR * asin(sqrt(h));
}

double bearingDeg(LatLon a, LatLon b) {
  double p1 = a.lat * kDeg, p2 = b.lat * kDeg, dl = (b.lon - a.lon) * kDeg;
  double y = sin(dl) * cos(p2);
  double x = cos(p1) * sin(p2) - sin(p1) * cos(p2) * cos(dl);
  double d = atan2(y, x) / kDeg;
  return fmod(d + 360.0, 360.0);
}

double angleDiff(double a, double b) {
  double d = fmod(fabs(a - b), 360.0);
  return d > 180.0 ? 360.0 - d : d;
}

int RoadModel::addRoad(char code, const RoutePointE6* pts, uint16_t n) {
  if (count_ >= kMaxRoads || n < 2 || n > kMaxPts) return -1;
  Road& r = roads_[count_];
  r.code = code;
  r.pts = pts;
  r.n = n;
  r.cum[0] = 0;
  for (uint16_t i = 1; i < n; ++i) {
    r.cum[i] = r.cum[i - 1] + (float)haversineM(fromE6(pts[i - 1].latE6, pts[i - 1].lonE6),
                                                fromE6(pts[i].latE6, pts[i].lonE6));
  }
  return count_++;
}

void RoadModel::loadDefault() {
  count_ = 0;
  addRoad('N', routedata::kNB, routedata::kNBCount);
  addRoad('S', routedata::kSB, routedata::kSBCount);
}

RoadMatch RoadModel::projectOn(int road, LatLon p, float maxLateralM) const {
  RoadMatch best;
  if (road < 0 || road >= count_) return best;
  const Road& r = roads_[road];
  // Local equirectangular projection around p in metres (x east, y north), with the soft-float cos() hoisted out of the loop and
  // each vertex projected once (it ends one segment and starts the next). The ESP32 has no double FPU: the
  // per-segment cos() calls and a bearingDeg() on every improvement made one match cost ~180 ms in Wokwi.
  const double cosRef = cos(p.lat * kDeg);
  auto proj = [&](uint16_t i, double& x, double& y) {
    x = (r.pts[i].lonE6 / 1e6 - p.lon) * kDeg * kR * cosRef;
    y = (r.pts[i].latE6 / 1e6 - p.lat) * kDeg * kR;
  };
  double bestD = 1e18;
  int bestI = -1;
  double ax, ay, bx, by;
  proj(0, bx, by);
  for (uint16_t i = 0; i + 1 < r.n; ++i) {
    ax = bx; ay = by;
    proj(i + 1, bx, by);
    double dx = bx - ax, dy = by - ay;
    double L2 = dx * dx + dy * dy;
    if (L2 < 1e-6) continue;
    double t = -(ax * dx + ay * dy) / L2;
    double tc = t < 0 ? 0 : (t > 1 ? 1 : t);
    double cx = ax + tc * dx, cy = ay + tc * dy;
    double d = sqrt(cx * cx + cy * cy);
    // Allow small extrapolation past the polyline ends so endpoints still match.
    if (d < bestD) {
      bestD = d;
      bestI = i;
      double cross = dx * (0 - ay) - dy * (0 - ax);
      best.ok = true;
      best.road = (int8_t)road;
      best.chainageM = r.cum[i] + (float)(tc * sqrt(L2));
      best.lateralM = (float)(cross > 0 ? -d : d);
    }
  }
  if (!best.ok || bestD > maxLateralM) {
    best.ok = false;
  } else {
    best.roadHeadingDeg = (float)bearingDeg(fromE6(r.pts[bestI].latE6, r.pts[bestI].lonE6),
                                            fromE6(r.pts[bestI + 1].latE6, r.pts[bestI + 1].lonE6));
  }
  return best;
}

RoadMatch RoadModel::match(LatLon p, float headingDeg, bool headingValid, float maxLateralM,
                           float maxHeadingErr) const {
  RoadMatch best;
  float bestCost = 1e9f;
  for (int i = 0; i < count_; ++i) {
    RoadMatch m = projectOn(i, p, maxLateralM);
    if (!m.ok) continue;
    float cost = fabsf(m.lateralM);
    if (headingValid) {
      m.headingUsed = true;
      m.headingErrDeg = (float)angleDiff(headingDeg, m.roadHeadingDeg);
      if (m.headingErrDeg > maxHeadingErr) continue;  // wrong direction of travel
      cost += m.headingErrDeg * 0.5f;
    }
    if (cost < bestCost) {
      bestCost = cost;
      best = m;
    }
  }
  return best;
}

void SafeZones::loadDefault() {
  n_ = 0;
  for (uint16_t i = 0; i < routedata::kSafeZoneCount && i < kMax; ++i) add(routedata::kSafeZones[i]);
  version_ = routedata::kSafeZoneVersion;
}

int SafeZones::find(LatLon p) const {
  for (uint8_t i = 0; i < n_; ++i) {
    if (haversineM(p, fromE6(z_[i].latE6, z_[i].lonE6)) <= z_[i].radiusM) return i;
  }
  return -1;
}

}  // namespace ts

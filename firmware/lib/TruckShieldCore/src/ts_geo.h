// Geo math and directed-road map matching (build.md 6.2).
#pragma once
#include <stdint.h>

namespace ts {

struct LatLon {
  double lat;
  double lon;
};

struct RoutePointE6 {
  int32_t latE6;
  int32_t lonE6;
};

struct SafeZoneE6 {
  int32_t latE6;
  int32_t lonE6;
  uint16_t radiusM;
  uint8_t type;  // 1 toll, 2 fuel/dhaba, 3 depot, 4 lay-by
};

double haversineM(LatLon a, LatLon b);
double bearingDeg(LatLon a, LatLon b);
double angleDiff(double a, double b);  // smallest absolute difference, 0..180
inline LatLon fromE6(int32_t la, int32_t lo) { return LatLon{la / 1e6, lo / 1e6}; }

// Result of matching a point (and optional heading) to a directed carriageway.
struct RoadMatch {
  bool ok = false;
  int8_t road = -1;          // index into RoadModel roads, -1 none
  float chainageM = 0;       // distance along the directed carriageway
  float lateralM = 0;        // signed: negative = left of travel (Indian outer shoulder)
  float roadHeadingDeg = 0;  // bearing of matched segment
  float headingErrDeg = 0;   // |vehicle heading - road heading|
  bool headingUsed = false;
};

// A set of directed carriageways stored as compact E6 polylines.
class RoadModel {
 public:
  static const uint8_t kMaxRoads = 4;
  static const uint16_t kMaxPts = 160;
  RoadModel() : count_(0) {}
  // Adds a directed road. Returns its index, or -1 when full.
  int addRoad(char code, const RoutePointE6* pts, uint16_t n);
  // Loads the generated NH48 carriageways (NB=0, SB=1).
  void loadDefault();
  // Match with heading (use when moving or with a known approach heading).
  RoadMatch match(LatLon p, float headingDeg, bool headingValid, float maxLateralM, float maxHeadingErr) const;
  // Project onto a specific road ignoring heading (used for relay eligibility).
  RoadMatch projectOn(int road, LatLon p, float maxLateralM) const;
  char code(int road) const { return (road >= 0 && road < count_) ? roads_[road].code : '?'; }
  float length(int road) const { return (road >= 0 && road < count_) ? roads_[road].cum[roads_[road].n - 1] : 0; }
  uint8_t count() const { return count_; }

 private:
  struct Road {
    char code;
    const RoutePointE6* pts;
    uint16_t n;
    float cum[kMaxPts];
  };
  Road roads_[kMaxRoads];
  uint8_t count_;
};

// Safe-zone geofence list held on the device (server may push updates).
class SafeZones {
 public:
  static const uint8_t kMax = 40;
  SafeZones() : n_(0), version_(0) {}
  void loadDefault();
  void clear() { n_ = 0; }
  bool add(const SafeZoneE6& z) { if (n_ >= kMax) return false; z_[n_++] = z; return true; }
  // Returns index of containing zone or -1.
  int find(LatLon p) const;
  uint16_t version() const { return version_; }
  void setVersion(uint16_t v) { version_ = v; }
  uint8_t size() const { return n_; }

 private:
  SafeZoneE6 z_[kMax];
  uint8_t n_;
  uint16_t version_;
};

}  // namespace ts

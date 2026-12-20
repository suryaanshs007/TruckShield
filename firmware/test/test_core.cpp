// Native unit tests for TruckShieldCore (built with ASan/UBSan by firmware/host/Makefile `make test`).
#include <math.h>
#include <stdio.h>
#include <string.h>

#include <string>
#include <vector>

#include "TruckShieldCore.h"
#include "ts_route_data.h"

using namespace ts;

static int gFail = 0, gPass = 0;
#define CHECK(c, msg)                                                          \
  do {                                                                         \
    if (c) { gPass++; } else { gFail++; printf("  FAIL %s:%d %s\n", __FILE__, __LINE__, msg); } \
  } while (0)

struct TestHal : Hal {
  uint64_t now = 1797783000000ULL;  // 2026-12-20T16:10:00Z
  uint32_t r = 12345;
  std::vector<std::vector<uint8_t>> radio;
  std::vector<std::pair<std::string, std::string>> cloud, obsv;
  std::vector<std::string> bridgeMsgs;
  StrobeMode strobe = StrobeMode::Off;
  int beeps = 0;
  uint8_t led[3] = {0, 0, 0};
  uint64_t nowMs() override { return now; }
  void radioSend(const uint8_t* d, size_t n) override { radio.emplace_back(d, d + n); }
  void cloudPublish(const char* t, const char* j) override { cloud.emplace_back(t, j); }
  void obs(const char* k, const char* j) override { obsv.emplace_back(k, j); }
  void bridge(const char* j) override { bridgeMsgs.emplace_back(j); }
  uint32_t rand32() override { r = r * 1103515245u + 12345u; return r >> 8; }
  void setStrobe(StrobeMode m) override { strobe = m; }
  void setIndicator(uint8_t a, uint8_t b, uint8_t c) override { led[0] = a; led[1] = b; led[2] = c; }
  void beep(uint16_t, uint16_t) override { beeps++; }
  void display(const char*, const char*, const char*, const char*) override {}
  int countObs(const char* kind, const char* contains = nullptr) const {
    int c = 0;
    for (auto& o : obsv) if (o.first == kind && (!contains || o.second.find(contains) != std::string::npos)) c++;
    return c;
  }
};

// point on a generated carriageway at chainage (metres), plus its heading
static LatLon pointAt(const RoutePointE6* pts, uint16_t n, double ch, double* hdg = nullptr, double lateralLeft = 0) {
  double acc = 0;
  for (uint16_t i = 0; i + 1 < n; ++i) {
    LatLon a = fromE6(pts[i].latE6, pts[i].lonE6), b = fromE6(pts[i + 1].latE6, pts[i + 1].lonE6);
    double L = haversineM(a, b);
    if (acc + L >= ch || i + 2 == n) {
      double t = L > 0 ? (ch - acc) / L : 0;
      double h = bearingDeg(a, b);
      if (hdg) *hdg = h;
      LatLon p{a.lat + (b.lat - a.lat) * t, a.lon + (b.lon - a.lon) * t};
      if (lateralLeft != 0) {  // offset to the left of travel
        double lh = (h - 90) * M_PI / 180;
        p.lat += lateralLeft * cos(lh) / 111320.0;
        p.lon += lateralLeft * sin(lh) / (111320.0 * cos(p.lat * M_PI / 180));
      }
      return p;
    }
    acc += L;
  }
  return fromE6(pts[n - 1].latE6, pts[n - 1].lonE6);
}
static LatLon nb(double ch, double* h = nullptr, double left = 0) { return pointAt(routedata::kNB, routedata::kNBCount, ch, h, left); }
static LatLon sb(double ch, double* h = nullptr, double left = 0) { return pointAt(routedata::kSB, routedata::kSBCount, ch, h, left); }

static GpsFix fix(LatLon p, float kmh, float hdg, uint64_t t, float hdop = 0.9f) {
  GpsFix f; f.valid = true; f.lat = p.lat; f.lon = p.lon; f.speedKmh = kmh; f.headingDeg = hdg; f.hdop = hdop; f.tMs = t;
  return f;
}

// Drive a truck along NB to `stopCh`, then hold still for `holdS` seconds. 1 Hz GPS, 10 Hz ticks.
static void driveAndStop(TestHal& h, TruckUnit& t, double startCh, double stopCh, double holdS, float kmh = 54, double left = 4) {
  double ch = startCh;
  while (ch < stopCh) {
    double hd; LatLon p = nb(ch, &hd, left);
    t.onGps(fix(p, kmh, (float)hd, h.now));
    for (int k = 0; k < 10; ++k) { h.now += 100; t.tick(); }
    ch += kmh / 3.6;
  }
  double hd; LatLon p = nb(stopCh, &hd, left);
  for (int s = 0; s < holdS; ++s) {
    t.onGps(fix(p, 0.3f, (float)hd, h.now));
    for (int k = 0; k < 10; ++k) { h.now += 100; t.tick(); }
  }
}

static void testPacket() {
  printf("packet codec\n");
  HazardPacket p;
  p.eventId = 0xa3f9c2e1; p.source = 0x11223344; p.state = HazardState::Confirmed; p.revision = 2; p.seq = 7;
  p.eventTimeDs = 123456; p.originTxDs = 123500; p.latE6 = 13145000; p.lonE6 = 77340000; p.approachHeadingD10 = 3120;
  p.flags = kFlagDark; p.hop = 1; p.sender = 0x55667788; p.senderLatE6 = 13140000; p.senderLonE6 = 77345000; p.ttlS = 30;
  uint8_t b[64];
  size_t n = encodePacket(p, b, sizeof b);
  CHECK(n == kPacketSize, "packet is 51 bytes");
  HazardPacket q;
  CHECK(decodePacket(b, n, q), "decode ok");
  CHECK(q.eventId == p.eventId && q.revision == 2 && q.seq == 7 && q.latE6 == p.latE6 && q.hop == 1 && q.flags == kFlagDark,
        "round trip fields");
  b[10] ^= 0x40;
  CHECK(!decodePacket(b, n, q), "corrupted frame rejected by CRC");
  CHECK(!decodePacket(b, n - 1, q), "short frame rejected");
  double air9 = loraAirtimeMs(51, 9, 125000, 1, 8, true, true);
  double air7 = loraAirtimeMs(51, 7, 125000, 1, 8, true, true);
  printf("  airtime 51 B: SF7 %.1f ms, SF9 %.1f ms\n", air7, air9);
  CHECK(air9 > 320 && air9 < 340, "SF9 airtime 328.7 ms (Semtech AN1200.13)");
  CHECK(air7 > 80 && air7 < 110, "SF7 airtime plausible");
  char hex[120]; uint8_t back[64];
  toHex(b, n, hex, sizeof hex);
  CHECK(fromHex(hex, back, sizeof back) == n && !memcmp(b, back, n), "hex round trip");
}

static void testRoads() {
  printf("road model\n");
  RoadModel r; r.loadDefault();
  CHECK(r.count() == 2, "two carriageways");
  double h; LatLon p = nb(10000, &h, 3);
  RoadMatch m = r.match(p, (float)h, true, 60, 50);
  CHECK(m.ok && r.code(m.road) == 'N', "NB point with NB heading matches NB");
  CHECK(fabs(m.chainageM - 10000) < 40, "chainage within 40 m (firmware model is simplified)");
  CHECK(m.lateralM < 0, "left offset is negative lateral (outer shoulder)");
  RoadMatch o = r.match(p, (float)fmod(h + 180, 360), true, 60, 50);
  CHECK(o.ok && r.code(o.road) == 'S', "same spot, opposite heading matches SB");
  RoadMatch far = r.match({13.0, 77.0}, 0, false, 60, 50);
  CHECK(!far.ok, "far point unmatched");
  SafeZones z; z.loadDefault();
  CHECK(z.size() >= 10, "safe zones loaded");
  CHECK(z.find(nb(10800)) < 0, "incident chainage 10.8 km is not a safe zone");
}

static void testTruckHazard() {
  printf("truck: stop -> provisional -> hazard -> clear\n");
  TestHal h; TruckUnit t(h, "TRUCK-01"); t.begin();
  t.onLux(2); t.onCell(CellState::Down);
  driveAndStop(h, t, 10000, 10800, 4);
  CHECK(t.state() == TruckState::StopCandidate, "candidate after 3 slow fixes");
  CHECK(h.radio.empty(), "no broadcast before provisional dwell");
  driveAndStop(h, t, 10800, 10800, 3);
  CHECK(t.state() == TruckState::Provisional, "provisional after 5 s high-risk dwell");
  CHECK(h.strobe == StrobeMode::Caution, "local caution flash while provisional");
  size_t afterProv = h.radio.size();
  CHECK(afterProv >= 1, "provisional broadcast sent");
  HazardPacket p; decodePacket(h.radio[0].data(), h.radio[0].size(), p);
  CHECK(p.state == HazardState::Provisional && p.revision == 1 && p.hop == 0, "provisional packet rev 1");
  driveAndStop(h, t, 10800, 10800, 16);
  CHECK(t.state() == TruckState::Hazard, "hazard after 20 s dwell outside safe zone");
  CHECK(h.strobe == StrobeMode::Full, "full strobe at night");
  decodePacket(h.radio.back().data(), h.radio.back().size(), p);
  CHECK(p.state == HazardState::Confirmed && p.revision == 2 && (p.flags & kFlagDark), "confirmed packet rev 2, dark flag");
  CHECK(h.cloud.empty(), "nothing published while cellular is down");
  CHECK(t.queued() >= 2, "status messages queued offline");
  size_t txBefore = h.radio.size();
  for (int s = 0; s < 12; ++s) { for (int k = 0; k < 10; ++k) { h.now += 100; t.tick(); } }
  CHECK(h.radio.size() - txBefore >= 2, "hazard re-broadcast every 5 s");
  // cellular returns -> flush with queued=true
  t.onCell(CellState::Data);
  CHECK(!h.cloud.empty() && h.cloud[0].second.find("\"queued\":true") != std::string::npos, "flush marks queued=true");
  CHECK(h.cloud[0].second.find("uploadMs") != std::string::npos, "flush adds upload time");
  // drive away: >10 km/h for 10 s
  double ch = 10800;
  for (int s = 0; s < 12; ++s) {
    double hd; t.onGps(fix(nb(ch, &hd, 3), 30, (float)hd, h.now));
    for (int k = 0; k < 10; ++k) { h.now += 100; t.tick(); }
    ch += 30 / 3.6;
  }
  CHECK(t.state() == TruckState::Moving, "cleared then moving");
  CHECK(h.countObs("state", "\"to\":\"CLEARED\"") == 1, "one CLEARED transition");
  decodePacket(h.radio.back().data(), h.radio.back().size(), p);
  CHECK(p.state == HazardState::Cleared && p.revision == 3, "clearance broadcast rev 3");
  CHECK(h.strobe == StrobeMode::Off, "strobe off after clear");
}

static void testTruckSafeStop() {
  printf("truck: safe zone stop\n");
  TestHal h; TruckUnit t(h, "TRUCK-02"); t.begin(); t.onLux(2); t.onCell(CellState::Data);
  // Bharat Petroleum forecourt at NB chainage ~5417, 40 m left
  driveAndStop(h, t, 4800, 5417, 30, 40, 40);
  CHECK(t.state() == TruckState::SafeStop, "safe stop in forecourt");
  CHECK(h.radio.empty(), "no radio broadcast at a safe stop");
  CHECK(h.strobe == StrobeMode::Off, "no strobe at a safe stop");
  int safeMsgs = 0;
  for (auto& c : h.cloud) if (c.second.find("SAFE_STOP") != std::string::npos) safeMsgs++;
  CHECK(safeMsgs == 1, "exactly one safe-stop cloud event");
}

static void testTruckShortStop() {
  printf("truck: brief stop resumes before dwell\n");
  TestHal h; TruckUnit t(h, "TRUCK-03"); t.begin(); t.onLux(2);
  driveAndStop(h, t, 10000, 10500, 4);
  driveAndStop(h, t, 10500, 10560, 0, 30);
  CHECK(t.state() == TruckState::Moving, "back to moving");
  CHECK(h.radio.empty(), "no alert for a 4 s stop");
}

static void testGpsSanity() {
  printf("truck: GPS sanity\n");
  TestHal h; TruckUnit t(h, "TRUCK-04"); t.begin();
  double hd; LatLon p = nb(9000, &hd);
  t.onGps(fix(p, 50, (float)hd, h.now)); h.now += 1000;
  t.onGps(fix(nb(12000), 50, (float)hd, h.now));  // 3 km in 1 s
  CHECK(h.countObs("gps-reject", "\"reason\":\"jump\"") == 1, "impossible jump rejected");
  h.now += 1000; t.onGps(fix(p, 50, (float)hd, h.now, 9.0f));
  CHECK(h.countObs("gps-reject", "\"reason\":\"hdop\"") == 1, "high HDOP rejected");
  h.now += 1000; t.onGps(fix(p, 400, (float)hd, h.now));
  CHECK(h.countObs("gps-reject", "speed-spike") == 1, "speed spike rejected");
  // stationary drift: noisy slow fixes must not be read as moving
  for (int i = 0; i < 30; ++i) {
    h.now += 1000;
    LatLon q = p; q.lat += ((i * 7) % 5 - 2) * 0.000004;
    t.onGps(fix(q, (float)((i % 3) * 0.6), (float)hd, h.now));
    for (int k = 0; k < 10; ++k) { h.now += 0; t.tick(); }
  }
  CHECK(t.state() != TruckState::Moving, "GPS drift while stationary stays stopped");
}

static void testManual() {
  printf("truck: manual breakdown\n");
  TestHal h; TruckUnit t(h, "TRUCK-05"); t.begin(); t.onLux(800);
  double hd; t.onGps(fix(nb(9000, &hd), 40, (float)hd, h.now));
  t.onButton();
  CHECK(t.state() == TruckState::Hazard, "button -> HAZARD from any state");
  CHECK(h.strobe == StrobeMode::Low, "daylight hazard uses low-intensity flash");
  HazardPacket p; decodePacket(h.radio.back().data(), h.radio.back().size(), p);
  CHECK(p.flags & kFlagManual, "manual flag set");
}

static std::vector<uint8_t> mkPacket(uint32_t ev, HazardState st, uint8_t rev, uint16_t seq, uint64_t txMs, LatLon hz,
                                     double hdg, uint8_t hop = 0, LatLon sender = {0, 0}) {
  HazardPacket p;
  p.eventId = ev; p.source = 0xabcdef01; p.state = st; p.revision = rev; p.seq = seq;
  p.eventTimeDs = (uint32_t)((txMs - 20000 - cfg::kEpochUnixMs) / 100);
  p.originTxDs = (uint32_t)((txMs - cfg::kEpochUnixMs) / 100);
  p.latE6 = (int32_t)lround(hz.lat * 1e6); p.lonE6 = (int32_t)lround(hz.lon * 1e6);
  p.approachHeadingD10 = (uint16_t)lround(hdg * 10); p.hop = hop; p.maxHop = 3;
  p.sender = hop ? 0x99 : p.source;
  if (!hop) sender = hz;
  p.senderLatE6 = (int32_t)lround(sender.lat * 1e6); p.senderLonE6 = (int32_t)lround(sender.lon * 1e6);
  p.ttlS = 30;
  std::vector<uint8_t> b(64);
  b.resize(encodePacket(p, b.data(), b.size()));
  return b;
}

static void testReceiver() {
  printf("receiver: alert, dedupe, ordering, expiry, tombstone, relay, mule\n");
  TestHal h; CarReceiver r(h, "CAR-B"); r.begin();
  double hd; LatLon me = nb(8400, &hd); double hz_h; LatLon hz = nb(10800, &hz_h, 4);
  r.onGps(fix(me, 80, (float)hd, h.now));
  auto p1 = mkPacket(0x1111, HazardState::Provisional, 1, 1, h.now, hz, hz_h);
  r.onRadio(p1.data(), p1.size());
  CHECK(r.alerting(), "alert for hazard ahead on same carriageway");
  CHECK(fabs(r.alertDistanceM() - 2400) < 60, "forward distance ~2.4 km");
  CHECK(h.countObs("mule-hold") == 1, "retained for mule without uplink");
  r.onRadio(p1.data(), p1.size());
  CHECK(r.stats().duplicate == 1, "duplicate suppressed");
  auto p2 = mkPacket(0x1111, HazardState::Confirmed, 2, 2, h.now, hz, hz_h);
  r.onRadio(p2.data(), p2.size());
  CHECK(h.countObs("alert-start") == 1, "revision upgrade does not re-start alert");
  r.onRadio(p1.data(), p1.size());  // late provisional rev 1 after rev 2
  CHECK(r.stats().staleRevision == 1, "out-of-order older revision ignored");
  // expiry: packet whose original tx is 40 s old
  auto old = mkPacket(0x2222, HazardState::Confirmed, 1, 1, h.now - 40000, hz, hz_h);
  r.onRadio(old.data(), old.size());
  CHECK(r.stats().expired == 1, "stale packet expired by original timestamp");
  // uplink -> upload once per revision
  r.onUplink(true);
  int ups = 0; for (auto& c : h.cloud) if (c.first == "v1/mule/CAR-B") ups++;
  CHECK(ups == 1, "one mule upload of latest revision");
  // clear then a late relay of rev 2 must not resurrect
  auto c3 = mkPacket(0x1111, HazardState::Cleared, 3, 9, h.now, hz, hz_h);
  r.onRadio(c3.data(), c3.size());
  CHECK(!r.alerting(), "alert cleared");
  auto late = mkPacket(0x1111, HazardState::Confirmed, 2, 3, h.now, hz, hz_h, 1, nb(9600));
  r.onRadio(late.data(), late.size());
  CHECK(r.stats().tombstone == 1 && !r.alerting(), "late hazard cannot resurrect cleared event");
  // freshness: alert expires without refresh
  auto p4 = mkPacket(0x3333, HazardState::Confirmed, 1, 1, h.now, nb(11500, nullptr, 4), hz_h);
  r.onRadio(p4.data(), p4.size());
  CHECK(r.alerting(), "new alert");
  for (int i = 0; i < 350; ++i) { h.now += 100; r.tick(); }
  CHECK(!r.alerting(), "alert ends when no fresh broadcast within ttl");
  CHECK(h.countObs("alert-end", "stale") >= 1, "end reason recorded as stale");
}

static void testOpposite() {
  printf("receiver: opposite carriageway\n");
  TestHal h; CarReceiver r(h, "CAR-B"); r.begin();
  double hd; LatLon me = nb(8400, &hd);
  r.onGps(fix(me, 80, (float)hd, h.now));
  // SB truck located at NB chainage ~10.8 km
  RoadModel rm; rm.loadDefault();
  double sh; LatLon tr = sb(26400 - 10800, &sh, 4);
  auto p = mkPacket(0x4444, HazardState::Confirmed, 1, 1, h.now, tr, sh);
  r.onRadio(p.data(), p.size());
  CHECK(!r.alerting(), "no driver alert for opposite-carriageway hazard");
  CHECK(h.countObs("alert-ineligible", "different carriageway") == 1, "reason logged");
}

static void testRelay() {
  printf("receiver: relay eligibility, backoff, cancellation, hop limit\n");
  TestHal h; CarReceiver a(h, "CAR-A"); a.begin();
  double hd; double th; LatLon hz = nb(10800, &th, 4);
  a.onGps(fix(nb(9600, &hd), 80, (float)hd, h.now));
  auto p = mkPacket(0x5555, HazardState::Provisional, 1, 1, h.now, hz, th);
  a.onRadio(p.data(), p.size());
  CHECK(h.countObs("relay-scheduled") == 1, "A schedules relay (1.2 km upstream)");
  for (int i = 0; i < 10; ++i) { h.now += 100; a.tick(); }
  CHECK(h.radio.size() == 1, "A relays after randomized backoff");
  HazardPacket q; decodePacket(h.radio[0].data(), h.radio[0].size(), q);
  CHECK(q.hop == 1 && q.originTxDs == (uint32_t)((h.now - 1000 - cfg::kEpochUnixMs) / 100) + 0 * 1, "hop 1, original tx time preserved");
  // cancellation: another node further upstream relays the same seq first
  auto p2 = mkPacket(0x5555, HazardState::Provisional, 1, 2, h.now, hz, th);
  a.onRadio(p2.data(), p2.size());
  auto other = mkPacket(0x5555, HazardState::Provisional, 1, 2, h.now, hz, th, 1, nb(9300));
  a.onRadio(other.data(), other.size());
  CHECK(h.countObs("relay-cancel") == 1, "redundant forward cancelled");
  for (int i = 0; i < 10; ++i) { h.now += 100; a.tick(); }
  CHECK(h.radio.size() == 1, "no second relay after cancellation");
  // downstream receiver does not relay
  TestHal h2; CarReceiver d(h2, "CAR-D"); d.begin();
  d.onGps(fix(nb(11500, &hd), 80, (float)hd, h2.now));
  auto p3 = mkPacket(0x6666, HazardState::Confirmed, 1, 1, h2.now, hz, th);
  d.onRadio(p3.data(), p3.size());
  CHECK(h2.countObs("relay-skip", "downstream") == 1, "downstream receiver does not relay");
  // hop limit
  TestHal h3; CarReceiver e(h3, "CAR-E"); e.begin();
  e.onGps(fix(nb(6000, &hd), 80, (float)hd, h3.now));
  auto p4 = mkPacket(0x7777, HazardState::Confirmed, 1, 1, h3.now, hz, th, 3, nb(7000));
  e.onRadio(p4.data(), p4.size());
  CHECK(h3.countObs("relay-skip", "hop limit") == 1, "hop limit enforced");
  CHECK(e.alerting(), "but still alerts its own driver");
}

static void testQueue() {
  printf("truck: queue of stopped broadcasters\n");
  TestHal h; TruckUnit t(h, "TRUCK-Q1"); t.begin(); t.onLux(2);
  double th;
  // two other stopped trucks broadcasting nearby
  auto feed = [&]() {
    for (uint32_t s = 0; s < 2; ++s) {
      HazardPacket p; p.eventId = 0x9000 + s; p.source = 0x8000 + s; p.state = HazardState::Provisional; p.revision = 1;
      p.seq = (uint16_t)(h.now / 1000); p.originTxDs = (uint32_t)((h.now - cfg::kEpochUnixMs) / 100);
      LatLon q = nb(10800 + 40 + 30 * s, &th, 4);
      p.latE6 = (int32_t)lround(q.lat * 1e6); p.lonE6 = (int32_t)lround(q.lon * 1e6); p.sender = p.source;
      uint8_t b[64]; size_t n = encodePacket(p, b, sizeof b); t.onRadio(b, n);
    }
  };
  feed();
  driveAndStop(h, t, 10600, 10800, 4);
  for (int s = 0; s < 20; ++s) { feed(); driveAndStop(h, t, 10800, 10800, 1); }
  CHECK(t.state() == TruckState::Queue, "ordinary queue classified QUEUE, not HAZARD");
  CHECK(h.strobe == StrobeMode::Caution, "queue uses caution flash");
  t.onButton();
  CHECK(t.state() == TruckState::Hazard, "manual breakdown inside a queue -> HAZARD");
}

int main() {
  testPacket();
  testRoads();
  testTruckHazard();
  testTruckSafeStop();
  testTruckShortStop();
  testGpsSanity();
  testManual();
  testReceiver();
  testOpposite();
  testRelay();
  testQueue();
  printf("\n%d passed, %d failed\n", gPass, gFail);
  return gFail ? 1 : 0;
}

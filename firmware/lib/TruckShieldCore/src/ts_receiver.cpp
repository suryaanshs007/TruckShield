#include "ts_receiver.h"

#include <math.h>
#include <stdio.h>
#include <string.h>

#include "ts_json.h"

namespace ts {

CarReceiver::CarReceiver(Hal& hal, const char* id) : hal_(hal) {
  strncpy(id_, id, sizeof(id_) - 1);
  id_[sizeof(id_) - 1] = 0;
  pseudo_ = fnv1a(id_, 0x5eed7a11u);
}

void CarReceiver::begin() {
  roads_.loadDefault();
  JsonW j;
  j.str("fw", TS_FW_VERSION).str("role", "receiver").hex32("pseudo", pseudo_).u32("roads", roads_.count());
  hal_.obs("boot", j.done());
  hal_.setIndicator(0, 0, 0);
  updateDisplay();
}

void CarReceiver::onUplink(bool up) {
  if (up == uplink_) return;
  uplink_ = up;
  JsonW j; j.boolean("uplink", up);
  hal_.obs("uplink", j.done());
  uint64_t now = hal_.nowMs();
  bridgeStatus(now);
  if (up)
    for (auto& e : ev_) if (e.used && e.revision > e.uploadedRev) upload(e, now);
  updateDisplay();
}

void CarReceiver::onGps(const GpsFix& f) {
  if (!f.valid || f.hdop > cfg::kMaxHdop) return;
  fix_ = f;
  haveFix_ = true;
  if (f.speedKmh > 8.0f) { heading_ = f.headingDeg; headingValid_ = true; }
  me_ = roads_.match({f.lat, f.lon}, heading_, headingValid_, cfg::kMatchMaxLateralM, cfg::kMatchMaxHeadingErr);
  uint64_t now = f.tMs;
  for (auto& e : ev_) if (e.used && !e.cleared) evaluateAlert(e, now, false);
}

CarReceiver::Ev* CarReceiver::find(uint32_t id) {
  for (auto& e : ev_) if (e.used && e.eventId == id) return &e;
  return nullptr;
}

CarReceiver::Ev* CarReceiver::alloc(uint32_t id) {
  Ev* victim = nullptr;
  for (auto& e : ev_) if (!e.used) { victim = &e; break; }
  if (!victim) {  // evict oldest cleared tombstone, else oldest event
    for (auto& e : ev_) if (e.cleared && (!victim || e.clearedAtMs < victim->clearedAtMs)) victim = &e;
    if (!victim) for (auto& e : ev_) if (!victim || e.heardAtMs < victim->heardAtMs) victim = &e;
  }
  *victim = Ev();
  victim->used = true;
  victim->eventId = id;
  return victim;
}

bool CarReceiver::seen(Ev& e, uint16_t seq) const {
  for (uint8_t i = 0; i < e.seenN && i < 8; ++i) if (e.seenSeq[i] == seq) return true;
  return false;
}
void CarReceiver::markSeen(Ev& e, uint16_t seq) {
  e.seenSeq[e.seenN % 8] = seq;
  e.seenN++;
  if (e.seenN >= 16) e.seenN = 8;
}

void CarReceiver::logRx(const HazardPacket& p, const char* verdict, const char* detail) {
  uint64_t now = hal_.nowMs();
  float d = haveFix_ ? (float)haversineM({fix_.lat, fix_.lon}, fromE6(p.latE6, p.lonE6)) : -1;
  float ds = haveFix_ ? (float)haversineM({fix_.lat, fix_.lon}, fromE6(p.senderLatE6, p.senderLonE6)) : -1;
  JsonW j;
  j.hex32("eventId", p.eventId).str("state", hazardStateName(p.state)).u32("revision", p.revision).u32("seq", p.seq)
      .u32("hop", p.hop).hex32("sender", p.sender).str("verdict", verdict).str("detail", detail)
      .num("distToHazardM", d, 0).num("distToSenderM", ds, 0)
      .i64("ageMs", (long long)now - (long long)fromDs(p.originTxDs));
  hal_.obs("radio-rx", j.done());
}

void CarReceiver::onRadio(const uint8_t* d, size_t n) {
  uint64_t now = hal_.nowMs();
  st_.rx++;
  HazardPacket p;
  if (!decodePacket(d, n, p)) {
    st_.crc++;
    JsonW j; j.str("verdict", "crc").u32("bytes", (uint32_t)n);
    hal_.obs("radio-rx", j.done());
    return;
  }
  if (p.sender == pseudo_) return;  // our own relay echoed back
  int64_t ageDs = (int64_t)toDs(now) - (int64_t)p.originTxDs;
  if (ageDs > (int64_t)p.ttlS * 10) { st_.expired++; logRx(p, "expired", "origin tx older than ttl"); return; }
  if (ageDs < -50) { st_.future++; logRx(p, "future", "timestamp ahead of clock"); return; }

  Ev* e = find(p.eventId);
  // --- redundant-forward cancellation: another node already relayed this frame further upstream
  if (e && e->relayPending && p.hop > 0 && p.revision == e->relayPkt.revision && p.seq == e->relaySeq) {
    RoadMatch hz = roads_.match(fromE6(p.latE6, p.lonE6), p.approachHeadingD10 / 10.0f,
                                !(p.flags & kFlagHeadingUncertain), cfg::kMatchMaxLateralM, cfg::kMatchMaxHeadingErr);
    RoadMatch sm = hz.ok ? roads_.projectOn(hz.road, fromE6(p.senderLatE6, p.senderLonE6), cfg::kMatchMaxLateralM) : RoadMatch();
    float senderUp = sm.ok ? hz.chainageM - sm.chainageM : -1;
    if (senderUp >= e->myUpstreamM - 100.0f) {
      e->relayPending = false;
      st_.relayCancelled++;
      JsonW j; j.hex32("eventId", p.eventId).u32("seq", p.seq).hex32("coveredBy", p.sender)
          .num("theirUpstreamM", senderUp, 0).num("myUpstreamM", e->myUpstreamM, 0);
      hal_.obs("relay-cancel", j.done());
    }
  }
  if (!e) e = alloc(p.eventId);
  else {
    if (e->cleared && p.revision <= e->revision) { st_.tombstone++; logRx(p, "tombstone", "event already cleared"); return; }
    if (p.revision < e->revision) { st_.staleRevision++; logRx(p, "stale-revision", "older revision ignored"); return; }
    if (p.revision == e->revision && seen(*e, p.seq)) { st_.duplicate++; logRx(p, "duplicate", "event/revision/seq seen"); return; }
  }
  st_.accepted++;
  bool newRevision = p.revision > e->revision || e->heardAtMs == 0;
  if (newRevision) {
    e->revision = p.revision;
    e->seenN = 0;
    e->heardAtMs = now;
    e->heardHop = p.hop;
    e->heardFrom = p.sender;
    if (!e->firstHeardMs) {
      e->firstHeardMs = now;
      e->heardDistM = haveFix_ ? (float)haversineM({fix_.lat, fix_.lon}, fromE6(p.latE6, p.lonE6)) : -1;
    }
  }
  markSeen(*e, p.seq);
  e->source = p.source;
  e->state = p.state;
  e->eventTimeDs = p.eventTimeDs;
  if (p.originTxDs > e->lastOriginTxDs) e->lastOriginTxDs = p.originTxDs;
  e->latE6 = p.latE6;
  e->lonE6 = p.lonE6;
  e->headingD10 = p.approachHeadingD10;
  e->flags = p.flags;
  logRx(p, newRevision ? "accepted-new-revision" : "accepted-refresh", p.hop ? "relayed" : "direct");

  if (p.state == HazardState::Cleared) {
    e->cleared = true;
    e->clearedAtMs = now;
    if (e->alerting) {
      e->alerting = false;
      e->why = "cleared by originator";
      bridgeAlert(*e, "clear", now);
      JsonW j; j.hex32("eventId", e->eventId).str("reason", "cleared");
      hal_.obs("alert-end", j.done());
    }
    hal_.setIndicator(0, 80, 0);
  } else {
    e->expiredAlert = false;
    evaluateAlert(*e, now, true);
  }
  evaluateRelay(*e, p, now);
  if (uplink_ && e->revision > e->uploadedRev) upload(*e, now);
  else if (e->revision > e->uploadedRev) {
    JsonW j; j.hex32("eventId", e->eventId).u32("revision", e->revision).str("reason", "no uplink: retained for data mule");
    hal_.obs("mule-hold", j.done());
  }
  updateOutputs(now);
  updateDisplay();
}

void CarReceiver::evaluateAlert(Ev& e, uint64_t now, bool fromPacket) {
  if (!haveFix_ || e.cleared) return;
  LatLon hz = fromE6(e.latE6, e.lonE6);
  bool hdgOk = !(e.flags & kFlagHeadingUncertain);
  if (!e.hzMatchValid || e.hzMatchLatE6 != e.latE6 || e.hzMatchLonE6 != e.lonE6 || e.hzMatchHeadingD10 != e.headingD10 ||
      e.hzMatchHdgOk != hdgOk) {
    e.hzMatch = roads_.match(hz, e.headingD10 / 10.0f, hdgOk, cfg::kMatchMaxLateralM, cfg::kMatchMaxHeadingErr);
    e.hzMatchValid = true; e.hzMatchHdgOk = hdgOk;
    e.hzMatchLatE6 = e.latE6; e.hzMatchLonE6 = e.lonE6; e.hzMatchHeadingD10 = e.headingD10;
  }
  const RoadMatch& hm = e.hzMatch;
  bool eligible = false;
  float dist = -1;
  const char* why = "";
  if (!me_.ok) why = "own position not matched to a carriageway";
  else if (!hm.ok) {
    // off-map fallback: straight-line + bearing, marked uncertain, only within 1 km
    double dd = haversineM({fix_.lat, fix_.lon}, hz);
    double br = bearingDeg({fix_.lat, fix_.lon}, hz);
    if (headingValid_ && dd < 1000 && angleDiff(br, heading_) < 30) { eligible = true; dist = (float)dd; why = "uncertain match (straight line)"; }
    else why = "hazard not matched to a road";
  } else if (hm.road != me_.road) {
    why = "different carriageway (opposite direction)";
  } else {
    dist = hm.chainageM - me_.chainageM;
    if (dist < -30) why = "hazard behind (already passed)";
    else if (dist > cfg::kAlertMaxM) why = "beyond alert distance";
    else { eligible = true; why = "ahead on same carriageway"; if (dist < 0) dist = 0; }
  }
  // stale: no fresh broadcast within ttl
  int64_t ageDs = (int64_t)toDs(now) - (int64_t)e.lastOriginTxDs;
  if (eligible && ageDs > (int64_t)cfg::kPacketTtlS * 10) { eligible = false; why = "stale: no fresh broadcast within ttl"; e.expiredAlert = true; }

  uint8_t level = 0;
  if (eligible) level = dist < 500 ? 4 : dist < 1000 ? 3 : dist < 2000 ? 2 : 1;
  if (eligible && !e.alerting) {
    e.alerting = true;
    e.distM = dist;
    e.level = level;
    e.why = why;
    st_.alerts++;
    JsonW j;
    j.hex32("eventId", e.eventId).str("state", hazardStateName(e.state)).u32("revision", e.revision)
        .num("forwardDistM", dist, 0).u32("hop", e.heardHop).hex32("via", e.heardFrom).str("why", why)
        .num("heardDistM", e.heardDistM, 0);
    hal_.obs("alert-start", j.done());
    bridgeAlert(e, "alert", now);
    e.lastBeepMs = 0;
  } else if (!eligible && e.alerting) {
    e.alerting = false;
    e.why = why;
    JsonW j; j.hex32("eventId", e.eventId).str("reason", why).num("lastDistM", e.distM, 0);
    hal_.obs("alert-end", j.done());
    bridgeAlert(e, e.expiredAlert ? "expired" : "end", now);
  } else if (eligible) {
    bool levelChange = level != e.level;
    e.distM = dist;
    e.level = level;
    if (levelChange || (fromPacket && e.seenN == 1) || now - e.lastBridgeMs >= 1000) bridgeAlert(e, "update", now);
  } else if (fromPacket) {
    JsonW j; j.hex32("eventId", e.eventId).str("reason", why).num("forwardDistM", dist, 0);
    hal_.obs("alert-ineligible", j.done());
  }
}

void CarReceiver::evaluateRelay(Ev& e, const HazardPacket& p, uint64_t now) {
  const char* why = nullptr;
  float myUp = 0, senderUp = 0;
  if (p.hop >= p.maxHop || p.hop >= cfg::kMaxHops) why = "hop limit";
  else if (!haveFix_) why = "no gps";
  else {
    RoadMatch hz = roads_.match(fromE6(p.latE6, p.lonE6), p.approachHeadingD10 / 10.0f,
                                !(p.flags & kFlagHeadingUncertain), cfg::kMatchMaxLateralM, cfg::kMatchMaxHeadingErr);
    if (!hz.ok) why = "hazard not on known road";
    else {
      // relay eligibility ignores OUR direction of travel: any upstream receiver can extend coverage
      RoadMatch mine = roads_.projectOn(hz.road, {fix_.lat, fix_.lon}, cfg::kMatchMaxLateralM * 2);
      RoadMatch snd = roads_.projectOn(hz.road, fromE6(p.senderLatE6, p.senderLonE6), cfg::kMatchMaxLateralM * 2);
      if (!mine.ok) why = "not near hazard carriageway";
      else {
        myUp = hz.chainageM - mine.chainageM;
        senderUp = snd.ok ? hz.chainageM - snd.chainageM : 0;
        if (myUp <= 0) why = "downstream of hazard";
        else if (myUp > cfg::kRelayMaxUpstreamM) why = "beyond relay route distance";
        else if (myUp < senderUp + cfg::kRelayMinGainM) why = "does not extend coverage upstream";
      }
    }
  }
  if (why) {
    st_.relayIneligible++;
    JsonW j; j.hex32("eventId", p.eventId).u32("seq", p.seq).u32("hop", p.hop).str("reason", why)
        .num("myUpstreamM", myUp, 0).num("senderUpstreamM", senderUp, 0);
    hal_.obs("relay-skip", j.done());
    return;
  }
  float gain = myUp - senderUp;
  float g = gain / 1500.0f;
  if (g > 1) g = 1;
  uint32_t backoff = cfg::kRelayBackoffBaseMs + hal_.rand32() % cfg::kRelayBackoffJitterMs +
                     (uint32_t)(cfg::kRelayBackoffGainMs * (1.0f - g));
  e.relayPending = true;
  e.relayAtMs = now + backoff;
  e.relaySeq = p.seq;
  e.myUpstreamM = myUp;
  e.relayPkt = p;
  JsonW j; j.hex32("eventId", p.eventId).u32("seq", p.seq).u32("hop", p.hop + 1).u32("backoffMs", backoff)
      .num("myUpstreamM", myUp, 0).num("gainM", gain, 0);
  hal_.obs("relay-scheduled", j.done());
}

void CarReceiver::sendRelay(Ev& e, uint64_t now) {
  e.relayPending = false;
  HazardPacket p = e.relayPkt;
  int64_t ageDs = (int64_t)toDs(now) - (int64_t)p.originTxDs;
  if (ageDs > (int64_t)p.ttlS * 10) {
    JsonW j; j.hex32("eventId", p.eventId).str("reason", "expired during backoff");
    hal_.obs("relay-skip", j.done());
    return;
  }
  p.hop++;
  p.sender = pseudo_;
  p.senderLatE6 = (int32_t)lround(fix_.lat * 1e6);
  p.senderLonE6 = (int32_t)lround(fix_.lon * 1e6);
  uint8_t buf[64];
  size_t n = encodePacket(p, buf, sizeof buf);
  hal_.radioSend(buf, n);
  st_.relayed++;
  JsonW j; j.hex32("eventId", p.eventId).str("state", hazardStateName(p.state)).u32("revision", p.revision)
      .u32("seq", p.seq).u32("hop", p.hop).num("myUpstreamM", e.myUpstreamM, 0).u32("bytes", (uint32_t)n);
  hal_.obs("relay-tx", j.done());
}

void CarReceiver::upload(Ev& e, uint64_t now) {
  JsonW j;
  j.str("receiverId", id_).hex32("eventId", e.eventId).hex32("source", e.source).u32("revision", e.revision)
      .str("state", hazardStateName(e.state)).num("lat", e.latE6 / 1e6, 6).num("lon", e.lonE6 / 1e6, 6)
      .num("approachHeading", e.headingD10 / 10.0, 1).boolean("dark", e.flags & kFlagDark)
      .boolean("manual", e.flags & kFlagManual).i64("detectedAtMs", (long long)fromDs(e.eventTimeDs))
      .i64("lastBroadcastMs", (long long)fromDs(e.lastOriginTxDs)).i64("heardAtMs", (long long)e.heardAtMs)
      .u32("heardHop", e.heardHop).hex32("heardFrom", e.heardFrom).i64("uploadMs", (long long)now)
      .str("via", "paired-phone").str("fw", TS_FW_VERSION);
  char topic[48];
  snprintf(topic, sizeof topic, "v1/mule/%s", id_);
  hal_.cloudPublish(topic, j.done());
  e.uploadedRev = e.revision;
  st_.uploads++;
  JsonW o; o.hex32("eventId", e.eventId).u32("revision", e.revision).i64("heldMs", (long long)(now - e.heardAtMs));
  hal_.obs("mule-upload", o.done());
  JsonW b; b.str("type", "upload").hex32("eventId", e.eventId).u32("revision", e.revision).i64("tMs", (long long)now)
      .i64("heldMs", (long long)(now - e.heardAtMs));
  hal_.bridge(b.done());
}

void CarReceiver::bridgeAlert(Ev& e, const char* kind, uint64_t now) {
  e.lastBridgeMs = now;
  JsonW j;
  j.str("type", kind).str("receiverId", id_).hex32("eventId", e.eventId).str("state", hazardStateName(e.state))
      .u32("revision", e.revision).num("distM", e.distM, 0).u32("level", e.level).u32("hop", e.heardHop)
      .hex32("via", e.heardFrom).num("lat", e.latE6 / 1e6, 6).num("lon", e.lonE6 / 1e6, 6)
      .i64("detectedAtMs", (long long)fromDs(e.eventTimeDs)).i64("lastBroadcastMs", (long long)fromDs(e.lastOriginTxDs))
      .i64("tMs", (long long)now).num("speedKmh", fix_.speedKmh, 1).str("why", e.why)
      .boolean("manual", e.flags & kFlagManual).boolean("dark", e.flags & kFlagDark);
  hal_.bridge(j.done());
}

void CarReceiver::bridgeStatus(uint64_t now) {
  lastStatusMs_ = now;
  uint8_t n = 0;
  for (auto& e : ev_) if (e.used) n++;
  JsonW j;
  j.str("type", "status").str("receiverId", id_).boolean("uplink", uplink_).u32("events", n)
      .boolean("alerting", alerting()).i64("tMs", (long long)now).u32("rx", st_.rx).u32("relayed", st_.relayed)
      .str("fw", TS_FW_VERSION);
  hal_.bridge(j.done());
}

bool CarReceiver::alerting() const {
  for (auto& e : ev_) if (e.used && e.alerting) return true;
  return false;
}
float CarReceiver::alertDistanceM() const {
  float d = -1;
  for (auto& e : ev_) if (e.used && e.alerting && (d < 0 || e.distM < d)) d = e.distM;
  return d;
}

void CarReceiver::updateOutputs(uint64_t now) {
  (void)now;
  const Ev* a = nullptr;
  for (auto& e : ev_) if (e.used && e.alerting && (!a || e.distM < a->distM)) a = &e;
  if (!a) { hal_.setIndicator(0, 0, 0); return; }
  if (a->state == HazardState::Confirmed) hal_.setIndicator(255, 30, 0);       // vermilion
  else hal_.setIndicator(255, 150, 0);                                         // amber: provisional/queue
}

void CarReceiver::tick() {
  uint64_t now = hal_.nowMs();
  for (auto& e : ev_) {
    if (!e.used) continue;
    if (e.relayPending && now >= e.relayAtMs) sendRelay(e, now);
    if (e.cleared && now - e.clearedAtMs > cfg::kTombstoneMs) { e.used = false; continue; }
    if (e.alerting) {
      // re-check freshness even without GPS updates
      evaluateAlert(e, now, false);
      if (!e.alerting) { updateOutputs(now); continue; }
      uint32_t interval = e.level >= 4 ? 400 : e.level == 3 ? 1000 : e.level == 2 ? 2000 : 4000;
      if (now - e.lastBeepMs >= interval) {
        e.lastBeepMs = now;
        hal_.beep(e.level >= 3 ? 120 : 80, e.state == HazardState::Confirmed ? 2700 : 2000);
      }
    }
  }
  if (now - lastStatusMs_ >= cfg::kBridgeStatusMs) { bridgeStatus(now); updateDisplay(); }
}

void CarReceiver::updateDisplay() {
  char l0[24], l1[24], l2[24], l3[24];
  float d = alertDistanceM();
  if (d >= 0) {
    const Ev* a = nullptr;
    for (auto& e : ev_) if (e.used && e.alerting && (!a || e.distM < a->distM)) a = &e;
    snprintf(l0, sizeof l0, "%s", a && a->state == HazardState::Confirmed ? "STOPPED TRUCK" : "CAUTION AHEAD");
    snprintf(l1, sizeof l1, "%.2f km ahead", d / 1000.0f);
    snprintf(l2, sizeof l2, "hop %u rev %u", a ? a->heardHop : 0, a ? a->revision : 0);
  } else {
    snprintf(l0, sizeof l0, "LISTENING");
    snprintf(l1, sizeof l1, "%5.1f km/h", fix_.speedKmh);
    snprintf(l2, sizeof l2, "rx %lu rly %lu", (unsigned long)st_.rx, (unsigned long)st_.relayed);
  }
  snprintf(l3, sizeof l3, "PHONE %s", uplink_ ? "ONLINE" : "NO DATA");
  hal_.display(l0, l1, l2, l3);
}

}  // namespace ts

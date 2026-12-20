#include "ts_truck.h"

#include <math.h>
#include <stdio.h>
#include <string.h>

#include "ts_json.h"

namespace ts {

static uint16_t gCloudSeq = 0;

const char* truckStateName(TruckState s) {
  switch (s) {
    case TruckState::Moving: return "MOVING";
    case TruckState::StopCandidate: return "STOP_CANDIDATE";
    case TruckState::Provisional: return "PROVISIONAL";
    case TruckState::SafeStop: return "SAFE_STOP";
    case TruckState::Hazard: return "HAZARD";
    case TruckState::Queue: return "QUEUE";
    case TruckState::Cleared: return "CLEARED";
  }
  return "?";
}

static const char* cellName(CellState c) {
  return c == CellState::Data ? "DATA" : c == CellState::SmsOnly ? "SMS_ONLY" : "DOWN";
}

TruckUnit::TruckUnit(Hal& hal, const char* id) : hal_(hal) {
  strncpy(id_, id, sizeof(id_) - 1);
  id_[sizeof(id_) - 1] = 0;
  pseudo_ = fnv1a(id_, 0x5eed7a11u);
}

void TruckUnit::begin() {
  roads_.loadDefault();
  zones_.loadDefault();
  JsonW j;
  j.str("fw", TS_FW_VERSION).str("role", "truck").hex32("pseudo", pseudo_)
      .u32("safeZones", zones_.size()).u32("safeZoneVersion", zones_.version())
      .u32("roads", roads_.count());
  hal_.obs("boot", j.done());
  updateOutputs();
  updateDisplay();
}

// ---------------------------------------------------------------- inputs ----
void TruckUnit::onLux(float lux) {
  lux_ = lux;
  // hysteresis: dark below 10 lux, light above 30 lux
  bool d = dark_ ? (lux < 30.0f) : (lux < 10.0f);
  if (d != dark_) {
    dark_ = d;
    JsonW j; j.boolean("dark", dark_).num("lux", lux, 1);
    hal_.obs("light", j.done());
    updateOutputs();
  }
}

void TruckUnit::onCell(CellState c) {
  if (c == cell_) return;
  CellState prev = cell_;
  cell_ = c;
  JsonW j; j.str("from", cellName(prev)).str("to", cellName(c)).u32("queued", qn_);
  hal_.obs("cell", j.done());
  if (cell_ == CellState::Data) flushQueue();
  updateDisplay();
}

void TruckUnit::onButton() {
  uint64_t now = hal_.nowMs();
  manual_ = true;
  JsonW j; j.str("from", truckStateName(state_));
  hal_.obs("manual", j.done());
  if (state_ == TruckState::Hazard) { publishStatus("manual-repeat", true); return; }
  if (eventId_ == 0 || state_ == TruckState::Moving || state_ == TruckState::StopCandidate ||
      state_ == TruckState::SafeStop || state_ == TruckState::Cleared) {
    if (stoppedSinceMs_ == 0) stoppedSinceMs_ = now;
    newEvent(now);
  } else {
    revision_++;
  }
  transition(TruckState::Hazard, "manual breakdown button");
}

void TruckUnit::onGps(const GpsFix& f) {
  // ---- sanity checks (5.3) ----
  const char* why = nullptr;
  if (!f.valid) why = "no-fix";
  else if (f.hdop > cfg::kMaxHdop) why = "hdop";
  else if (f.speedKmh > cfg::kMaxSpeedKmh || f.speedKmh < 0) why = "speed-spike";
  else if (haveFix_ && f.tMs > last_.tMs) {
    double d = haversineM({last_.lat, last_.lon}, {f.lat, f.lon});
    double dt = (f.tMs - last_.tMs) / 1000.0;
    if (d / dt > cfg::kMaxJumpMps && d > 30) why = "jump";
  }
  if (why) {
    rejected_++;
    JsonW j; j.str("reason", why).num("hdop", f.hdop, 1).num("speedKmh", f.speedKmh, 1).u32("rejected", rejected_);
    hal_.obs("gps-reject", j.done());
    return;
  }
  last_ = f;
  haveFix_ = true;
  uint64_t now = f.tMs;

  // recent-speed window, 1 sample per second
  if (speedHistN_ == 0 || now - speedHistT_[(speedHistI_ + 63) % 64] >= 1000) {
    speedHist_[speedHistI_] = f.speedKmh;
    speedHistT_[speedHistI_] = now;
    speedHistI_ = (speedHistI_ + 1) % 64;
    if (speedHistN_ < 64) speedHistN_++;
  }
  if (f.speedKmh > 10.0f) { movingHeading_ = f.headingDeg; movingHeadingValid_ = true; }
  match_ = roads_.match({f.lat, f.lon}, movingHeading_, movingHeadingValid_, cfg::kMatchMaxLateralM,
                        cfg::kMatchMaxHeadingErr);

  bool slow = f.speedKmh < cfg::kSlowKmh;
  bool active = state_ == TruckState::Provisional || state_ == TruckState::Hazard ||
                state_ == TruckState::Queue || state_ == TruckState::SafeStop;

  // ---- CLEARED detection: above 10 km/h for 10 s ----
  if (active) {
    if (f.speedKmh > cfg::kClearKmh) {
      if (fastSinceMs_ == 0) fastSinceMs_ = now;
      if (now - fastSinceMs_ >= cfg::kClearHoldMs) {
        if (state_ != TruckState::SafeStop) {
          revision_++;
          clearedEventId_ = eventId_;
          clearedRevision_ = revision_;
          clearRetriesLeft_ = cfg::kClearRetries;
          transition(TruckState::Cleared, "moving > 10 km/h for 10 s");
          broadcast(now);
          clearRetriesLeft_--;
        }
        bool wasSafe = state_ == TruckState::SafeStop;
        eventId_ = 0;
        manual_ = false;
        stoppedSinceMs_ = 0;
        slowCount_ = 0;
        fastSinceMs_ = 0;
        transition(TruckState::Moving, wasSafe ? "left safe zone" : "cleared");
      }
    } else {
      fastSinceMs_ = 0;
    }
  }

  switch (state_) {
    case TruckState::Moving:
    case TruckState::Cleared:
      if (slow) {
        if (slowCount_ == 0) firstSlowMs_ = now;
        if (++slowCount_ >= cfg::kSlowReadings) {
          stoppedSinceMs_ = firstSlowMs_;
          transition(TruckState::StopCandidate, "3 consecutive fixes < 2 km/h");
        }
      } else {
        slowCount_ = 0;
      }
      break;
    case TruckState::StopCandidate: {
      if (f.speedKmh > cfg::kResumeKmh) {
        slowCount_ = 0;
        stoppedSinceMs_ = 0;
        transition(TruckState::Moving, "resumed > 5 km/h");
        break;
      }
      if (inSafeZone() && last_.hdop <= cfg::kReliableHdop) {
        transition(TruckState::SafeStop, "reliable safe-zone match");
        publishStatus("safe-stop", true);
        break;
      }
      uint64_t dwell = now - stoppedSinceMs_;
      if (dwell >= cfg::kConfirmDwellMs) {
        evaluateConfirm(now, "confirmation dwell reached");
      } else if (dwell >= cfg::kProvisionalDwellMs && highRisk()) {
        if (nearbyStopped(now) >= cfg::kQueueNeighbours) {
          // other stopped broadcasters around: wait for confirmation instead of alarming
          break;
        }
        newEvent(now);
        transition(TruckState::Provisional, "high-risk stop after 5 s dwell");
      }
      break;
    }
    case TruckState::Provisional:
      if (now - stoppedSinceMs_ >= cfg::kConfirmDwellMs) evaluateConfirm(now, "confirmation dwell reached");
      break;
    case TruckState::Queue:
      if (nearbyStopped(now) == 0 && now - enteredMs_ >= cfg::kQueueEscalateMs && f.speedKmh < cfg::kSlowKmh) {
        revision_++;
        transition(TruckState::Hazard, "queue dissolved, truck still stopped");
      }
      break;
    default:
      break;
  }
  updateDisplay();
}

void TruckUnit::onRadio(const uint8_t* d, size_t n) {
  HazardPacket p;
  if (!decodePacket(d, n, p)) return;
  if (p.source == pseudo_) return;
  uint64_t now = hal_.nowMs();
  if ((int64_t)toDs(now) - (int64_t)p.originTxDs > (int64_t)p.ttlS * 10) return;
  for (uint8_t i = 0; i < nbN_; ++i) {
    if (nb_[i].source == p.source) {
      nb_[i].seenMs = now; nb_[i].st = p.state; nb_[i].pos = fromE6(p.latE6, p.lonE6);
      return;
    }
  }
  if (nbN_ < 8) nb_[nbN_++] = Neighbour{p.source, now, fromE6(p.latE6, p.lonE6), p.state};
}

// ------------------------------------------------------------- decisions ----
bool TruckUnit::highRisk() const {
  // recent cruise speed = max 1-s sample in the last 60 s (before stopping)
  float recent = 0;
  for (uint8_t i = 0; i < speedHistN_; ++i)
    if (last_.tMs - speedHistT_[i] <= cfg::kRecentWindowMs && speedHist_[i] > recent) recent = speedHist_[i];
  bool onRoad = match_.ok && fabsf(match_.lateralM) <= cfg::kOnRoadMaxLateralM;
  bool gpsOk = last_.hdop <= 3.0f;
  return onRoad && gpsOk && recent >= cfg::kHighRiskRecentKmh;
}

bool TruckUnit::inSafeZone() const { return haveFix_ && zones_.find({last_.lat, last_.lon}) >= 0; }

int TruckUnit::nearbyStopped(uint64_t now) const {
  int c = 0;
  for (uint8_t i = 0; i < nbN_; ++i) {
    if (now - nb_[i].seenMs > cfg::kQueueFreshMs) continue;
    if (nb_[i].st == HazardState::Cleared) continue;
    if (haversineM(nb_[i].pos, {last_.lat, last_.lon}) <= cfg::kQueueRadiusM) c++;
  }
  return c;
}

void TruckUnit::evaluateConfirm(uint64_t now, const char* why) {
  (void)why;
  if (inSafeZone() && last_.hdop <= cfg::kReliableHdop) {
    if (state_ == TruckState::Provisional) {
      // withdraw the provisional alert explicitly
      revision_++;
      clearedEventId_ = eventId_;
      clearedRevision_ = revision_;
      clearRetriesLeft_ = cfg::kClearRetries;
      transition(TruckState::Cleared, "provisional withdrawn: safe zone");
      broadcast(now);
      clearRetriesLeft_--;
      eventId_ = 0;
    }
    transition(TruckState::SafeStop, "safe zone at confirmation");
    publishStatus("safe-stop", true);
    return;
  }
  bool queue = nearbyStopped(now) >= cfg::kQueueNeighbours && !manual_;
  if (eventId_ == 0) newEvent(now);
  else revision_++;
  if (queue) transition(TruckState::Queue, "stopped among >= 2 stopped broadcasters (queue)");
  else transition(TruckState::Hazard, "20 s dwell outside safe zone");
}

void TruckUnit::newEvent(uint64_t now) {
  char seed[64];
  snprintf(seed, sizeof seed, "%s|%llu|%lu", id_, (unsigned long long)stoppedSinceMs_, (unsigned long)hal_.rand32());
  eventId_ = fnv1a(seed, (uint32_t)now);
  revision_ = 1;
  seq_ = 0;
  JsonW j; j.hex32("eventId", eventId_).i64("stoppedSinceMs", (long long)stoppedSinceMs_);
  hal_.obs("event-new", j.done());
}

HazardState TruckUnit::hazardState() const {
  switch (state_) {
    case TruckState::Provisional: return HazardState::Provisional;
    case TruckState::Queue: return HazardState::Queue;
    case TruckState::Cleared: return HazardState::Cleared;
    default: return HazardState::Confirmed;
  }
}

void TruckUnit::transition(TruckState next, const char* reason) {
  TruckState prev = state_;
  state_ = next;
  enteredMs_ = hal_.nowMs();
  JsonW j;
  j.str("from", truckStateName(prev)).str("to", truckStateName(next)).str("reason", reason)
      .hex32("eventId", eventId_ ? eventId_ : clearedEventId_).u32("revision", revision_)
      .i64("stoppedSinceMs", (long long)stoppedSinceMs_).boolean("dark", dark_).boolean("manual", manual_)
      .num("lat", last_.lat, 6).num("lon", last_.lon, 6).num("speedKmh", last_.speedKmh, 1)
      .boolean("onRoad", match_.ok).num("lateralM", match_.lateralM, 1)
      .str("carriageway", match_.ok ? (roads_.code(match_.road) == 'N' ? "NB" : "SB") : "?");
  hal_.obs("state", j.done());
  if (next == TruckState::Provisional || next == TruckState::Hazard || next == TruckState::Queue) {
    broadcast(enteredMs_);
    publishStatus("transition", true);
    if (cell_ == CellState::SmsOnly && next == TruckState::Hazard) sendSms("hazard");
  } else if (next == TruckState::Cleared) {
    publishStatus("clear", true);
    if (cell_ == CellState::SmsOnly) sendSms("clear");
  }
  updateOutputs();
  updateDisplay();
}

void TruckUnit::broadcast(uint64_t now) {
  HazardPacket p;
  bool clearing = state_ == TruckState::Cleared || (state_ == TruckState::Moving && clearRetriesLeft_ > 0);
  p.eventId = clearing ? clearedEventId_ : eventId_;
  p.source = pseudo_;
  p.state = clearing ? HazardState::Cleared : hazardState();
  p.revision = clearing ? clearedRevision_ : revision_;
  p.seq = ++seq_;
  p.eventTimeDs = toDs(stoppedSinceMs_ ? stoppedSinceMs_ : now);
  p.originTxDs = toDs(now);
  p.latE6 = (int32_t)lround(last_.lat * 1e6);
  p.lonE6 = (int32_t)lround(last_.lon * 1e6);
  p.approachHeadingD10 = (uint16_t)lround(movingHeading_ * 10.0f);
  p.flags = (dark_ ? kFlagDark : 0) | (manual_ ? kFlagManual : 0) | (movingHeadingValid_ ? 0 : kFlagHeadingUncertain);
  p.hop = 0;
  p.maxHop = cfg::kMaxHops;
  p.sender = pseudo_;
  p.senderLatE6 = p.latE6;
  p.senderLonE6 = p.lonE6;
  p.ttlS = cfg::kPacketTtlS;
  uint8_t buf[64];
  size_t n = encodePacket(p, buf, sizeof buf);
  hal_.radioSend(buf, n);
  lastTxMs_ = now;
  txJitterMs_ = hal_.rand32() % cfg::kRadioJitterMs;
  txCount_++;
  JsonW j;
  j.hex32("eventId", p.eventId).str("state", hazardStateName(p.state)).u32("revision", p.revision)
      .u32("seq", p.seq).u32("bytes", (uint32_t)n).u32("hop", 0).u32("txCount", txCount_)
      .num("airtimeMsSF9", loraAirtimeMs(n, 9, 125000, 1, 8, true, true), 1);
  hal_.obs("radio-tx", j.done());
}

// ------------------------------------------------------------------ cloud ----
void TruckUnit::publishStatus(const char* why, bool isTransition) {
  uint64_t now = hal_.nowMs();
  JsonW j;
  bool clearing = state_ == TruckState::Cleared;
  uint32_t ev = clearing ? clearedEventId_ : eventId_;
  j.str("id", id_).hex32("eventId", ev).u32("revision", clearing ? clearedRevision_ : revision_)
      .u32("sequence", ++gCloudSeq).str("state", truckStateName(state_)).num("lat", last_.lat, 6)
      .num("lon", last_.lon, 6).num("speedKmph", last_.speedKmh, 1).num("heading", movingHeading_, 0)
      .boolean("dark", dark_).boolean("manual", manual_)
      .i64("stoppedSince", (long long)(stoppedSinceMs_ / 1000)).i64("detectedAtMs", (long long)stoppedSinceMs_)
      .i64("ts", (long long)(now / 1000)).i64("tsMs", (long long)now).boolean("queued", false)
      .num("hdop", last_.hdop, 1).str("carriageway", match_.ok ? (roads_.code(match_.road) == 'N' ? "NB" : "SB") : "?")
      .num("chainageM", match_.chainageM, 0).num("lateralM", match_.lateralM, 1).str("why", why)
      .hex32("pseudo", pseudo_).str("fw", TS_FW_VERSION);
  char topic[48];
  snprintf(topic, sizeof topic, "v1/trucks/%s/status", id_);
  enqueue(topic, j.done(), isTransition);
  lastCloudMs_ = now;
}

void TruckUnit::publishHeartbeat() {
  uint64_t now = hal_.nowMs();
  JsonW j;
  j.str("id", id_).str("state", truckStateName(state_)).num("lat", last_.lat, 6).num("lon", last_.lon, 6)
      .num("speedKmph", last_.speedKmh, 1).i64("tsMs", (long long)now).str("fw", TS_FW_VERSION)
      .u32("safeZoneVersion", zones_.version());
  char topic[48];
  snprintf(topic, sizeof topic, "v1/trucks/%s/heartbeat", id_);
  if (cell_ == CellState::Data) hal_.cloudPublish(topic, j.done());
  lastHbMs_ = now;
}

void TruckUnit::enqueue(const char* topic, const char* json, bool isTransition) {
  if (cell_ == CellState::Data && qn_ == 0) {
    hal_.cloudPublish(topic, json);
    JsonW j; j.str("topic", topic).boolean("queued", false);
    hal_.obs("cloud-publish", j.done());
    return;
  }
  // bounded queue: drop the oldest non-transition message first, then the oldest
  if (qn_ >= cfg::kCloudQueueLen) {
    int victim = 0;
    for (int i = 0; i < qn_; ++i) if (!q_[i].transition) { victim = i; break; }
    for (int i = victim; i + 1 < qn_; ++i) q_[i] = q_[i + 1];
    qn_--;
    dropped_++;
  }
  CloudMsg& m = q_[qn_++];
  strncpy(m.topic, topic, sizeof m.topic - 1); m.topic[sizeof m.topic - 1] = 0;
  strncpy(m.json, json, sizeof m.json - 1); m.json[sizeof m.json - 1] = 0;
  m.transition = isTransition;
  if (!queueSinceMs_) queueSinceMs_ = hal_.nowMs();
  JsonW j; j.str("topic", topic).u32("depth", qn_).u32("dropped", dropped_).str("cell", cellName(cell_));
  hal_.obs("cloud-queue", j.done());
  if (cell_ == CellState::Data) flushQueue();
}

void TruckUnit::flushQueue() {
  if (cell_ != CellState::Data || qn_ == 0) return;
  uint64_t now = hal_.nowMs();
  for (uint8_t i = 0; i < qn_; ++i) {
    // mark queued=true and add the upload time; keep original ts
    char* p = strstr(q_[i].json, "\"queued\":false");
    if (p) memcpy(p, "\"queued\":true ", 14);
    char out[680];
    size_t L = strlen(q_[i].json);
    if (L > 0 && L < sizeof(out) - 40) {
      memcpy(out, q_[i].json, L - 1);
      snprintf(out + L - 1, sizeof(out) - (L - 1), ",\"uploadMs\":%llu}", (unsigned long long)now);
      hal_.cloudPublish(q_[i].topic, out);
    }
  }
  JsonW j; j.u32("flushed", qn_).i64("queuedForMs", (long long)(now - queueSinceMs_));
  hal_.obs("cloud-flush", j.done());
  qn_ = 0;
  queueSinceMs_ = 0;
}

void TruckUnit::sendSms(const char* why) {
  char sms[120];
  snprintf(sms, sizeof sms, "TS1,%s,%08lx,%u,%s,%.5f,%.5f,%llu", id_, (unsigned long)(eventId_ ? eventId_ : clearedEventId_),
           revision_, truckStateName(state_), last_.lat, last_.lon, (unsigned long long)(hal_.nowMs() / 1000));
  JsonW j; j.str("text", sms).str("why", why);
  char topic[48];
  snprintf(topic, sizeof topic, "v1/sms/%s", id_);
  hal_.cloudPublish(topic, j.done());
  hal_.obs("sms", j.done());
}

// ------------------------------------------------------------------- tick ----
void TruckUnit::tick() {
  uint64_t now = hal_.nowMs();
  bool radioActive = state_ == TruckState::Provisional || state_ == TruckState::Hazard || state_ == TruckState::Queue;
  uint32_t period = state_ == TruckState::Queue ? cfg::kQueueRadioPeriodMs : cfg::kRadioPeriodMs;
  if (radioActive && now - lastTxMs_ >= period + txJitterMs_) broadcast(now);
  if (!radioActive && clearRetriesLeft_ > 0 && now - lastTxMs_ >= cfg::kClearRetryMs + txJitterMs_) {
    broadcast(now);
    clearRetriesLeft_--;
  }
  if ((state_ == TruckState::Hazard || state_ == TruckState::Queue) && now - lastCloudMs_ >= cfg::kCloudHazardPeriodMs) {
    publishStatus("refresh", false);
  }
  if ((state_ == TruckState::Moving || state_ == TruckState::StopCandidate) && now - lastHbMs_ >= cfg::kHeartbeatMs) {
    publishHeartbeat();
  }
}

void TruckUnit::updateOutputs() {
  StrobeMode m = StrobeMode::Off;
  if (state_ == TruckState::Hazard) m = dark_ ? StrobeMode::Full : StrobeMode::Low;
  else if (state_ == TruckState::Provisional || state_ == TruckState::Queue) m = StrobeMode::Caution;
  if (m != strobe_) {
    strobe_ = m;
    hal_.setStrobe(m);
    JsonW j; j.u32("mode", (uint32_t)m).str("name", m == StrobeMode::Full ? "FULL" : m == StrobeMode::Low ? "LOW" : m == StrobeMode::Caution ? "CAUTION" : "OFF");
    hal_.obs("strobe", j.done());
  }
}

void TruckUnit::updateDisplay() {
  char l0[24], l1[24], l2[24], l3[24];
  snprintf(l0, sizeof l0, "%s", truckStateName(state_));
  snprintf(l1, sizeof l1, "%5.1f km/h %s", last_.speedKmh, dark_ ? "DARK" : "DAY");
  unsigned dwell = stoppedSinceMs_ && haveFix_ && last_.tMs > stoppedSinceMs_ ? (unsigned)((last_.tMs - stoppedSinceMs_) / 1000) : 0;
  snprintf(l2, sizeof l2, "dwell %us tx %u", dwell, txCount_);
  snprintf(l3, sizeof l3, "NET %s q%u", cellName(cell_), qn_);
  hal_.display(l0, l1, l2, l3);
}

}  // namespace ts

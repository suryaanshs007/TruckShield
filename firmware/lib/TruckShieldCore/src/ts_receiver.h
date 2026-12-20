// Car receiver (build.md 6.1 - 6.4): listen, warn, relay, data-mule, phone bridge.
#pragma once
#include <stdint.h>

#include "ts_config.h"
#include "ts_geo.h"
#include "ts_hal.h"
#include "ts_packet.h"
#include "ts_truck.h"  // GpsFix

namespace ts {

struct ReceiverStats {
  uint32_t rx = 0, accepted = 0, duplicate = 0, staleRevision = 0, expired = 0, crc = 0, tombstone = 0,
           relayed = 0, relayCancelled = 0, relayIneligible = 0, alerts = 0, uploads = 0, future = 0;
};

class CarReceiver {
 public:
  CarReceiver(Hal& hal, const char* id);
  void begin();
  void onGps(const GpsFix& f);
  // uplink = paired phone currently has mobile data (or optional modem).
  void onUplink(bool up);
  void onRadio(const uint8_t* d, size_t n);
  void tick();
  const ReceiverStats& stats() const { return st_; }
  bool alerting() const;
  float alertDistanceM() const;

 private:
  struct Ev {
    bool used = false;
    uint32_t eventId = 0, source = 0;
    uint8_t revision = 0;
    HazardState state = HazardState::Provisional;
    uint32_t eventTimeDs = 0, lastOriginTxDs = 0;
    int32_t latE6 = 0, lonE6 = 0;
    uint16_t headingD10 = 0;
    uint8_t flags = 0;
    // road match of the hazard position, cached: it only changes when a packet moves the hazard
    RoadMatch hzMatch;
    bool hzMatchValid = false, hzMatchHdgOk = false;
    int32_t hzMatchLatE6 = 0, hzMatchLonE6 = 0;
    uint16_t hzMatchHeadingD10 = 0;
    uint32_t seenSeq[8] = {0};     // last 8 seqs seen for current revision
    uint8_t seenN = 0;
    bool cleared = false;
    uint64_t clearedAtMs = 0;
    uint64_t heardAtMs = 0;        // first heard (this revision)
    uint64_t firstHeardMs = 0;
    uint8_t heardHop = 0;
    uint32_t heardFrom = 0;
    float heardDistM = -1;         // straight-line distance truck->me at first receipt
    // alert
    bool alerting = false;
    bool expiredAlert = false;
    float distM = -1;
    uint8_t level = 0;
    uint64_t lastBeepMs = 0, lastBridgeMs = 0;
    const char* why = "";
    // relay
    bool relayPending = false;
    uint64_t relayAtMs = 0;
    uint16_t relaySeq = 0;
    float myUpstreamM = 0;
    HazardPacket relayPkt;
    // mule
    uint8_t uploadedRev = 0;
  };

  Ev* find(uint32_t id);
  Ev* alloc(uint32_t id);
  bool seen(Ev& e, uint16_t seq) const;
  void markSeen(Ev& e, uint16_t seq);
  void evaluateAlert(Ev& e, uint64_t now, bool fromPacket);
  void evaluateRelay(Ev& e, const HazardPacket& p, uint64_t now);
  void sendRelay(Ev& e, uint64_t now);
  void upload(Ev& e, uint64_t now);
  void bridgeAlert(Ev& e, const char* kind, uint64_t now);
  void bridgeStatus(uint64_t now);
  void updateOutputs(uint64_t now);
  void updateDisplay();
  void logRx(const HazardPacket& p, const char* verdict, const char* detail);
  uint32_t toDs(uint64_t ms) const { return (uint32_t)((ms - cfg::kEpochUnixMs) / 100ULL); }
  uint64_t fromDs(uint32_t ds) const { return cfg::kEpochUnixMs + (uint64_t)ds * 100ULL; }

  Hal& hal_;
  char id_[24];
  uint32_t pseudo_;
  RoadModel roads_;
  GpsFix fix_;
  bool haveFix_ = false;
  float heading_ = 0;
  bool headingValid_ = false;
  RoadMatch me_;
  bool uplink_ = false;
  Ev ev_[cfg::kMaxEvents];
  ReceiverStats st_;
  uint64_t lastStatusMs_ = 0;
};

}  // namespace ts

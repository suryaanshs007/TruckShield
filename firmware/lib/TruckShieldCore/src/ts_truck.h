// Truck unit state machine (build.md 5.1 - 5.3).
#pragma once
#include <stdint.h>

#include "ts_config.h"
#include "ts_geo.h"
#include "ts_hal.h"
#include "ts_packet.h"

namespace ts {

enum class TruckState : uint8_t { Moving, StopCandidate, Provisional, SafeStop, Hazard, Queue, Cleared };
const char* truckStateName(TruckState s);

struct GpsFix {
  bool valid = false;
  double lat = 0, lon = 0;
  float speedKmh = 0;
  float headingDeg = 0;
  float hdop = 99;
  uint64_t tMs = 0;
};

class TruckUnit {
 public:
  TruckUnit(Hal& hal, const char* id);
  void begin();
  void onGps(const GpsFix& f);
  void onLux(float lux);              // ambient light from the LDR
  void onButton();                    // manual breakdown (any state -> HAZARD)
  void onCell(CellState c);
  void onRadio(const uint8_t* d, size_t n);  // trucks also listen (queue detection)
  void tick();                        // call >= 10 Hz; uses hal.nowMs()

  TruckState state() const { return state_; }
  bool dark() const { return dark_; }
  uint32_t eventId() const { return eventId_; }
  uint8_t revision() const { return revision_; }
  uint16_t txCount() const { return txCount_; }
  uint8_t queued() const { return qn_; }

 private:
  struct Neighbour { uint32_t source; uint64_t seenMs; LatLon pos; HazardState st; };
  struct CloudMsg { char topic[48]; char json[600]; bool transition; };

  void transition(TruckState next, const char* reason);
  void newEvent(uint64_t now);
  void broadcast(uint64_t now);
  void publishStatus(const char* why, bool transition);
  void publishHeartbeat();
  void enqueue(const char* topic, const char* json, bool transition);
  void flushQueue();
  void sendSms(const char* why);
  void evaluateConfirm(uint64_t now, const char* why);
  void updateOutputs();
  void updateDisplay();
  int nearbyStopped(uint64_t now) const;
  bool highRisk() const;
  bool inSafeZone() const;
  uint32_t toDs(uint64_t ms) const { return (uint32_t)((ms - cfg::kEpochUnixMs) / 100ULL); }
  HazardState hazardState() const;

  Hal& hal_;
  char id_[24];
  uint32_t pseudo_;
  RoadModel roads_;
  SafeZones zones_;

  TruckState state_ = TruckState::Moving;
  CellState cell_ = CellState::Data;
  bool dark_ = false;
  float lux_ = 500;
  bool manual_ = false;

  GpsFix last_;          // last accepted fix
  bool haveFix_ = false;
  uint32_t rejected_ = 0;
  uint8_t slowCount_ = 0;
  uint64_t firstSlowMs_ = 0;
  uint64_t stoppedSinceMs_ = 0;
  uint64_t fastSinceMs_ = 0;
  float movingHeading_ = 0;
  bool movingHeadingValid_ = false;
  // recent speed window (1 sample/s)
  float speedHist_[64];
  uint64_t speedHistT_[64];
  uint8_t speedHistN_ = 0, speedHistI_ = 0;
  RoadMatch match_;

  uint32_t eventId_ = 0;
  uint8_t revision_ = 0;
  uint16_t seq_ = 0;
  uint16_t txCount_ = 0;
  uint64_t lastTxMs_ = 0, lastCloudMs_ = 0, lastHbMs_ = 0, queueSinceMs_ = 0;
  uint8_t clearRetriesLeft_ = 0;
  uint32_t txJitterMs_ = 0;
  uint32_t clearedEventId_ = 0;
  uint8_t clearedRevision_ = 0;
  uint64_t enteredMs_ = 0;

  Neighbour nb_[8];
  uint8_t nbN_ = 0;

  CloudMsg q_[cfg::kCloudQueueLen];
  uint8_t qn_ = 0;
  uint32_t dropped_ = 0;
  StrobeMode strobe_ = StrobeMode::Off;
};

}  // namespace ts

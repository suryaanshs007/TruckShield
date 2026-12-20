// TruckShield shared firmware parameters.
// These are TEST PARAMETERS from build.md section 5.1, not validated field values.
#pragma once
#include <stdint.h>

#define TS_FW_VERSION "ts-core 1.0.0"

namespace ts {
namespace cfg {
// ---- time base -------------------------------------------------------------
// Packet times are deciseconds since 2026-01-01T00:00:00Z (u32 wraps after 13.6 years).
constexpr uint64_t kEpochUnixMs = 1767225600000ULL;

// ---- GPS sanity ------------------------------------------------------------
constexpr float kMaxHdop = 4.0f;          // reject fixes worse than this
constexpr float kReliableHdop = 2.0f;     // required for a "reliable" safe-zone match
constexpr float kMaxJumpMps = 70.0f;      // > 252 km/h implied motion = impossible jump
constexpr float kMaxSpeedKmh = 160.0f;    // speed spike filter

// ---- truck state machine (5.1) -------------------------------------------------
constexpr float kSlowKmh = 2.0f;          // MOVING -> STOP_CANDIDATE threshold
constexpr uint8_t kSlowReadings = 3;      // consecutive slow fixes required
constexpr float kResumeKmh = 5.0f;        // STOP_CANDIDATE -> MOVING
constexpr float kClearKmh = 10.0f;        // active -> CLEARED when above ...
constexpr uint32_t kClearHoldMs = 10000;  // ... for this long
constexpr uint32_t kProvisionalDwellMs = 5000;   // trial value (baseline 120 s)
constexpr uint32_t kConfirmDwellMs = 20000;      // trial value (baseline 120 s)
constexpr float kHighRiskRecentKmh = 30.0f;      // recent cruise speed that marks a live carriageway
constexpr float kOnRoadMaxLateralM = 25.0f;      // matched to a carriageway (incl. shoulder)
constexpr uint32_t kRecentWindowMs = 60000;      // recent road-speed window
constexpr uint8_t kQueueNeighbours = 2;          // other stopped broadcasters => queue
constexpr float kQueueRadiusM = 250.0f;
constexpr uint32_t kQueueFreshMs = 15000;
constexpr uint32_t kQueueEscalateMs = 60000;     // queue dissolved but still stopped => hazard

// ---- transmissions (5.2) ------------------------------------------------------
constexpr uint32_t kRadioPeriodMs = 5000;        // hazard / provisional broadcast
constexpr uint32_t kQueueRadioPeriodMs = 15000;  // QUEUE cautions are lower urgency: lower channel load
constexpr uint32_t kRadioJitterMs = 1500;        // random extra delay per broadcast (ALOHA: avoids lock-step collisions)
constexpr uint32_t kCloudHazardPeriodMs = 10000; // hazard refresh to cloud
constexpr uint32_t kHeartbeatMs = 30000;
constexpr uint8_t kClearRetries = 4;
constexpr uint32_t kClearRetryMs = 3000;
constexpr uint16_t kPacketTtlS = 30;             // freshness window from ORIGINAL tx time
constexpr uint8_t kMaxHops = 3;                  // three-forward limit
constexpr uint8_t kCloudQueueLen = 24;

// ---- receiver (6.x) ------------------------------------------------------------
constexpr float kMatchMaxLateralM = 60.0f;
constexpr float kMatchMaxHeadingErr = 50.0f;
constexpr float kAlertMaxM = 6000.0f;            // forward distance eligible for driver alert
constexpr float kRelayMaxUpstreamM = 8000.0f;    // relay only within this route distance
constexpr float kRelayMinGainM = 300.0f;         // must extend coverage upstream by this much
constexpr uint16_t kRelayBackoffBaseMs = 80;
constexpr uint16_t kRelayBackoffJitterMs = 300;
constexpr uint16_t kRelayBackoffGainMs = 2500;   // must exceed airtime (~330 ms at SF9) + latency so lesser relays can hear and cancel
constexpr uint32_t kTombstoneMs = 30UL * 60UL * 1000UL;  // keep clearances 30 min
constexpr uint8_t kMaxEvents = 12;
constexpr uint32_t kBridgeStatusMs = 5000;
}  // namespace cfg
}  // namespace ts

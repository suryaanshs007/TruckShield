// Hazard radio packet (build.md 6.3). Fixed 51-byte little-endian frame + CRC-16/CCITT.
// The CRC is an integrity check against corruption, NOT authentication (see docs/limitations).
#pragma once
#include <stddef.h>
#include <stdint.h>

namespace ts {

enum class HazardState : uint8_t { Provisional = 1, Confirmed = 2, Queue = 3, Cleared = 4 };
const char* hazardStateName(HazardState s);

enum PacketFlags : uint8_t {
  kFlagDark = 1 << 0,
  kFlagManual = 1 << 1,
  kFlagHeadingUncertain = 1 << 2,
};

struct HazardPacket {
  uint8_t version = 1;
  uint8_t type = 1;            // 1 = stationary-vehicle hazard
  uint32_t eventId = 0;
  uint32_t source = 0;         // pseudonymous originator (hashed truck id)
  HazardState state = HazardState::Provisional;
  uint8_t revision = 0;
  uint16_t seq = 0;            // originator broadcast sequence
  uint32_t eventTimeDs = 0;    // detection time (stoppedSince), ds since 2026-01-01Z
  uint32_t originTxDs = 0;     // ORIGINAL broadcast time; never changed by relays
  int32_t latE6 = 0;
  int32_t lonE6 = 0;
  uint16_t approachHeadingD10 = 0;  // last reliable moving heading, 0.1 deg
  uint8_t flags = 0;
  uint8_t hop = 0;             // 0 = from originator
  uint8_t maxHop = 3;
  uint32_t sender = 0;         // current transmitter (pseudonymous)
  int32_t senderLatE6 = 0;
  int32_t senderLonE6 = 0;
  uint16_t ttlS = 30;
};

static const size_t kPacketSize = 51;

uint16_t crc16ccitt(const uint8_t* d, size_t n);
size_t encodePacket(const HazardPacket& p, uint8_t* out, size_t cap);
// Returns false on short frame, bad version or CRC mismatch.
bool decodePacket(const uint8_t* in, size_t n, HazardPacket& p);

// LoRa time-on-air (Semtech AN1200.13). bw in Hz, cr 1..4 for 4/5..4/8.
double loraAirtimeMs(size_t payloadBytes, int sf, double bwHz, int cr, int preamble, bool explicitHeader,
                     bool crcOn);

// Hex helpers for the MQTT-backed radio transport.
size_t toHex(const uint8_t* d, size_t n, char* out, size_t cap);
size_t fromHex(const char* s, uint8_t* out, size_t cap);

uint32_t fnv1a(const char* s, uint32_t salt);

}  // namespace ts

#include "ts_packet.h"

#include <math.h>
#include <string.h>

namespace ts {

const char* hazardStateName(HazardState s) {
  switch (s) {
    case HazardState::Provisional: return "PROVISIONAL";
    case HazardState::Confirmed: return "CONFIRMED";
    case HazardState::Queue: return "QUEUE";
    case HazardState::Cleared: return "CLEARED";
  }
  return "?";
}

uint16_t crc16ccitt(const uint8_t* d, size_t n) {
  uint16_t crc = 0xFFFF;
  for (size_t i = 0; i < n; ++i) {
    crc ^= (uint16_t)d[i] << 8;
    for (int b = 0; b < 8; ++b) crc = (crc & 0x8000) ? (uint16_t)((crc << 1) ^ 0x1021) : (uint16_t)(crc << 1);
  }
  return crc;
}

namespace {
struct W {
  uint8_t* p; size_t n; size_t cap;
  void u8(uint8_t v) { if (n < cap) p[n] = v; n++; }
  void u16(uint16_t v) { u8(v & 0xFF); u8(v >> 8); }
  void u32(uint32_t v) { u16(v & 0xFFFF); u16(v >> 16); }
  void i32(int32_t v) { u32((uint32_t)v); }
};
struct Rd {
  const uint8_t* p; size_t n; size_t i;
  uint8_t u8() { return i < n ? p[i++] : 0; }
  uint16_t u16() { uint16_t a = u8(); return (uint16_t)(a | (u8() << 8)); }
  uint32_t u32() { uint32_t a = u16(); return a | ((uint32_t)u16() << 16); }
  int32_t i32() { return (int32_t)u32(); }
};
}  // namespace

size_t encodePacket(const HazardPacket& p, uint8_t* out, size_t cap) {
  if (cap < kPacketSize) return 0;
  W w{out, 0, cap};
  w.u8(p.version); w.u8(p.type); w.u32(p.eventId); w.u32(p.source);
  w.u8((uint8_t)p.state); w.u8(p.revision); w.u16(p.seq);
  w.u32(p.eventTimeDs); w.u32(p.originTxDs); w.i32(p.latE6); w.i32(p.lonE6);
  w.u16(p.approachHeadingD10); w.u8(p.flags); w.u8(p.hop); w.u8(p.maxHop);
  w.u32(p.sender); w.i32(p.senderLatE6); w.i32(p.senderLonE6); w.u16(p.ttlS);
  uint16_t c = crc16ccitt(out, w.n);
  w.u16(c);
  return w.n;
}

bool decodePacket(const uint8_t* in, size_t n, HazardPacket& p) {
  if (n != kPacketSize) return false;
  uint16_t want = (uint16_t)(in[n - 2] | (in[n - 1] << 8));
  if (crc16ccitt(in, n - 2) != want) return false;
  Rd r{in, n, 0};
  p.version = r.u8();
  if (p.version != 1) return false;
  p.type = r.u8(); p.eventId = r.u32(); p.source = r.u32();
  uint8_t st = r.u8();
  if (st < 1 || st > 4) return false;
  p.state = (HazardState)st;
  p.revision = r.u8(); p.seq = r.u16();
  p.eventTimeDs = r.u32(); p.originTxDs = r.u32(); p.latE6 = r.i32(); p.lonE6 = r.i32();
  p.approachHeadingD10 = r.u16(); p.flags = r.u8(); p.hop = r.u8(); p.maxHop = r.u8();
  p.sender = r.u32(); p.senderLatE6 = r.i32(); p.senderLonE6 = r.i32(); p.ttlS = r.u16();
  return true;
}

double loraAirtimeMs(size_t pl, int sf, double bw, int cr, int preamble, bool explicitHeader, bool crcOn) {
  double tsym = pow(2.0, sf) / bw * 1000.0;
  int de = (tsym > 16.0) ? 1 : 0;  // low data-rate optimisation
  int ih = explicitHeader ? 0 : 1;
  double num = 8.0 * pl - 4.0 * sf + 28 + 16 * (crcOn ? 1 : 0) - 20 * ih;
  double den = 4.0 * (sf - 2 * de);
  double nPayload = 8 + fmax(ceil(num / den) * (cr + 4), 0.0);
  return (preamble + 4.25) * tsym + nPayload * tsym;
}

size_t toHex(const uint8_t* d, size_t n, char* out, size_t cap) {
  static const char* hx = "0123456789abcdef";
  if (cap < n * 2 + 1) return 0;
  for (size_t i = 0; i < n; ++i) { out[2 * i] = hx[d[i] >> 4]; out[2 * i + 1] = hx[d[i] & 15]; }
  out[2 * n] = 0;
  return 2 * n;
}

static int hv(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

size_t fromHex(const char* s, uint8_t* out, size_t cap) {
  size_t n = 0;
  while (s[0] && s[1] && n < cap) {
    int a = hv(s[0]), b = hv(s[1]);
    if (a < 0 || b < 0) break;
    out[n++] = (uint8_t)(a * 16 + b);
    s += 2;
  }
  return n;
}

uint32_t fnv1a(const char* s, uint32_t salt) {
  uint32_t h = 2166136261u ^ salt;
  while (*s) { h ^= (uint8_t)*s++; h *= 16777619u; }
  return h;
}

}  // namespace ts

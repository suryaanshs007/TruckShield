// Native host runner for the shared TruckShield firmware core.
// Runs the SAME TruckShieldCore logic that is compiled for the ESP32, with a line protocol on
// stdin/stdout. sim/src/device-host.ts bridges these lines to the MQTT topics used by Wokwi boards.
//
// stdin:  t <nowMs> | gps <tMs> <lat> <lon> <kmh> <hdg> <hdop> <valid> | lux <v> | cell <0|1|2>
//         | btn | rx <hex> | mute <0|1> | quit
// stdout: radio <hex> | cloud <topic> <json> | obs <kind> <json> | bridge <json> | io <json> | ack <ms>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <iostream>
#include <string>

#include "TruckShieldCore.h"

using namespace ts;

class HostHal : public Hal {
 public:
  uint64_t now = 0;
  uint64_t rng = 0x9E3779B97F4A7C15ULL;
  uint64_t nowMs() override { return now; }
  void radioSend(const uint8_t* d, size_t n) override {
    char hex[200];
    toHex(d, n, hex, sizeof hex);
    printf("radio %s\n", hex);
  }
  void cloudPublish(const char* topic, const char* json) override { printf("cloud %s %s\n", topic, json); }
  void obs(const char* kind, const char* json) override { printf("obs %s %s\n", kind, json); }
  void bridge(const char* json) override { printf("bridge %s\n", json); }
  uint32_t rand32() override {  // xorshift64*, seeded per device for reproducible runs
    rng ^= rng >> 12; rng ^= rng << 25; rng ^= rng >> 27;
    return (uint32_t)((rng * 2685821657736338717ULL) >> 32);
  }
  void setStrobe(StrobeMode m) override { printf("io {\"strobe\":%d}\n", (int)m); }
  void setIndicator(uint8_t r, uint8_t g, uint8_t b) override { printf("io {\"led\":[%d,%d,%d]}\n", r, g, b); }
  // A muted buzzer still reports the beep (visual indicator stays) but flags that no sound was made.
  void beep(uint16_t ms, uint16_t hz) override { printf("io {\"beep\":{\"ms\":%d,\"hz\":%d,\"t\":%llu,\"muted\":%s}}\n", ms, hz, (unsigned long long)now, muted ? "true" : "false"); }
  bool muted = false;
  void display(const char* a, const char* b, const char* c, const char* d) override {
    if (!strcmp(a, l[0]) && !strcmp(b, l[1]) && !strcmp(c, l[2]) && !strcmp(d, l[3])) return;
    snprintf(l[0], 24, "%s", a); snprintf(l[1], 24, "%s", b); snprintf(l[2], 24, "%s", c); snprintf(l[3], 24, "%s", d);
    printf("io {\"display\":[\"%s\",\"%s\",\"%s\",\"%s\"]}\n", a, b, c, d);
  }
  char l[4][24] = {{0}};
};

int main(int argc, char** argv) {
  const char* role = "truck";
  const char* id = "TRUCK-01";
  uint64_t seed = 1;
  for (int i = 1; i + 1 < argc; ++i) {
    if (!strcmp(argv[i], "--role")) role = argv[++i];
    else if (!strcmp(argv[i], "--id")) id = argv[++i];
    else if (!strcmp(argv[i], "--seed")) seed = strtoull(argv[++i], nullptr, 10);
  }
  setvbuf(stdout, nullptr, _IOFBF, 1 << 16);
  HostHal hal;
  hal.rng ^= seed * 0x2545F4914F6CDD1DULL + 1;
  bool isTruck = !strcmp(role, "truck");
  TruckUnit* truck = isTruck ? new TruckUnit(hal, id) : nullptr;
  CarReceiver* rx = isTruck ? nullptr : new CarReceiver(hal, id);
  if (truck) truck->begin(); else rx->begin();
  printf("ready %s %s %s\n", role, id, TS_FW_VERSION);
  fflush(stdout);

  std::string line;
  while (std::getline(std::cin, line)) {
    const char* s = line.c_str();
    if (!strncmp(s, "t ", 2)) {
      hal.now = strtoull(s + 2, nullptr, 10);
      if (truck) truck->tick(); else rx->tick();
      printf("ack %llu\n", (unsigned long long)hal.now);
      fflush(stdout);
    } else if (!strncmp(s, "gps ", 4)) {
      GpsFix f;
      unsigned long long t; double lat, lon; float kmh, hdg, hdop; int valid;
      if (sscanf(s + 4, "%llu %lf %lf %f %f %f %d", &t, &lat, &lon, &kmh, &hdg, &hdop, &valid) == 7) {
        f.tMs = t; f.lat = lat; f.lon = lon; f.speedKmh = kmh; f.headingDeg = hdg; f.hdop = hdop; f.valid = valid != 0;
        if (t > hal.now) hal.now = t;
        if (truck) truck->onGps(f); else rx->onGps(f);
      }
    } else if (!strncmp(s, "lux ", 4)) {
      if (truck) truck->onLux((float)atof(s + 4));
    } else if (!strncmp(s, "cell ", 5)) {
      int c = atoi(s + 5);
      if (truck) truck->onCell((CellState)c); else rx->onUplink(c == 2);
    } else if (!strcmp(s, "btn")) {
      if (truck) truck->onButton();
    } else if (!strncmp(s, "rx ", 3)) {
      uint8_t buf[128];
      size_t n = fromHex(s + 3, buf, sizeof buf);
      if (truck) truck->onRadio(buf, n); else rx->onRadio(buf, n);
    } else if (!strncmp(s, "mute ", 5)) {
      hal.muted = atoi(s + 5) != 0;
      printf("obs mute {\"muted\":%s}\n", hal.muted ? "true" : "false");
    } else if (!strcmp(s, "quit")) {
      break;
    }
    fflush(stdout);
  }
  return 0;
}

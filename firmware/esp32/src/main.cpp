// TruckShield ESP32 firmware: one sketch, two roles (truck unit / car receiver), two HALs.
//
//  WOKWI_SIM  The shared TruckShieldCore runs on a simulated ESP32 in Wokwi. Physical I/O is real
//             Wokwi parts (NeoPixel strobe ring, SSD1306, LDR, button, NETWORK slide switch, buzzer,
//             RGB LED). The scenario clock, GPS fixes and LoRa frames arrive over MQTT; radio frames
//             leave over MQTT and are delivered by the range simulator. All topics carry a namespace
//             prefix so a bridge (sim/src/wokwi-bridge.ts) can enforce the modelled cellular gate.
//  (default)  Hardware build: SX1276 LoRa (sandeepmistry/LoRa), NEO-6M NMEA via TinyGPS++, LDR,
//             MOSFET strobe, button, OLED. Cellular modem bring-up is NOT implemented (see
//             docs/LIMITATIONS.md); cloud messages are queued by the core and logged to Serial.
//
// Build: firmware/esp32/platformio.ini (envs wokwi-truck, wokwi-car-a, wokwi-car-b, hw-truck, hw-receiver)
#include <Arduino.h>
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include "TruckShieldCore.h"

#ifndef TS_DEVICE_ID
#define TS_DEVICE_ID "TRUCK-01"
#endif
#ifndef TS_ROLE_TRUCK
#define TS_ROLE_TRUCK 1
#endif

// ------------------------------------------------------------------------------------ pins -------
#define PIN_SDA 21
#define PIN_SCL 22
#define PIN_NET 26      // NETWORK slide switch: HIGH = cellular / phone uplink allowed
#define PIN_BTN 27      // truck: manual breakdown button (to GND)
#define PIN_STROBE 4    // truck: NeoPixel ring in Wokwi, MOSFET gate on hardware
#define PIN_LDR 34      // truck: LDR divider / photoresistor module AO
#define PIN_BUZZ 18     // receiver: buzzer
#define PIN_R 25        // receiver: RGB LED (common cathode)
#define PIN_G 33
#define PIN_B 32

using namespace ts;

static Adafruit_SSD1306 oled(128, 64, &Wire, -1);
static bool oledOk = false;
static char lines[4][24];
static StrobeMode strobeMode = StrobeMode::Off;
static uint64_t scenarioMs = 0;      // last scenario tick (Wokwi) or GPS-derived time (hardware)
static uint32_t scenarioWall = 0;    // millis() at that tick, for strobe animation between ticks

static void drawOled(const char* hdr) {
  if (!oledOk) return;
  oled.clearDisplay();
  oled.setTextColor(SSD1306_WHITE);
  oled.setTextSize(1);
  oled.setCursor(0, 0);
  oled.print(hdr);
  oled.drawFastHLine(0, 10, 128, SSD1306_WHITE);
  for (int i = 0; i < 4; i++) { oled.setCursor(0, 14 + i * 12); oled.print(lines[i]); }
  oled.display();
}

// Deterministic strobe pattern (same as the web observer): CAUTION 120 ms at 1 Hz; LOW/FULL double flash.
static float strobeLevel(StrobeMode m, uint64_t t) {
  if (m == StrobeMode::Off) return 0;
  if (m == StrobeMode::Caution) return (t % 1000) < 120 ? 1.0f : 0.0f;
  uint32_t ph = t % 700;
  bool on = ph < 63 || (ph > 126 && ph < 189);
  return on ? (m == StrobeMode::Full ? 1.0f : 0.55f) : 0.0f;
}

#ifdef WOKWI_SIM
// =================================================================================== WOKWI ========
#include <WiFi.h>
#include <PubSubClient.h>
#include <Adafruit_NeoPixel.h>

#ifndef TS_BROKER_ENV
#define TS_BROKER_ENV ""
#endif
#ifndef TS_NS_ENV
#define TS_NS_ENV ""
#endif
// Private gateway (Wokwi VS Code / wokwi-cli): host.wokwi.internal reaches the local broker.
static const char* BROKER = strlen(TS_BROKER_ENV) ? TS_BROKER_ENV : "host.wokwi.internal";
static const char* NS = strlen(TS_NS_ENV) ? TS_NS_ENV : "ts-wokwi";

static WiFiClient net;
static PubSubClient mqtt(net);
static Adafruit_NeoPixel ring(16, PIN_STROBE, NEO_GRB + NEO_KHZ800);
static char runId[48] = "";
static bool enrolled = false;        // current run assigns this device to live Wokwi
static int modelledCell = 0;         // from the scenario (coverage model)
static int lastEff = -1;             // last effective cellular state applied to core
static bool muted = false;           // retained sim/mute from the presenter's "Mute all sounds" toggle
static uint32_t lastHelloWall = 0;   // millis() of last sim/hello publish (rate-limits re-hello)
static uint64_t lastTickT = 0;       // last scenario tick processed (duplicate inputs are re-acked, not re-run)
static uint32_t diagLoopMs = 0, diagGapMs = 0;   // largest loop() gap since the last ack (simulated ms): exposes blocking

static void pub(const char* sub, const char* payload, bool retain = false) {
  char topic[96];
  snprintf(topic, sizeof topic, "%s/%s", NS, sub);
  mqtt.publish(topic, payload, retain);
}
// append ,"t":<scenario ms> to a JSON object (matches the native device host)
static void pubT(const char* sub, const char* json) {
  static char buf[900];
  size_t n = strlen(json);
  if (n > 1 && json[n - 1] == '}' && n + 32 < sizeof buf) {
    memcpy(buf, json, n - 1);
    snprintf(buf + n - 1, sizeof buf - n + 1, ",\"t\":%llu}", (unsigned long long)scenarioMs);
    pub(sub, buf);
  } else pub(sub, json);
}

// RGB LED. In Wokwi, an active LEDC (hardware PWM) channel roughly halves the simulated ESP32's speed at any
// PWM frequency (measured: 0.52x with LEDC at 50 Hz or 400 Hz vs 0.91x without LEDC, same alert state), and an
// overloaded simulator answers scenario ticks ~10x slower. The colors are therefore produced by a light 100 Hz
// software PWM from loop(): 10 duty steps per channel, a GPIO write only on an edge. Same mixed colors
// (vermilion 255,30,0 / amber 255,150,0 / dim green 0,80,0); fully on/off channels never toggle.
// (Measured 2026-12-20: these edges cost nothing measurable - an edge-free on/off build of CAR-A ran identically
// to the PWM CAR-B. Slow car ticks during alerts were the per-tick hazard map-match, now cached in the core.)
static const uint8_t LED_PINS[3] = { PIN_R, PIN_G, PIN_B };
static uint8_t ledDuty[3] = { 0, 0, 0 };   // 0..10 of a 10 ms period
static int8_t ledLevel[3] = { -1, -1, -1 };
static void ledService() {
  const uint32_t ph = millis() % 10;
  for (int i = 0; i < 3; i++) {
    const int8_t on = ph < ledDuty[i] ? 1 : 0;
    if (on != ledLevel[i]) { ledLevel[i] = on; digitalWrite(LED_PINS[i], on ? HIGH : LOW); }
  }
}

class WokwiHal : public Hal {
 public:
  uint64_t nowMs() override { return scenarioMs; }
  void radioSend(const uint8_t* d, size_t n) override {
    char hex[200], sub[48];
    toHex(d, n, hex, sizeof hex);
    snprintf(sub, sizeof sub, "radio/tx/%s", TS_DEVICE_ID);
    pub(sub, hex);
  }
  // The bridge forwards this to the local broker only while the modelled link is up.
  void cloudPublish(const char* topic, const char* json) override { pub(topic, json); }
  void obs(const char* kind, const char* json) override {
    char sub[64];
    snprintf(sub, sizeof sub, "obs/%s/%s", TS_DEVICE_ID, kind);
    pubT(sub, json);
  }
  void bridge(const char* json) override {
    char sub[48];
    snprintf(sub, sizeof sub, "bridge/%s", TS_DEVICE_ID);
    pubT(sub, json);
  }
  uint32_t rand32() override { return esp_random(); }
  void setStrobe(StrobeMode m) override {
    strobeMode = m;
    char j[32]; snprintf(j, sizeof j, "{\"strobe\":%d}", (int)m);
    ioPub(j);
  }
  void setIndicator(uint8_t r, uint8_t g, uint8_t b) override {
    const uint8_t v[3] = { r, g, b };
    for (int i = 0; i < 3; i++) ledDuty[i] = (uint8_t)((v[i] * 10 + 127) / 255);
    ledService();
    char j[48]; snprintf(j, sizeof j, "{\"led\":[%d,%d,%d]}", r, g, b);
    ioPub(j);
  }
  void beep(uint16_t ms, uint16_t hz) override {
    if (!muted) tone(PIN_BUZZ, hz, ms);   // muted: no sound, LED/OLED warning unchanged
    char j[96]; snprintf(j, sizeof j, "{\"beep\":{\"ms\":%d,\"hz\":%d,\"t\":%llu,\"muted\":%s}}", ms, hz, (unsigned long long)scenarioMs, muted ? "true" : "false");
    ioPub(j);
  }
  void display(const char* a, const char* b, const char* c, const char* d) override {
    if (!strcmp(a, lines[0]) && !strcmp(b, lines[1]) && !strcmp(c, lines[2]) && !strcmp(d, lines[3])) return;
    snprintf(lines[0], 24, "%s", a); snprintf(lines[1], 24, "%s", b); snprintf(lines[2], 24, "%s", c); snprintf(lines[3], 24, "%s", d);
    drawOled(TS_DEVICE_ID " LIVE WOKWI");
    char j[160]; snprintf(j, sizeof j, "{\"display\":[\"%s\",\"%s\",\"%s\",\"%s\"]}", a, b, c, d);
    ioPub(j);
  }
 private:
  void ioPub(const char* j) { char sub[32]; snprintf(sub, sizeof sub, "io/%s", TS_DEVICE_ID); pubT(sub, j); }
};

static WokwiHal hal;
static TruckUnit* truck = nullptr;
static CarReceiver* rx = nullptr;

static double numAfter(const char* s, const char* key, double dflt) {
  const char* p = strstr(s, key);
  if (!p) return dflt;
  p += strlen(key);
  while (*p == ' ' || *p == ':') p++;
  if (!strncmp(p, "true", 4)) return 1;
  if (!strncmp(p, "false", 5)) return 0;
  return strtod(p, nullptr);
}
static bool strAfter(const char* s, const char* key, char* out, size_t cap) {
  const char* p = strstr(s, key);
  if (!p) return false;
  p = strchr(p + strlen(key), '"');
  if (!p) return false;
  const char* e = strchr(++p, '"');
  if (!e || (size_t)(e - p) >= cap) return false;
  memcpy(out, p, e - p); out[e - p] = 0;
  return true;
}

static void hello() {
  lastHelloWall = millis();
  char j[160];
  snprintf(j, sizeof j, "{\"runId\":\"%s\",\"backend\":\"wokwi-live\",\"fw\":\"%s\",\"role\":\"%s\"}", runId, TS_FW_VERSION, TS_ROLE_TRUCK ? "truck" : "receiver");
  char sub[40]; snprintf(sub, sizeof sub, "sim/hello/%s", TS_DEVICE_ID);
  pub(sub, j);
}

static void startRun(const char* id) {
  delete truck; delete rx; truck = nullptr; rx = nullptr;
  snprintf(runId, sizeof runId, "%s", id);
  memset(lines, 0, sizeof lines);
  strobeMode = StrobeMode::Off;
  modelledCell = 0;
  lastEff = -1;
  // every run restarts the scenario clock at EPOCH: without this a reset left nowMs() at the old run's time
  scenarioMs = 0; scenarioWall = millis(); lastTickT = 0;
  if (TS_ROLE_TRUCK) { truck = new TruckUnit(hal, TS_DEVICE_ID); truck->begin(); }
  else { rx = new CarReceiver(hal, TS_DEVICE_ID); rx->begin(); }
  hello();
}

static void onMessage(char* topicC, byte* payload, unsigned int len) {
  static char msg[4096];
  if (len >= sizeof msg) return;
  memcpy(msg, payload, len); msg[len] = 0;
  const char* topic = topicC + strlen(NS) + 1;
  if (!strcmp(topic, "sim/mute")) {
    muted = strstr(msg, "\"muted\":true") != nullptr;
    if (muted && !TS_ROLE_TRUCK) noTone(PIN_BUZZ);  // cut a beep that is sounding right now
    char j[32]; snprintf(j, sizeof j, "{\"muted\":%s}", muted ? "true" : "false");
    if (enrolled) hal.obs("mute", j);
    return;
  }
  if (!strcmp(topic, "sim/reset") || !strcmp(topic, "sim/run")) {
    char id[48];
    if (!strAfter(msg, "\"runId\"", id, sizeof id)) return;
    // enrolled only when the run assigns THIS id to live Wokwi
    char needle[64]; snprintf(needle, sizeof needle, "\"id\":\"%s\"", TS_DEVICE_ID);
    const char* me = strstr(msg, needle);
    const char* bk = me ? strstr(me, "\"backend\":\"wokwi-live\"") : nullptr;
    enrolled = me && bk && (bk - me) < 120;
    if (!enrolled) return;
    if (strcmp(id, runId) != 0) startRun(id);
    else if (strstr(msg, "waiting-devices")) {
      const char* hf = strstr(me, "\"hello\":false");
      if (hf && (hf - me) < 180 && (millis() - lastHelloWall) > 1500) hello();
    }
    return;
  }
  char mine[48];
  // roundtrip probe from the engine (any state, even paused): proves this board receives AND answers now
  snprintf(mine, sizeof mine, "sim/ping/%s", TS_DEVICE_ID);
  if (!strcmp(topic, mine)) {
    char j[128];
    snprintf(j, sizeof j, "{\"n\":%lu,\"runId\":\"%s\",\"up\":%lu,\"enrolled\":%s}",
             (unsigned long)numAfter(msg, "\"n\"", 0), runId, (unsigned long)millis(), enrolled ? "true" : "false");
    snprintf(mine, sizeof mine, "sim/pong/%s", TS_DEVICE_ID);
    pub(mine, j);
    return;
  }
  if (!enrolled) return;
  snprintf(mine, sizeof mine, "radio/rx/%s", TS_DEVICE_ID);
  if (!strcmp(topic, mine)) {
    uint8_t buf[128];
    size_t n = fromHex(msg, buf, sizeof buf);
    if (truck) truck->onRadio(buf, n); else if (rx) rx->onRadio(buf, n);
    return;
  }
  snprintf(mine, sizeof mine, "sim/dev/%s/in", TS_DEVICE_ID);
  if (!strcmp(topic, mine)) {
    uint64_t t = (uint64_t)numAfter(msg, "\"t\"", 0);
    const uint32_t us0 = micros();
    char ack[80]; snprintf(ack, sizeof ack, "{\"t\":%llu}", (unsigned long long)t);
    char ackSub[40]; snprintf(ackSub, sizeof ackSub, "sim/ack/%s", TS_DEVICE_ID);
    if (t <= lastTickT) { pub(ackSub, ack); return; }   // engine re-sent an input we already ran: re-ack only
    lastTickT = t;
    if (t > scenarioMs) { scenarioMs = t; scenarioWall = millis(); }
    const bool netSwitch = digitalRead(PIN_NET) == HIGH;
    const char* g = strstr(msg, "\"gps\"");
    if (g) {
      GpsFix f;
      f.tMs = t; f.lat = numAfter(g, "\"lat\"", 0); f.lon = numAfter(g, "\"lon\"", 0); f.speedKmh = numAfter(g, "\"kmh\"", 0);
      f.headingDeg = numAfter(g, "\"hdg\"", 0); f.hdop = numAfter(g, "\"hdop\"", 99); f.valid = numAfter(g, "\"valid\"", 0) != 0;
      if (truck) truck->onGps(f); else if (rx) rx->onGps(f);
    }
    if (strstr(msg, "\"lux\"") && truck) truck->onLux((float)numAfter(msg, "\"lux\"", 500));
    int cell = (int)numAfter(msg, "\"cell\"", modelledCell);
    // effective link = coverage model AND the NETWORK switch on the board
    int eff = netSwitch ? cell : 0;
    if (eff != lastEff) { lastEff = eff; if (truck) truck->onCell((CellState)eff); else if (rx) rx->onUplink(eff == 2); }
    modelledCell = cell;
    if (strstr(msg, "\"btn\":true") && truck) truck->onButton();
    if (truck) truck->tick(); else if (rx) rx->tick();
    // diagnostics for the engine/probes: tick handler time (us) and the largest loop() gap since the last ack (ms)
    snprintf(ack, sizeof ack, "{\"t\":%llu,\"us\":%lu,\"gap\":%lu}", (unsigned long long)t, (unsigned long)(micros() - us0), (unsigned long)diagGapMs);
    diagGapMs = 0;
    pub(ackSub, ack);
  }
}

static void connectNet() {
  if (WiFi.status() != WL_CONNECTED) {
    WiFi.begin("Wokwi-GUEST", "", 6);
    snprintf(lines[0], 24, "WiFi..."); drawOled(TS_DEVICE_ID " LIVE WOKWI");
    while (WiFi.status() != WL_CONNECTED) delay(100);
  }
  while (!mqtt.connected()) {
    char cid[64]; snprintf(cid, sizeof cid, "%s-%s-%08x", NS, TS_DEVICE_ID, (unsigned)esp_random());
    snprintf(lines[0], 24, "MQTT %s", BROKER); drawOled(TS_DEVICE_ID " LIVE WOKWI");
    if (mqtt.connect(cid)) {
      // Each tick ends with several small publishes (io/obs/ack); with Nagle on, the final ack waits for the
      // gateway's delayed ACK and every lockstep tick stalls. Send segments immediately.
      net.setNoDelay(true);
      char t[96];
      const char* subs[] = { "sim/reset", "sim/run", "sim/mute" };
      for (const char* s : subs) { snprintf(t, sizeof t, "%s/%s", NS, s); mqtt.subscribe(t); }
      snprintf(t, sizeof t, "%s/sim/dev/%s/in", NS, TS_DEVICE_ID); mqtt.subscribe(t);
      snprintf(t, sizeof t, "%s/radio/rx/%s", NS, TS_DEVICE_ID); mqtt.subscribe(t);
      snprintf(t, sizeof t, "%s/sim/ping/%s", NS, TS_DEVICE_ID); mqtt.subscribe(t);
      snprintf(lines[0], 24, "waiting for run"); drawOled(TS_DEVICE_ID " LIVE WOKWI");
    } else delay(1000);
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_NET, INPUT);
  Wire.begin(PIN_SDA, PIN_SCL);
  oledOk = oled.begin(SSD1306_SWITCHCAPVCC, 0x3C);
  if (TS_ROLE_TRUCK) { ring.begin(); ring.clear(); ring.show(); pinMode(PIN_BTN, INPUT_PULLUP); }
  else { pinMode(PIN_BUZZ, OUTPUT); pinMode(PIN_R, OUTPUT); pinMode(PIN_G, OUTPUT); pinMode(PIN_B, OUTPUT); }
  mqtt.setServer(BROKER, 1883);
  mqtt.setBufferSize(4096);
  mqtt.setKeepAlive(180);      // simulated ESP32 millis() runs slower than wall-clock under 3-board Wokwi
  mqtt.setSocketTimeout(30);
  mqtt.setCallback(onMessage);
  connectNet();
  Serial.printf("TruckShield %s %s on %s ns=%s\n", TS_FW_VERSION, TS_DEVICE_ID, BROKER, NS);
}

void loop() {
  { const uint32_t m = millis(); if (diagLoopMs && m - diagLoopMs > diagGapMs) diagGapMs = m - diagLoopMs; diagLoopMs = m; }
  if (!mqtt.connected()) connectNet();
  mqtt.loop();
  if (TS_ROLE_TRUCK) {
    // physical button on the board: forwarded to the engine as an operator input would be;
    // here it is handled locally by the core (manual breakdown) and reported.
    static bool last = true;
    bool now = digitalRead(PIN_BTN) == HIGH;
    if (last && !now && truck) { truck->onButton(); hal.obs("button", "{\"by\":\"wokwi-board\"}"); }
    last = now;
    static uint32_t lastLdr = 0;
    if (millis() - lastLdr > 2000) {  // physical LDR reading is reported, scenario lux drives the core
      lastLdr = millis();
      char j[48]; snprintf(j, sizeof j, "{\"adc\":%d}", analogRead(PIN_LDR));
      if (enrolled) hal.obs("ldr", j);
    }
    // strobe animation between scenario ticks
    float k = strobeLevel(strobeMode, scenarioMs + (millis() - scenarioWall));
    static int lastK = -1;
    int kk = (int)(k * 255);
    if (kk != lastK) {
      lastK = kk;
      for (int i = 0; i < 16; i++) ring.setPixelColor(i, ring.Color(kk, (kk * 154) / 255, (kk * 46) / 255));
      ring.show();
    }
  }
  if (!TS_ROLE_TRUCK) ledService();
  // Yield to the FreeRTOS idle task. A busy loop keeps the simulated CPU 100% active, which stops Wokwi
  // from fast-forwarding idle time and makes the board run far below real time (measured ~2x slower).
  delay(1);
}

#else
// ================================================================================= HARDWARE ======
#include <SPI.h>
#include <LoRa.h>
#include <TinyGPSPlus.h>

#define PIN_LORA_SS 5
#define PIN_LORA_RST 14
#define PIN_LORA_DIO0 2
#define GPS_RX 16
#define GPS_TX 17

static TinyGPSPlus gps;
static uint64_t epochOffset = 0;  // GPS time anchor

static uint64_t gpsNowMs() {
  if (gps.date.isValid() && gps.time.isValid() && gps.date.year() > 2020) {
    struct tm tm = {};
    tm.tm_year = gps.date.year() - 1900; tm.tm_mon = gps.date.month() - 1; tm.tm_mday = gps.date.day();
    tm.tm_hour = gps.time.hour(); tm.tm_min = gps.time.minute(); tm.tm_sec = gps.time.second();
    uint64_t s = (uint64_t)mktime(&tm);
    epochOffset = s * 1000ULL - millis() + gps.time.centisecond() * 10;
  }
  return epochOffset + millis();
}

class HwHal : public Hal {
 public:
  uint64_t nowMs() override { return gpsNowMs(); }
  void radioSend(const uint8_t* d, size_t n) override { LoRa.beginPacket(); LoRa.write(d, n); LoRa.endPacket(); LoRa.receive(); }
  void cloudPublish(const char* topic, const char* json) override {
    // Modem (SIM800L / A7670) bring-up is not implemented in this build: log only.
    Serial.printf("[cloud-not-implemented] %s %s\n", topic, json);
  }
  void obs(const char* kind, const char* json) override { Serial.printf("[obs] %s %s\n", kind, json); }
  void bridge(const char* json) override { Serial.printf("[ble-bridge] %s\n", json); }  // BLE GATT not implemented
  uint32_t rand32() override { return esp_random(); }
  void setStrobe(StrobeMode m) override { strobeMode = m; }
  void setIndicator(uint8_t r, uint8_t g, uint8_t b) override { analogWrite(PIN_R, r); analogWrite(PIN_G, g); analogWrite(PIN_B, b); }
  void beep(uint16_t ms, uint16_t hz) override { tone(PIN_BUZZ, hz, ms); }
  void display(const char* a, const char* b, const char* c, const char* d) override {
    snprintf(lines[0], 24, "%s", a); snprintf(lines[1], 24, "%s", b); snprintf(lines[2], 24, "%s", c); snprintf(lines[3], 24, "%s", d);
    drawOled(TS_DEVICE_ID);
  }
};
static HwHal hal;
static TruckUnit* truck = nullptr;
static CarReceiver* rx = nullptr;

void setup() {
  Serial.begin(115200);
  Serial2.begin(9600, SERIAL_8N1, GPS_RX, GPS_TX);
  Wire.begin(PIN_SDA, PIN_SCL);
  oledOk = oled.begin(SSD1306_SWITCHCAPVCC, 0x3C);
  pinMode(PIN_NET, INPUT);
  if (TS_ROLE_TRUCK) { pinMode(PIN_STROBE, OUTPUT); pinMode(PIN_BTN, INPUT_PULLUP); }
  else { pinMode(PIN_BUZZ, OUTPUT); pinMode(PIN_R, OUTPUT); pinMode(PIN_G, OUTPUT); pinMode(PIN_B, OUTPUT); }
  LoRa.setPins(PIN_LORA_SS, PIN_LORA_RST, PIN_LORA_DIO0);
  if (!LoRa.begin(865E6)) Serial.println("LoRa init failed");
  LoRa.setSpreadingFactor(9); LoRa.setSignalBandwidth(125E3); LoRa.setCodingRate4(5); LoRa.enableCrc();
  LoRa.receive();
  if (TS_ROLE_TRUCK) { truck = new TruckUnit(hal, TS_DEVICE_ID); truck->begin(); }
  else { rx = new CarReceiver(hal, TS_DEVICE_ID); rx->begin(); }
}

void loop() {
  while (Serial2.available()) {
    if (gps.encode(Serial2.read()) && gps.location.isUpdated()) {
      GpsFix f;
      f.valid = gps.location.isValid(); f.lat = gps.location.lat(); f.lon = gps.location.lng();
      f.speedKmh = gps.speed.kmph(); f.headingDeg = gps.course.deg(); f.hdop = gps.hdop.isValid() ? gps.hdop.hdop() : 99; f.tMs = gpsNowMs();
      if (truck) truck->onGps(f); else rx->onGps(f);
    }
  }
  int n = LoRa.parsePacket();
  if (n > 0) {
    uint8_t buf[128]; size_t k = 0;
    while (LoRa.available() && k < sizeof buf) buf[k++] = LoRa.read();
    if (truck) truck->onRadio(buf, k); else rx->onRadio(buf, k);
  }
  static uint32_t lastTick = 0, lastLux = 0;
  if (millis() - lastTick >= 100) {
    lastTick = millis();
    const bool net = digitalRead(PIN_NET) == HIGH;  // stand-in until the modem reports registration
    static int lastNet = -1;
    if ((int)net != lastNet) { lastNet = net; if (truck) truck->onCell(CellState::Down); else rx->onUplink(false); }
    if (truck) {
      if (millis() - lastLux > 1000) { lastLux = millis(); truck->onLux(analogRead(PIN_LDR) < 600 ? 2.0f : 800.0f); }
      static bool lastBtn = true; bool b = digitalRead(PIN_BTN) == HIGH; if (lastBtn && !b) truck->onButton(); lastBtn = b;
      truck->tick();
    } else rx->tick();
  }
  if (truck) digitalWrite(PIN_STROBE, strobeLevel(strobeMode, gpsNowMs()) > 0.5f ? HIGH : LOW);
}
#endif

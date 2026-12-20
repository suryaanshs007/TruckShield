// Thin hardware abstraction. The SAME core logic runs on:
//   * ESP32 in Wokwi   (WOKWI_SIM: radio/cloud over MQTT, NeoPixel strobe, OLED)
//   * ESP32 hardware   (SX1276 LoRa via LoRa.h, SIM800L/A7670 via TinyGSM)
//   * the native host  (firmware/host: stdin/stdout lines bridged to MQTT by sim/device-host)
#pragma once
#include <stddef.h>
#include <stdint.h>

namespace ts {

enum class StrobeMode : uint8_t { Off = 0, Caution = 1, Low = 2, Full = 3 };
enum class CellState : uint8_t { Down = 0, SmsOnly = 1, Data = 2 };

class Hal {
 public:
  virtual ~Hal() {}
  // Scenario clock, Unix milliseconds. On hardware this is GPS time.
  virtual uint64_t nowMs() = 0;
  // Raw radio frame. WOKWI_SIM publishes to radio/tx/{id}; hardware calls LoRa.
  virtual void radioSend(const uint8_t* data, size_t len) = 0;
  // Cellular publish. Core only calls this when it believes the modelled link is up.
  virtual void cloudPublish(const char* topic, const char* json) = 0;
  // Observer instrumentation (firmware decisions). Never consumed by patrol.
  virtual void obs(const char* kind, const char* json) = 0;
  // Receiver -> paired phone (BLE on hardware; labelled simulated bridge in demo).
  virtual void bridge(const char* json) = 0;
  virtual uint32_t rand32() = 0;
  // Physical outputs
  virtual void setStrobe(StrobeMode m) = 0;
  virtual void setIndicator(uint8_t r, uint8_t g, uint8_t b) = 0;
  virtual void beep(uint16_t durMs, uint16_t freqHz) = 0;
  virtual void display(const char* l0, const char* l1, const char* l2, const char* l3) = 0;
};

}  // namespace ts

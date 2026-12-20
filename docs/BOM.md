# Electronics Pinout & Bill of Materials (BOM)

Retail prices are approximate Indian component prices observed in Dec 2026 and must be re-verified before procurement. Items marked **(est.)** are engineering estimates, not supplier quotes. No physical hardware has been purchased or road-tested yet.

## 1. Truck Unit Prototype (~₹2,500–₹3,000)

| Part | Purpose | Approx. Price (INR) |
|---|---|---|
| ESP32 DevKitC v4 | Main MCU running `TruckShieldCore` | ₹550 |
| NEO-6M GPS module + ceramic antenna | Position, speed, heading, HDOP, UTC time | ₹267 |
| SIM800L V2 (5 V, Airtel/Vi 2G) or 4G A7670C | Cellular MQTT + SMS fallback *(A7670C price not verified)* | ₹212–₹499 |
| LoRa SX1276 868 MHz module (e.g. Ai-Thinker Ra-01H, configured to 865–867 MHz) | Truck-to-vehicle sub-GHz radio *(do not use 433 MHz Ra-02)* | ₹876 |
| LM2596 buck converter + bulk capacitor | 12/24 V truck rail to 5 V (supports ~2 A modem peaks) | ₹40 |
| LDR + 10 kΩ divider | Day/night ambient light sensing | ₹10 (est.) |
| Logic-level MOSFET + high-intensity amber LED strobe | Local offline visual warning | ₹300–₹500 (est.) |
| 0.96" SSD1306 I2C OLED (`0x3C`) | Local status display (demo/diagnostics) | ₹200 (est.) |
| Momentary push button | Manual breakdown override | ₹10 (est.) |
| Weatherproof enclosure, wiring, 866 MHz whip antenna | Mechanical assembly | ₹150–₹300 (est.) |
| **Prototype total** | | **~₹2,500–₹3,000** |

## 2. Car Receiver Prototype (~₹2,000 prototype; ~₹800–₹1,000 at volume est.)

| Part | Purpose |
|---|---|
| ESP32 DevKitC v4 (or ESP32-C3 at volume) | Main MCU running `TruckShieldCore` + BLE bridge (roadmap) |
| NEO-6M GPS module | Ego position/heading for road-segment direction matching |
| LoRa SX1276 868 MHz module (865–867 MHz) | Receive + multi-hop relay (~13 mA RX draw) |
| Piezo buzzer + common-cathode RGB LED + 3× 220 Ω resistors | Local offline driver alert (works without phone) |
| 0.96" SSD1306 I2C OLED (`0x3C`) | Demo/diagnostic display |
| 12 V → 5 V automotive buck converter | Vehicle power |

## 3. Deployment Cost Tiers (Pilot Roadmap)

| Tier | Architecture | Estimated Hardware Cost / Truck | Notes |
|---|---|---|---|
| **Tier 0** | Software add-on on existing mandatory AIS-140 / VLTD trackers | ~₹0 incremental hardware | Requires vendor/government cooperation; cellular-only unless paired with radio |
| **Tier 1** | Offline strobe kit (MCU + GPS + LDR + amber strobe) | ₹600–₹800 (est.) | 100% offline local visibility for all approaching drivers |
| **Tier 2** | Full unit (strobe + SX1276 LoRa + cellular) | ₹2,000–₹2,500 at volume | Adds offline radio relay + delayed data-mule reporting |

## 4. Verified Firmware & Wokwi Pinout (`firmware/esp32/src/main.cpp`)

All three Wokwi circuits (`wokwi/truck-unit/`, `wokwi/car-receiver-a/`, `wokwi/car-receiver-b/`) are statically validated against these exact pin definitions by `scripts/validate-wokwi.mjs` (93/93 checks PASS):

| Signal | Firmware Macro | ESP32 GPIO | Direction | Truck Unit Connection | Car Receiver Connection |
|---|---|---|---|---|---|
| I2C SDA | `PIN_SDA` | `GPIO21` | IO | `oled:SDA` (`0x3C`) | `oled:SDA` (`0x3C`) |
| I2C SCL | `PIN_SCL` | `GPIO22` | Out | `oled:SCL` (`0x3C`) | `oled:SCL` (`0x3C`) |
| Network switch | `PIN_NET` | `GPIO26` | In | `net:2` (`net:1`→GND, `net:3`→3V3) | `net:2` (`net:1`→GND, `net:3`→3V3) |
| Manual button | `PIN_BTN` | `GPIO27` | In (`INPUT_PULLUP`) | `btn:1.l` (`btn:2.l`→GND) | — |
| Strobe | `PIN_STROBE` | `GPIO4` | Out | `strobe:DIN` (16-px NeoPixel / MOSFET) | — |
| Light sensor | `PIN_LDR` | `GPIO34` *(input-only)* | In (ADC) | `ldr:AO` | — |
| Buzzer | `PIN_BUZZ` | `GPIO18` | Out | — | `buzz:2` (`buzz:1`→GND) |
| RGB LED Red | `PIN_R` | `GPIO25` | Out (PWM) | — | `rgb:R` via 220 Ω (`rgb:COM`→GND) |
| RGB LED Green | `PIN_G` | `GPIO33` | Out (PWM) | — | `rgb:G` via 220 Ω (`rgb:COM`→GND) |
| RGB LED Blue | `PIN_B` | `GPIO32` | Out (PWM) | — | `rgb:B` via 220 Ω (`rgb:COM`→GND) |
| Hardware LoRa SPI | `PIN_LORA_SS/RST/DIO0` | `GPIO5 / 14 / 2` | SPI/In | SX1276 (`hw-truck`) | SX1276 (`hw-receiver`) |
| Hardware GPS UART2 | `GPS_RX / GPS_TX` | `GPIO16 / 17` | UART2 | NEO-6M 9600 baud (`hw-truck`) | NEO-6M 9600 baud (`hw-receiver`) |

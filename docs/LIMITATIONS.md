# Known Limitations & Simulator Boundaries

This repository delivers a reproducible software-and-firmware proof of concept. Every simulated boundary and unbuilt hardware element is stated explicitly below.

## 1. Radio, Cellular & BLE Are Simulated

- **LoRa RF propagation is not physically tested.** `sim/src/radio-sim.ts` enforces a configurable range limit (default $1{,}500\ \text{m}$ straight-line), LoRa SF9 airtime ($328.7\ \text{ms}$ for a 51-byte packet), collision overlap, latency jitter ($50$–$200\ \text{ms}$), and configurable loss/fault injection. Real highway propagation depends on terrain, concrete dividers, truck metal shadowing, antenna height, and interference.
- **Cellular coverage zones are synthetic.** The NB $3.0$–$11.6\ \text{km}$ dead zone on NH48 is modelled for demonstration, not measured by drive-testing mobile operators.
- **Phone receiver bridge is simulated.** The Phone PWA consumes `bridge/<receiver>` over local MQTT WebSockets, standing in for a Bluetooth Low Energy (BLE) GATT link between the car receiver and paired phone. Native iOS/Android BLE is reserved for physical validation.
- **Traffic flow is synthetic unless `TOMTOM_API_KEY` is provided.** With no key configured, `TomTomService` reports `available: false` and the engine uses its labelled offline seeded traffic profile. Individual vehicle trajectories are always simulated.

## 2. Firmware & Hardware Build Boundaries

- **Hardware cellular modem (SIM800L / A7670C) bring-up is not implemented.** In `firmware/esp32/src/main.cpp` (`hw-truck`, `hw-receiver` builds), `HwHal::cloudPublish()` logs queued JSON to Serial rather than driving AT commands over a physical modem.
- **Hardware BLE GATT bridge is not implemented.** `HwHal::bridge()` logs to Serial in the non-Wokwi build.
- **No physical road trial has been run.** Prototype hardware photos and real-world RF range measurements are excluded until physical boards are assembled and field-tested.
- **CRC-16 is integrity-only, not cryptographic authentication.** The 51-byte radio packet (`firmware/lib/TruckShieldCore/src/ts_packet.h`) checks CRC-16/CCITT against corruption; it does not prevent spoofing or replay by an active adversary. Production deployment would require signed packets (e.g. truncated Ed25519/ECDSA or symmetric fleet key rotation).

## 3. Wokwi External Simulator Boundaries

- **Wokwi public IoT gateway cannot reach `127.0.0.1` directly.** Running live Wokwi boards against the local stack requires either the Wokwi Private IoT Gateway (`gateway = true` via VS Code extension / `wokwi-cli`) or a namespaced public-broker bridge (`docs/WOKWI.md`).
- **Default local mode runs native compiled firmware.** Without a Wokwi account, `scripts/start.sh` executes `firmware/host/build/tsdevice` (the exact same `TruckShieldCore` C++ library) and labels devices `LOCAL FW`.
- **Unbridged external tabs cannot be muted remotely.** The **Mute all sounds** toggle silences every TruckShield web view and sends retained `sim/mute` to every bridged Wokwi board (`noTone(PIN_BUZZ)`), but cannot control audio in an external simulator tab that is not connected to the local broker.

## 4. Operational & Regulatory Gaps Before Pilot

- **Sparse receiver adoption breaks multi-hop relay.** As proved by the `no-relay` negative control, when no equipped vehicle bridges the gap, Car B receives no warning until entering direct truck radio range ($1.5\ \text{km}$); the truck strobe remains the universal local fallback.
- **Opposite-carriageway & parallel service-road disambiguation.** Direction matching uses road-graph projection and recent travel history; tight hairpins, elevated ramps, or high-HDOP GPS fixes can still introduce ambiguity.
- **Indian regulatory verification required before road deployment:**
  - WPC licence-free sub-GHz band rules ($865$–$867\ \text{MHz}$, ERP / duty-cycle limits).
  - CMVR / AIS lighting regulations for amber strobe intensity, mounting height, and flash pattern.
  - AIS-140 / VLTD vendor cooperation for Tier 0 software-only integration.
- **Privacy:** Radio packets carry a rotating/hashed pseudonymous source ID, and the server stores stop incidents rather than continuous tracking history for private passenger vehicles.

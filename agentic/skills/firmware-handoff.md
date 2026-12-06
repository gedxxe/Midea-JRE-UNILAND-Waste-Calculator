# Skill: working with the firmware repository

The ESP32 Energy Station firmware is a separate repository (`gedxxe/esp32-modbus-energy`, local `D:/2026 - Midea Internship/Project Modbus Smart Meter Data Acquisition`). Its own `agentic/` folder holds the build, flash, serial and release recipes; read it before any firmware task.

Contract between the two repositories:

- Device uploads: `POST /api/iot-ingest` with a per-device bearer (heartbeat, readings, gas live, gas trend, gas hourly). The firmware-side contract is `firmware/include/iot_contract.h`, `iot_gas_contract.h`, `iot_gas_ack.h`; the website side is `iot-contract.js`, `server/iot.js`, `server/iot-gas.js`.
- Cross-check tool: `node tools/test-iot-gas-contract.cjs` in the firmware repo runs the firmware encoder against this repository's validator (point it at a website checkout).
- Any change to a wire format needs both sides, a compatibility window and the owner's approval for production activation.

# Orbit

<p align="center">
  <a href="https://github.com/SushanKumar07/Orbit/stargazers"><img src="https://img.shields.io/github/stars/SushanKumar07/Orbit?style=flat-square&logo=github&label=STARS" alt="GitHub stars"></a>
  <a href="https://github.com/SushanKumar07/Orbit/network/members"><img src="https://img.shields.io/github/forks/SushanKumar07/Orbit?style=flat-square&logo=github&label=FORKS" alt="GitHub forks"></a>
  <a href="https://github.com/SushanKumar07/Orbit/issues"><img src="https://img.shields.io/github/issues/SushanKumar07/Orbit?style=flat-square&logo=github&label=ISSUES" alt="Open issues"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/SushanKumar07/Orbit?style=flat-square&label=LICENSE" alt="MIT License"></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Arduino_UNO_R4_WiFi-00979D?style=flat-square&logo=arduino&logoColor=white" alt="Arduino UNO R4 WiFi">
  <img src="https://img.shields.io/badge/Node.js-18%2B-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js 18 or later">
  <img src="https://img.shields.io/badge/WebSocket-Real--time-0B5FFF?style=flat-square" alt="Real-time WebSockets">
</p>

> A secure, end-to-end IoT telemetry platform for streaming MPU6050 orientation data from an Arduino UNO R4 WiFi to a live web dashboard.

Orbit captures six-axis motion data, estimates device orientation on the microcontroller, and streams it in real time to a browser dashboard. The project is organized as one repository so the firmware, local bridge, cloud broker, and frontend can be developed and deployed together without exposing credentials or deployment-specific configuration.

## Contents

- [System overview](#system-overview)
- [Architecture and data flow](#architecture-and-data-flow)
- [Features](#features)
- [Repository layout](#repository-layout)
- [Requirements](#requirements)
- [Local quick start](#local-quick-start)
- [Configuration reference](#configuration-reference)
- [How the system works](#how-the-system-works)
- [Broker API and WebSocket contract](#broker-api-and-websocket-contract)
- [Deployment guide](#deployment-guide)
- [Testing and validation](#testing-and-validation)
- [Debugging guide](#debugging-guide)
- [Security](#security)

## System overview

The data path is:

```text
MPU6050 -> Arduino UNO R4 WiFi -> local WebSocket bridge -> broker -> browser dashboard
                                                     \-> optional Firebase persistence
```

The Arduino samples MPU6050 acceleration and gyroscope data, estimates pitch, roll, and yaw, then emits compact JSON at roughly 28 frames per second. A local Node.js bridge is used when the Arduino must reach a TLS-only cloud broker: it accepts the Arduino's plain `ws://` connection on the LAN and forwards it to the broker over `wss://`.

The broker authenticates the device connection, validates and broadcasts samples to anonymous dashboard viewers, provides REST status endpoints, and can persist the latest data and history to Firebase Realtime Database. The browser dashboard has no build step and visualizes the live stream with attitude readouts, a 3D view, device status, acceleration meters, and a one-click tare action.

## Architecture and data flow

```mermaid
flowchart LR
    sensor["MPU6050\naccelerometer + gyroscope"] --> firmware["Arduino UNO R4 WiFi\nI2C reads + complementary filter"]
    firmware -->|"ws:// on LAN"| bridge["Local Node.js bridge\nTLS termination / forwarding"]
    firmware -. "optional local direct path" .-> broker
    bridge -->|"ws:// or wss://"| broker["Node.js broker\nExpress + WebSocket hub"]
    broker -->|"sample envelopes"| dashboard["Static browser dashboard"]
    broker -. "optional writes" .-> firebase["Firebase Realtime Database"]
```

### Connection roles

| Role | Connection | Authentication | Responsibility |
| --- | --- | --- | --- |
| Arduino | `ws://<bridge-ip>:8080/` | None on the LAN hop | Publishes sensor frames. |
| Local bridge | `ws(s)://<broker-host>/ws` | `deviceId` + `DEVICE_SECRET` | Adds the device authentication query string and forwards frames. |
| Browser dashboard | `ws(s)://<broker-host>/ws` | Anonymous viewer | Receives broadcast frames and renders the UI. |
| Firebase | Admin SDK | Service account | Optional broker-only persistence; browsers do not access Firebase directly. |

## Features

- Clone-safe MPU6050 support through raw `Wire.h` I2C register access; no `WHO_AM_I` gate is used.
- Startup gyro-bias calibration and a complementary filter for stable pitch and roll.
- Gyro-integrated yaw, real-time attitude values, and acceleration data streamed over WebSockets.
- Local bridge pattern for TLS-incapable microcontrollers communicating with TLS-only cloud services.
- Device authentication at the broker using a shared secret; browser viewers never receive that secret.
- REST device status API, WebSocket live broadcast, and in-memory history capped at 300 samples per device.
- Optional Firebase Realtime Database persistence for the latest sample and historical records.
- Framework-free dashboard built with HTML, CSS, and vanilla JavaScript; no frontend build process is required.
- Real-time attitude display, 3D visualization, acceleration meters, device panel, connection-state UI, and tare/zero control.

## Repository layout

```text
Orbit/
|-- firmware/
|   `-- mpu6050_uno_r4_ws/
|       |-- mpu6050_uno_r4_ws.ino      # MPU6050 driver, filter, Wi-Fi, WebSocket client
|       |-- TinyWSClient.h              # Lightweight Arduino WebSocket client
|       `-- config.example.h            # Safe Wi-Fi and bridge-host template
|-- backend/
|   |-- src/server.js                   # Express API, WebSocket hub, optional Firebase layer
|   |-- scripts/                        # Secret generator, simulator, smoke test
|   |-- .env.example                    # Safe backend configuration template
|   `-- render.yaml                     # Optional Render deployment manifest
|-- frontend/
|   |-- css/                            # Dashboard styling
|   |-- js/                             # Connection, state, visualization, and UI modules
|   |-- index.html
|   |-- vercel.json
|   `-- js/config.example.js            # Safe browser endpoint template
|-- tools/local-ws-relay/
|   |-- bridge.js                       # LAN bridge: Arduino ws:// -> broker ws(s)://
|   `-- .env.example
|-- docs/architecture.md
|-- SECURITY.md
`-- README.md
```

## Requirements

### Hardware

- Arduino UNO R4 WiFi.
- MPU6050 breakout board.
- I2C wiring between the board and the MPU6050: VCC (3.3 V), GND, SDA (A4), and SCL (A5).
- A stable 2.4 GHz Wi-Fi network. The UNO R4 WiFi does not join 5 GHz-only networks.
- A computer or Raspberry Pi on the same LAN when using the bridge.

### Software

- Arduino IDE with support for Arduino UNO R4 WiFi.
- Node.js 18 or later and npm.
- A modern browser.
- Optional: Render account, Vercel account, and Firebase project for internet deployment and persistence.

## Local quick start

Run the components in this order: backend, bridge, firmware, then frontend.

### 1. Prepare the backend

```powershell
cd backend
npm ci
Copy-Item .env.example .env
node scripts/generate-device-secret.js
```

Copy the generated secret into `backend/.env` as `DEVICE_SECRET`. For a local run, the minimum configuration is:

```ini
PORT=8080
CORS_ORIGIN=http://localhost:3000
DEVICE_SECRET=<paste-the-generated-value-here>
```

Start the broker:

```powershell
npm start
```

Confirm it is healthy:

```powershell
Invoke-RestMethod http://localhost:8080/
```

The broker can run without Firebase. It will log that persistence is not configured, while live WebSocket delivery continues to work.

### 2. Prepare the local bridge

```powershell
cd ..\tools\local-ws-relay
npm ci
Copy-Item .env.example .env
```

Set these values in `tools/local-ws-relay/.env`:

```ini
LOCAL_PORT=8080
CLOUD_WS_URL=ws://127.0.0.1:8080/ws
DEVICE_ID=arduino-uno-r4
DEVICE_SECRET=<the-exact-same-value-as-backend/.env>
```

Start the bridge:

```powershell
npm start
```

Keep this terminal open. It prints the local port; use `ipconfig` to find the bridge machine's LAN IPv4 address for `ORBIT_WS_HOST`.

> **Port requirement:** The Arduino sketch and bridge must use the same port. Both default to `8080`.

### 3. Configure and upload the firmware

1. Open `firmware/mpu6050_uno_r4_ws/mpu6050_uno_r4_ws.ino` in Arduino IDE.
2. In the same folder, copy `config.example.h` to `config.h`.
3. Set `ORBIT_WIFI_SSID`, `ORBIT_WIFI_PASS`, and `ORBIT_WS_HOST` in `config.h`.
4. Set `ORBIT_WS_HOST` to the LAN IPv4 address of the computer running the bridge; do not use `localhost`.
5. Upload the sketch and open Serial Monitor at **115200 baud**.

`config.h` is ignored by Git, so Wi-Fi credentials stay local.

### 4. Configure and serve the frontend

```powershell
cd ..\..\frontend\js
Copy-Item config.example.js config.js
```

For a local stack, the defaults in `config.example.js` already point to `http://localhost:8080` and `ws://localhost:8080`, so no changes are needed. Then serve the frontend directory:

```powershell
cd ..
npx serve . -l 3000
```

Open the URL printed by the static server. The connection status should become **Live** after the Arduino, bridge, and broker are all connected.

## Configuration reference

Every real configuration file is intentionally ignored. Copy the tracked example first, then edit only the local copy.

| Component | Local file | Required settings | Notes |
| --- | --- | --- | --- |
| Backend | `backend/.env` | `DEVICE_SECRET`, `CORS_ORIGIN` | `PORT` defaults to 8080. Firebase settings are optional. |
| Bridge | `tools/local-ws-relay/.env` | `LOCAL_PORT`, `CLOUD_WS_URL`, `DEVICE_ID`, `DEVICE_SECRET` | The secret must exactly match the backend value. `CLOUD_WS_URL` must include `/ws`. |
| Firmware | `firmware/mpu6050_uno_r4_ws/config.h` | `ORBIT_WIFI_SSID`, `ORBIT_WIFI_PASS`, `ORBIT_WS_HOST` | `WS_PORT` is currently a firmware constant set to 8080. |
| Frontend | `frontend/js/config.js` | `API_BASE`, `WS_URL` | This contains public endpoint locations only; never put a device secret here. |

### Firebase persistence (optional)

The backend supports either of these credential sources:

- `FIREBASE_SERVICE_ACCOUNT`: service-account JSON serialized on one line, suitable for a host environment variable.
- `GOOGLE_APPLICATION_CREDENTIALS`: path to a service-account JSON file for local development.

Set `FIREBASE_DB_URL` as well. The broker writes to `devices/<device-id>/latest` and `devices/<device-id>/history/<timestamp>`. Lock the database rules down because the Admin SDK runs on the server and bypasses client rules:

```json
{
  ".read": false,
  ".write": false
}
```

## How the system works

### Firmware: sensor reads and orientation estimation

The sketch talks to the MPU6050 through raw I2C reads and writes rather than a high-level driver. This avoids rejecting clone modules that report an unusual `WHO_AM_I` value. At startup it:

1. Scans I2C addresses and initializes the sensor.
2. Keeps the sensor still for roughly two seconds to calculate gyro bias.
3. Configures the gyroscope for +/-250 degrees/second and the accelerometer for +/-2 g.
4. Combines gyro integration with accelerometer tilt using a complementary filter with a 0.98 gyro contribution for pitch and roll.
5. Integrates gyro Z for yaw.
6. Emits JSON to the configured LAN bridge on a fixed cadence.

Pitch and roll self-correct using gravity. Yaw will drift over time because the MPU6050 has no magnetometer; this is expected physical behavior, not a broker or dashboard fault.

### Bridge: LAN-to-cloud transport

The UNO R4 WiFi sends plain WebSocket traffic to the bridge. The bridge opens the upstream broker connection and adds `deviceId` and `secret` as query parameters. It forwards frames in both directions and retries the cloud connection after a disconnection. This design moves TLS work away from the microcontroller while keeping the device secret outside the browser.

### Broker: authentication, fan-out, history, and persistence

The Node.js service exposes Express routes and a WebSocket server at `/ws`.

- A connection with `deviceId` and `secret` is treated as a device; its secret must equal `DEVICE_SECRET`.
- A connection without device credentials is a dashboard viewer.
- Valid device samples update the device's current state, enter the rolling in-memory history, and are broadcast to viewers.
- Each device retains at most 300 in-memory samples.
- Firebase writes are best-effort and optional; a Firebase problem should not stop live delivery.

### Dashboard: one live source, multiple consumers

The static frontend connects as a viewer and processes `sample` envelopes through its small state/event layer. That single incoming stream updates the connection pill, attitude values, 3D visualization, acceleration meters, and device information without coupling every UI component directly to the socket.

## Broker API and WebSocket contract

### HTTP routes

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/` | Health/status response. |
| `GET` | `/api/devices` | List tracked devices and their live state. |
| `GET` | `/api/devices/:id` | Current status and latest sample for one device. |
| `GET` | `/api/devices/:id/history?limit=N` | Recent in-memory samples; defaults to 100 when omitted. |

### WebSocket routes

| Client | URL shape | Result |
| --- | --- | --- |
| Device bridge | `ws(s)://<broker-host>/ws?deviceId=<id>&secret=<secret>` | Authenticated device uplink. |
| Browser viewer | `ws(s)://<broker-host>/ws` | Anonymous live viewer. |

A broadcast sample is wrapped as:

```json
{
  "type": "sample",
  "deviceId": "arduino-uno-r4",
  "sample": {
    "pitch": 0,
    "roll": 0,
    "yaw": 0
  }
}
```

The actual sample also carries the motion data emitted by the firmware. Do not expose `DEVICE_SECRET` in a browser bundle, frontend configuration file, issue, or log.

## Deployment guide

### Render: broker

1. Create a new Web Service from this repository.
2. Set the service root directory to `backend`.
3. Use `npm install` as the build command and `npm start` as the start command.
4. Add `DEVICE_SECRET`, `CORS_ORIGIN`, and, if using persistence, Firebase settings in the hosting environment.
5. Deploy and verify the health route at the service's own URL.
6. Set bridge `CLOUD_WS_URL` to the broker's secure WebSocket route: `wss://<your-broker-host>/ws`.

### Vercel: frontend

1. Import this repository as a new project.
2. Set the root directory to `frontend`.
3. Select **Other** or no framework preset; no build command is required.
4. Before deploying, configure the dashboard's public `config.js` with the broker API and WebSocket URLs appropriate for the deployed environment.
5. Set backend `CORS_ORIGIN` to the final frontend origin.

### Firebase: persistence

1. Create a Firebase project and Realtime Database.
2. Create a least-privilege service account for the backend.
3. Keep client database rules locked down as shown above.
4. Store the service-account credential only in Render environment variables or an ignored local file.
5. Set `FIREBASE_DB_URL` and one credential source on the broker.

### Always-on bridge

For a permanent installation, run `tools/local-ws-relay` on a device that stays online on the same LAN as the Arduino, such as a Raspberry Pi. A desktop PC is suitable for development. Cloud free tiers may sleep or cold-start; the bridge reconnects automatically, but an always-on broker plan is more dependable for continuous WebSocket telemetry.

## Testing and validation

### Manual end-to-end checklist

1. Start the backend and confirm `GET /` returns a response.
2. Start the bridge and confirm it logs a cloud uplink opening.
3. Power the Arduino; Serial Monitor should show I2C success, Wi-Fi connection, and WebSocket connection.
4. Open the frontend and verify that the status pill becomes **Live**.
5. Move the sensor slowly; pitch and roll readouts, 3D view, and acceleration meters should update together.
6. Open `GET /api/devices` and confirm the device is online.
7. Press **Tare / Zero** in the dashboard and verify the displayed baseline resets.

### Included scripts

| Command | Run from | Purpose |
| --- | --- | --- |
| `node scripts/generate-device-secret.js` | `backend/` | Generates a shared device secret. |
| `npm run simulate` | `backend/` | Sends simulated device frames to a running broker. |
| `node scripts/e2e-smoke.mjs` | `backend/` | Runs the local broker smoke test described by the script. |

## Debugging guide

Work from the bottom of the architecture upward. Confirm the previous layer before debugging the next one.

### Firmware and hardware

| Symptom | What to check | Likely fix |
| --- | --- | --- |
| No `[I2C] device found` output | Sensor power, common ground, SDA, SCL, and I2C wiring. | Recheck wiring and power requirements for the MPU6050 board. |
| Scan finds `0x69`, then `[MPU] FAILED` | The sketch defaults to `MPU_ADDR = 0x68`. | Change the firmware `MPU_ADDR` constant to `0x69`, upload again. |
| `[CAL]` values are unstable | The sensor moved during startup calibration. | Keep the board motionless for the full calibration prompt, then reset it. |
| `[WIFI] FAILED` | SSID, password, signal strength, and band. | Use a 2.4 GHz network; re-create `config.h` from the example if needed. |
| `[WS ]` does not connect | Bridge address, fixed port, bridge process, firewall. | Use the bridge machine's LAN IPv4 address in `ORBIT_WS_HOST`, set relay `LOCAL_PORT=8080`, and allow `node.exe` on Private networks. |
| Pitch/roll looks noisy | Mechanical vibration or a poor sensor mounting surface. | Secure the sensor, recalibrate while still, and move it smoothly for initial tests. |
| Yaw slowly drifts | MPU6050 lacks a magnetometer. | Expected behavior. Use tare/zero periodically or add a magnetometer-based fusion method for absolute heading. |

Use Serial Monitor at **115200 baud**. Useful startup messages include `[I2C]`, `[MPU] OK`, `[CAL]`, `[WIFI] Connected`, `[WS ]`, and live `[FILT]` lines.

### Local bridge

| Symptom | What to check | Likely fix |
| --- | --- | --- |
| `[bridge] FATAL: DEVICE_SECRET is empty` | `tools/local-ws-relay/.env`. | Add `DEVICE_SECRET` and make it identical to the backend value. |
| Arduino connects locally but dashboard remains offline | Look for `[bridge] cloud uplink OPEN (authenticated)`. | Verify broker health, `CLOUD_WS_URL`, `DEVICE_ID`, and matching secret. |
| Bridge exits or cannot bind a port | Another process owns the configured port. | Stop the conflicting process or use a different port consistently in both bridge and firmware. |
| Cloud uplink reconnects repeatedly | Broker is down, sleeping, rejects auth, or the URL is wrong. | Check broker logs and route, then confirm the device secret exactly matches. |

### Broker and Firebase

| Symptom | What to check | Likely fix |
| --- | --- | --- |
| Broker warns that `DEVICE_SECRET` is empty | Backend `.env` did not load or is incomplete. | Set a strong `DEVICE_SECRET`, then restart the broker. |
| `rejected device auth attempt` in broker logs | Bridge secret or device query string is wrong. | Regenerate one secret if necessary and paste the same value into both `.env` files. |
| Browser cannot fetch device status | Browser origin is not allowed by CORS. | Add the exact frontend origin to `CORS_ORIGIN`, comma-separated when using multiple origins. |
| Live telemetry works but no Firebase records appear | Firebase is optional and may be unconfigured. | Set `FIREBASE_DB_URL` and exactly one valid credential source; inspect `[firebase]` startup logs. |
| Firebase initialization fails | Invalid JSON, invalid path, wrong database URL, or insufficient service-account access. | Recreate the service-account value/path, check the URL, and keep credentials out of Git. |
| Device becomes offline | The broker has not received traffic recently. | Trace back through bridge output and Arduino Serial Monitor. |

### Frontend

| Symptom | What to check | Likely fix |
| --- | --- | --- |
| Status pill stays Offline or Reconnecting | `frontend/js/config.js` exists and has the correct `WS_URL`. | Copy the example again, set the broker route, then hard-refresh the browser. |
| Dashboard loads but no device is listed | Browser receives no samples. | Confirm the bridge's authenticated uplink and call `/api/devices` directly. |
| Browser console shows CORS errors | Backend `CORS_ORIGIN`. | Add the served frontend origin and restart the backend. |
| Local page is opened with `file://` | WebSockets and fetch can be restricted. | Use a static server such as `npx serve . -l 3000`; do not double-click `index.html`. |
| Deployed page cannot connect | Mixed content or wrong secure endpoint. | On HTTPS hosting, use `https://` for `API_BASE` and `wss://` for `WS_URL`. |

## Security

See [SECURITY.md](SECURITY.md) for the vulnerability-reporting policy.

## License

Copyright (c) 2026 Sushan Kumar.

Orbit is released under the [MIT License](LICENSE). You may use, copy, modify, and distribute the project, including for commercial use, provided that the copyright notice and license text are retained. The software is provided without warranty. Third-party dependencies and CDN assets remain subject to their own licenses.

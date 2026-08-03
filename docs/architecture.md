# Architecture

```mermaid
flowchart LR
    sensor["MPU6050 sensor"] --> arduino["Arduino UNO R4 WiFi"]
    arduino --> bridge["Optional local WebSocket bridge"]
    bridge --> broker["Node.js broker"]
    arduino -. direct connection .-> broker
    broker --> dashboard["Browser dashboard"]
    broker -. optional persistence .-> firebase["Firebase Realtime Database"]
```

The Arduino collects orientation data and publishes it through WebSockets. On a local network, the optional bridge can forward that stream to the broker. The broker exposes REST endpoints for device data and broadcasts live updates to the browser dashboard.

All connections, origins, device secrets, Wi-Fi credentials, and persistence settings are supplied through ignored local configuration files. The repository never requires a real endpoint or credential to be committed.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Load local .env if present (Node 18 has no built-in --env-file).
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (!(key in process.env)) process.env[key] = value;
  }
}

const LOCAL_PORT = parseInt(process.env.LOCAL_PORT || '8080', 10);
const CLOUD_WS_URL = process.env.CLOUD_WS_URL || 'ws://127.0.0.1:8080/ws';
const DEVICE_ID = process.env.DEVICE_ID || 'arduino-uno-r4';
const DEVICE_SECRET = process.env.DEVICE_SECRET || '';

let cloudSocket = null;
let reconnectTimer = null;
let localSocket = null;

// The UNO R4 WiFi cannot do TLS, so it streams plain ws:// frames here.
// This bridge forwards them to the cloud broker over wss:// (or local ws://).
function ensureCloud() {
  if (cloudSocket && (cloudSocket.readyState === WebSocket.CONNECTING
                   || cloudSocket.readyState === WebSocket.OPEN)) return;

  if (!DEVICE_SECRET) {
    console.error('[bridge] FATAL: DEVICE_SECRET is empty. Set it in .env or the environment.');
    process.exit(1);
  }

  console.log(`[bridge] connecting to cloud: ${CLOUD_WS_URL} (device: ${DEVICE_ID}) ...`);
  cloudSocket = new WebSocket(
    `${CLOUD_WS_URL}?deviceId=${encodeURIComponent(DEVICE_ID)}&secret=${encodeURIComponent(DEVICE_SECRET)}`
  );

  cloudSocket.on('open', () => {
    console.log('[bridge] cloud uplink OPEN (authenticated)');
  });

  cloudSocket.on('message', (raw) => {
    // Forward broker -> device messages to the local Arduino, if connected.
    if (localSocket && localSocket.readyState === WebSocket.OPEN) {
      localSocket.send(raw.toString());
    }
  });

  cloudSocket.on('close', (code, reason) => {
    console.log(`[bridge] cloud uplink CLOSED (${code} ${reason})`);
    cloudSocket = null;
    scheduleReconnect();
  });

  cloudSocket.on('error', (err) => {
    console.error('[bridge] cloud uplink error:', err.message);
  });
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    ensureCloud();
  }, 5000);
}

// Listen for the Arduino on the local network (plain ws://).
const localWSS = new WebSocketServer({ port: LOCAL_PORT }, () => {
  console.log('========================================================');
  console.log(' ORBIT LOCAL BRIDGE');
  console.log(`   Local  (Arduino)  : ws://0.0.0.0:${LOCAL_PORT}`);
  console.log(`   Cloud  (broker)   : ${CLOUD_WS_URL}`);
  console.log(`   Device            : ${DEVICE_ID}`);
  console.log('--------------------------------------------------------');
  console.log(' Use in the .ino:    WS_HOST = <this PC LAN IP>');
  console.log('                     WS_PORT = ' + LOCAL_PORT);
  console.log('========================================================');
});

localWSS.on('connection', (localWs) => {
  console.log('[bridge] Arduino connected locally');
  localSocket = localWs;

  ensureCloud();

  localWs.on('message', (raw) => {
    // Forward every frame to the cloud broker, which then broadcasts to viewers.
    if (cloudSocket && cloudSocket.readyState === WebSocket.OPEN) {
      cloudSocket.send(raw.toString());
    } else {
      console.log('[bridge] Arduino sent data but cloud uplink is down (retrying...)');
      ensureCloud();
    }
  });

  localWs.on('close', () => {
    console.log('[bridge] Arduino disconnected locally');
    localSocket = null;
  });

  localWs.on('error', (err) => {
    console.error('[bridge] local Arduino socket error:', err.message);
  });
});

process.on('SIGINT', () => {
  console.log('\n[bridge] shutting down...');
  if (cloudSocket) cloudSocket.close();
  localWSS.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500);
});
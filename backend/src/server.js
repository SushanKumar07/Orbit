import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import cors from 'cors';
import http from 'http';
import { WebSocketServer, WebSocket } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Load local .env if present (Node 18 has no built-in --env-file).
const envPath = path.join(__dirname, '..', '.env');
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

const PORT = process.env.PORT || 8080;
const DEVICE_SECRET = process.env.DEVICE_SECRET || '';
const CORS_ORIGINS = (process.env.CORS_ORIGIN || '*')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const MAX_HISTORY = 300;
const RECENT_MS = 60000;

if (!DEVICE_SECRET) {
  console.warn('[broker] WARNING: DEVICE_SECRET is empty -> any device can connect. Set DEVICE_SECRET in production.');
}

/* ------------------------------------------------------------------
 * Firebase (optional, graceful) - the broker works without it
 * ---------------------------------------------------------------- */
let db = null;
(async () => {
  try {
    const dbUrl = process.env.FIREBASE_DB_URL;
    let serviceAccount = null;

    if (process.env.FIREBASE_SERVICE_ACCOUNT) {
      let raw = process.env.FIREBASE_SERVICE_ACCOUNT;
      // Allow multi-line JSON from .env by removing escaped newlines.
      raw = raw.replace(/\\n/g, '\n');
      if (raw.startsWith('"') && raw.endsWith('"')) raw = raw.slice(1, -1);
      serviceAccount = JSON.parse(raw);
    } else if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
      serviceAccount = process.env.GOOGLE_APPLICATION_CREDENTIALS;
    }

    if (!serviceAccount || !dbUrl) {
      console.log('[firebase] not configured - running without persistence');
      return;
    }

    const { initializeApp, cert } = await import('firebase-admin/app');
    const { getDatabase } = await import('firebase-admin/database');
    const app = initializeApp({
      credential: cert(serviceAccount),
      databaseURL: dbUrl,
    });
    db = getDatabase(app);
    console.log('[firebase] connected to', dbUrl);
  } catch (err) {
    console.error('[firebase] init failed (continuing without it):', err.message);
  }
})();

/* ------------------------------------------------------------------
 * In-memory device state
 * ---------------------------------------------------------------- */
const devices = new Map(); // deviceId -> { ws, online, lastSeen, lastSample, history }

function pushHistory(device, sample) {
  device.history.push({
    t: sample.t,
    pitch: sample.pitch,
    roll: sample.roll,
    yaw: sample.yaw,
  });
  if (device.history.length > MAX_HISTORY) {
    device.history.splice(0, device.history.length - MAX_HISTORY);
  }
}

function persistToFirebase(deviceId, sample) {
  if (!db) return;
  const ref = db.ref(`devices/${encodeURIComponent(deviceId)}`);
  const ts = sample.t || Date.now();
  ref.update({ latest: sample }).catch(() => {});
  ref.child('history').child(String(ts)).set(sample).catch(() => {});
}

/* ------------------------------------------------------------------
 * HTTP API
 * ---------------------------------------------------------------- */
const app = express();
app.use(cors({
  origin(origin, cb) {
    if (!origin || CORS_ORIGINS.includes('*') || CORS_ORIGINS.includes(origin)) {
      cb(null, true);
    } else {
      cb(new Error('Origin not allowed by CORS'));
    }
  },
}));
app.use(express.json());

app.get('/', (_req, res) => {
  res.json({
    service: 'iot-orientation-broker',
    status: 'ok',
    time: new Date().toISOString(),
  });
});

app.get('/api/devices', (_req, res) => {
  const now = Date.now();
  const out = [];
  for (const [id, d] of devices) {
    out.push({
      deviceId: id,
      online: d.online,
      lastSeen: d.lastSeen ? new Date(d.lastSeen).toISOString() : null,
      recentlyActive: d.lastSeen ? (now - d.lastSeen <= RECENT_MS) : false,
      lastSample: d.lastSample ?? null,
    });
  }
  res.json(out);
});

app.get('/api/devices/:id', (req, res) => {
  const d = devices.get(req.params.id);
  if (!d) return res.status(404).json({ error: 'device not found' });
  res.json({
    deviceId: req.params.id,
    online: d.online,
    lastSeen: d.lastSeen ? new Date(d.lastSeen).toISOString() : null,
    lastSample: d.lastSample ?? null,
    historyCount: d.history.length,
  });
});

app.get('/api/devices/:id/history', (req, res) => {
  const d = devices.get(req.params.id);
  if (!d) return res.status(404).json({ error: 'device not found' });
  res.json(d.history.slice(-(parseInt(req.query.limit, 10) || 100)));
});

/* ------------------------------------------------------------------
 * WebSocket server (same port as HTTP)
 * ---------------------------------------------------------------- */
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

function parseQuery(url = '') {
  const q = (url.split('?')[1] || '').split('&').filter(Boolean);
  const params = {};
  for (const kv of q) {
    const [k, v] = kv.split('=');
    if (k && v !== undefined) params[decodeURIComponent(k)] = decodeURIComponent(v);
  }
  return params;
}

function isValidSample(o) {
  return o
    && typeof o.pitch === 'number' && Number.isFinite(o.pitch)
    && typeof o.roll === 'number' && Number.isFinite(o.roll)
    && typeof o.yaw === 'number' && Number.isFinite(o.yaw);
}

wss.on('connection', (ws, req) => {
  const params = parseQuery(req.url);

  // Device connections authenticate with deviceId + secret.
  // Anything else on /ws is an anonymous dashboard viewer.
  let deviceId = null;
  let clientKind = 'viewer';

  if (params.deviceId && params.secret) {
    if (!DEVICE_SECRET || params.secret !== DEVICE_SECRET) {
      ws.send(JSON.stringify({ type: 'error', message: 'invalid device secret' }));
      ws.close(4001, 'invalid secret');
      console.log('[broker] rejected device auth attempt');
      return;
    }
    deviceId = params.deviceId;
    clientKind = 'device';
    const existing = devices.get(deviceId);
    if (existing && existing.ws && existing.ws.readyState === WebSocket.OPEN) {
      existing.ws.close(4002, 'replaced by new connection');
      console.log(`[broker] device ${deviceId} reconnected - replaced old socket`);
    }
    devices.set(deviceId, {
      deviceId,
      ws,
      online: true,
      lastSeen: Date.now(),
      lastSample: existing?.lastSample ?? null,
      history: existing?.history ?? [],
    });
    console.log(`[broker] DEVICE connected: ${deviceId} (${wss.clients.size} clients)`);
    ws.send(JSON.stringify({ type: 'hello', deviceId }));
  } else {
    console.log(`[broker] VIEWER connected (${wss.clients.size} clients)`);
  }

  ws.on('message', (raw) => {
    let obj;
    try {
      obj = JSON.parse(raw.toString());
    } catch {
      return; // ignore non-JSON
    }

    if (clientKind === 'device') {
      const dev = devices.get(deviceId);
      if (!dev) return;

      if (isValidSample(obj)) {
        dev.lastSeen = Date.now();
        dev.lastSample = obj;
        pushHistory(dev, obj);
        persistToFirebase(deviceId, obj);

        // Broadcast the sample envelope to every viewer.
        const envelope = { type: 'sample', deviceId, sample: obj };
        const text = JSON.stringify(envelope);
        for (const client of wss.clients) {
          if (client !== ws && client.readyState === WebSocket.OPEN) {
            client.send(text);
          }
        }
      } else {
        ws.send(JSON.stringify({ type: 'error', message: 'invalid sample' }));
      }
    }
    // Viewer messages are ignored for now.
  });

  ws.on('close', () => {
    if (clientKind === 'device' && deviceId) {
      const dev = devices.get(deviceId);
      if (dev && dev.ws === ws) {
        dev.online = false; // keep last known sample for the status API
      }
      console.log(`[broker] DEVICE disconnected: ${deviceId}`);
    } else {
      console.log('[broker] viewer disconnected');
    }
  });

  ws.on('error', (err) => {
    console.error('[broker] ws error:', err.message);
  });
});

/* ------------------------------------------------------------------
 * Health reaper: mark devices offline after RECENT_MS of silence
 * ---------------------------------------------------------------- */
setInterval(() => {
  const now = Date.now();
  for (const [id, dev] of devices) {
    if (dev.online && dev.lastSeen && now - dev.lastSeen > RECENT_MS) {
      if (dev.ws.readyState !== WebSocket.OPEN) {
        dev.online = false;
        console.log(`[broker] device ${id} marked offline (no traffic > ${RECENT_MS / 1000}s)`);
      }
    }
  }
}, 15000);

server.listen(PORT, () => {
  console.log('========================================================');
  console.log(' ORBIT BROKER RUNNING');
  console.log(`   http    : http://0.0.0.0:${PORT}`);
  console.log(`   ws      : ws://0.0.0.0:${PORT}/ws`);
  console.log(`   devices : ws://<host>:${PORT}/ws?deviceId=<id>&secret=<DEVICE_SECRET>`);
  console.log(`   viewers : ws://<host>:${PORT}/ws`);
  console.log(`   secret  : ${DEVICE_SECRET ? 'configured' : 'NOT SET (open)'}`);
  console.log('========================================================');
});
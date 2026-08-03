#!/usr/bin/env node
/* ====================================================================
 * Simulated device - tests the broker exactly the way the Arduino does.
 * ====================================================================
 * Connects to the broker with ?deviceId=<id>&secret=<secret>, then
 * streams fake-but-plausible Pitch/Roll/Yaw frames at 28 Hz for a few
 * seconds. Great for verifying the broker end-to-end BEFORE touching
 * the Arduino, and for testing the frontend without hardware.
 *
 * Usage:
 *   npm run simulate          (uses .env for DEVICE_SECRET / WSS_URL)
 *
 * ENV:
 *   WSS_URL      broker URL, e.g.  ws://127.0.0.1:8080/ws
 *                                  or YOUR_WEBSOCKET_URL
 *   DEVICE_ID    default "sim-device"
 *   DEVICE_SECRET must match the broker's DEVICE_SECRET
 * ================================================================== */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocket } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Tiny .env loader (so we work on Node 18 too - no --env-file flag).
const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"'))
     || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

const WSS_URL       = process.env.WSS_URL       || 'ws://127.0.0.1:8080/ws';
const DEVICE_ID     = process.env.DEVICE_ID     || 'sim-device';
const DEVICE_SECRET = process.env.DEVICE_SECRET || '';

if (!DEVICE_SECRET) {
  console.error('[sim] ERROR: DEVICE_SECRET is empty. Add it to .env (see .env.example).');
  process.exit(1);
}

const url = `${WSS_URL}?deviceId=${encodeURIComponent(DEVICE_ID)}&secret=${encodeURIComponent(DEVICE_SECRET)}`;
console.log(`[sim] connecting to ${url}`);

const ws = new WebSocket(url);

ws.on('open', () => {
  console.log('[sim] connected! streaming fake frames (Ctrl+C to stop)');
  let t = 0;
  const timer = setInterval(() => {
    // A slow sine wave on pitch/roll + steadily growing yaw. Plausible.
    const frame = {
      t: Date.now(),
      pitch: 30 * Math.sin(t / 3),
      roll: 20 * Math.sin(t / 4 + 1),
      yaw: (t * 5) % 360 - 180,
      ax: 0.1 * Math.sin(t),
      ay: 0.1 * Math.cos(t),
      az: 1.0,
      gx: 0.05,
      gy: 0.05,
      gz: 5,
      accPitch: 30 * Math.sin(t / 3) + (Math.random() - 0.5),
      accRoll: 20 * Math.sin(t / 4 + 1) + (Math.random() - 0.5),
    };
    ws.send(JSON.stringify(frame));
    t += 0.035;
  }, 35); // 35 ms ~ 28.5 Hz, same as the Arduino

  ws.on('close', () => {
    clearInterval(timer);
    console.log('[sim] connection closed');
  });
});

ws.on('message', (raw) => {
  console.log('[sim] broker ->', raw.toString().slice(0, 120));
});

ws.on('error', (err) => {
  console.error('[sim] error:', err.message);
  process.exit(1);
});

process.on('SIGINT', () => {
  console.log('\n[sim] stopping...');
  ws.close();
  setTimeout(() => process.exit(0), 300);
});
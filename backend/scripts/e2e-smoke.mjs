#!/usr/bin/env node
/* ====================================================================
 * One-command end-to-end smoke test for the broker.
 * ====================================================================
 * 1. Boots the broker on a scratch port (9010) with a random secret.
 * 2. Launches scripts/simulate-device.js as a "device".
 * 3. Connects as a VIEWER (no auth) to ws://127.0.0.1:9010/ws.
 * 4. Asserts the viewer actually receives broadcast sample frames.
 * 5. Kills everything and prints PASS/FAIL.
 *
 * Usage:   node scripts/e2e-smoke.mjs
 * ================================================================== */

import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';
import { WebSocket } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');

const PORT = 9010;
const SECRET = crypto.randomBytes(16).toString('hex');

console.log('[smoke] starting broker on port ' + PORT + ' ...');

const broker = spawn(process.execPath, ['src/server.js'], {
  cwd: root,
  env: {
    ...process.env,
    PORT: String(PORT),
    DEVICE_SECRET: SECRET,
    CORS_ORIGIN: '*',
  },
});

let brokerLog = '';
broker.stdout.on('data', (d) => { brokerLog += d.toString(); process.stdout.write('[broker] ' + d); });
broker.stderr.on('data', (d) => { brokerLog += d.toString(); process.stderr.write('[broker!] ' + d); });

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

try {
  // Give the broker a moment to listen.
  await sleep(1500);

  console.log('[smoke] launching simulated device ...');
  const sim = spawn(process.execPath, ['scripts/simulate-device.js'], {
    cwd: root,
    env: {
      ...process.env,
      WSS_URL: `ws://127.0.0.1:${PORT}/ws`,
      DEVICE_ID: 'smoke-test-device',
      DEVICE_SECRET: SECRET,
    },
  });
  sim.stdout.on('data', (d) => process.stdout.write('[sim] ' + d));
  sim.stderr.on('data', (d) => process.stderr.write('[sim!] ' + d));

  // Let the simulator stream for ~2.5 s.
  await sleep(2500);

  console.log('[smoke] connecting as VIEWER (no auth) ...');

  const samples = [];
  const viewerUrl = `ws://127.0.0.1:${PORT}/ws`;
  const viewer = new WebSocket(viewerUrl);

  const viewerResult = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('viewer timed out waiting for samples')), 8000);
    viewer.on('open', () => console.log('[smoke] viewer connected'));
    viewer.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'sample') {
          samples.push(msg);
          if (samples.length === 3) {
            clearTimeout(timeout);
            resolve();
          }
        }
      } catch { /* ignore */ }
    });
    viewer.on('error', (err) => { clearTimeout(timeout); reject(err); });
  });

  await viewerResult;
  viewer.close();

  // Stop the simulator.
  sim.kill('SIGTERM');
  await sleep(300);

  const ok = samples.length >= 3;
  console.log('[smoke] samples received by viewer:', samples.length);
  if (samples.length > 0) {
    console.log('[smoke] first sample:', JSON.stringify(samples[0].sample));
  }

  broker.kill('SIGTERM');
  await sleep(400);

  if (ok) {
    console.log('\n[smoke] ✅ PASS - broker + device + viewer all working');
    process.exit(0);
  } else {
    console.log('\n[smoke] ❌ FAIL - viewer received no/too few samples');
    process.exit(1);
  }
} catch (err) {
  console.error('[smoke] ❌ FAIL:', err.message);
  broker.kill('SIGTERM');
  console.log('--- broker log ---');
  console.log(brokerLog.slice(0, 2000));
  process.exit(1);
}
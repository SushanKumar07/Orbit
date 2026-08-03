#!/usr/bin/env node
/* ====================================================================
 * Generates a strong random DEVICE_SECRET for the broker.
 * Usage:
 *   node scripts/generate-device-secret.js
 * ================================================================== */

import crypto from 'crypto';

const secret = crypto.randomBytes(32).toString('hex');
console.log('Device secret (32 bytes hex) - put this in DEVICE_SECRET:');
console.log('');
console.log(secret);
console.log('');
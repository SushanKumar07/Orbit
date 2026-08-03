/* ====================================================================
 * ORBIT - App shell (device poll, status UI, Tare)
 * ====================================================================
 * Responsibilities:
 *   1. Initialize the dashboard directly (single-view UI).
 *   2. Poll GET /api/devices and render the device summary list.
 *   3. Drive the connection status pill via the 'ws-status' bus event.
 *   4. Wire the Tare button -> OrbitBus 'tare'.
 * ================================================================== */

(() => {
  const CFG = window.ORBIT_CONFIG;

  /* ------------------------------------------------------------------
   * Element cache
   * ---------------------------------------------------------------- */
  const el = {
    viewDashboard: () => document.getElementById('view-dashboard'),
    btnTare: () => document.getElementById('btn-tare'),
    statusPill: () => document.getElementById('status-pill'),
    statusDot: () => document.getElementById('status-dot'),
    statusText: () => document.getElementById('status-text'),
    deviceSummary: () => document.getElementById('device-summary'),
    deviceCount: () => document.getElementById('device-count'),
    loadError: () => document.getElementById('load-error'),
    readoutPitch: () => document.getElementById('readout-pitch'),
    readoutRoll: () => document.getElementById('readout-roll'),
    readoutYaw: () => document.getElementById('readout-yaw'),
    footerDot: () => document.getElementById('footer-dot'),
    footerClock: () => document.getElementById('footer-clock'),
    footerStream: () => document.getElementById('footer-stream'),
  };

  /* ------------------------------------------------------------------
   * Connection status pill
   * ---------------------------------------------------------------- */
  function setStatus(state, text) {
    const pill = el.statusPill();
    if (!pill) return;
    pill.className = 'status-pill ' + state;
    const dot = el.statusDot();
    if (dot) dot.className = 'status-dot ' + state;
    const txt = el.statusText();
    if (txt) txt.textContent = text;
  }

  /* ------------------------------------------------------------------
   * Live readouts (driven by 'sample' bus events)
   * ---------------------------------------------------------------- */
  const readOffsets = { pitch: 0, roll: 0, yaw: 0 };
  const readValues = { pitch: 0, roll: 0, yaw: 0 };
  const cap = (s) => s[0].toUpperCase() + s.slice(1);

  function updateReadouts(sample) {
    for (const ax of ['pitch', 'roll', 'yaw']) {
      const v = sample[ax];
      if (typeof v !== 'number' || !Number.isFinite(v)) continue;
      const tared = v - readOffsets[ax];
      readValues[ax] = tared;
      const node = el['readout' + cap(ax)]();
      if (node) {
        node.textContent = (tared >= 0 ? '' : '−') + Math.abs(tared).toFixed(1) + '°';
      }
    }
  }

  /* ------------------------------------------------------------------
   * Device polling (REST)
   * ---------------------------------------------------------------- */
  async function refreshDevices() {
    const summaryEl = el.deviceSummary();
    const errEl = el.loadError();
    if (!summaryEl) return;

    try {
      const res = await fetch(`${CFG.API_BASE}/api/devices`);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const devices = await res.json();

      errEl.classList.add('hidden');

      if (!Array.isArray(devices) || devices.length === 0) {
        summaryEl.innerHTML = `
          <div class="empty-state">
            <div class="empty-icon">📡</div>
            <p>No devices connected yet.</p>
            <p class="muted">Power up your Arduino and keep the bridge running.</p>
          </div>`;
        if (el.deviceCount()) el.deviceCount().textContent = '0';
        return;
      }

      if (el.deviceCount()) el.deviceCount().textContent = String(devices.length);

      const cards = devices.map((d) => {
        const s = d.lastSample || {};
        const online = d.recentlyActive ? 'online' : 'offline';
        const lat = s.pitch != null ? s.pitch.toFixed(1) : '--';
        const rol = s.roll != null ? s.roll.toFixed(1) : '--';
        const yaw = s.yaw != null ? s.yaw.toFixed(1) : '--';
        return `
          <div class="device-card glass">
            <div class="device-head">
              <span class="device-name">${escapeHtml(d.deviceId || 'device')}</span>
              <span class="device-status ${online}">${online === 'online' ? '● live' : '○ offline'}</span>
            </div>
            <div class="device-metrics">
              <div class="metric"><span class="metric-label">Pitch</span><span class="metric-value">${lat}°</span></div>
              <div class="metric"><span class="metric-label">Roll</span><span class="metric-value">${rol}°</span></div>
              <div class="metric"><span class="metric-label">Yaw</span><span class="metric-value">${yaw}°</span></div>
            </div>
          </div>`;
      }).join('');

      summaryEl.innerHTML = `<div class="device-grid">${cards}</div>`;
    } catch (err) {
      console.error('[app] device poll failed:', err);
      errEl.classList.remove('hidden');
      errEl.textContent =
        'Could not reach the broker (' + err.message + ') — is it online?';
    }
  }

  function escapeHtml(str) {
    const map = {
      '\x26': '\x26amp;',   // &
      '\x3C': '\x3Clt;',    // <
      '\x3E': '\x3Egt;',    // >
      '\x22': '\x22quot;',  // "
      '\x27': '\x26#39;',   // '
    };
    return String(str).replace(/[&<>"']/g, (ch) => map[ch]);
  }

  /* ------------------------------------------------------------------
   * Wire up controls
   * ---------------------------------------------------------------- */
  function wireControls() {
    el.btnTare().addEventListener('click', () => {
      OrbitBus.emit('tare', null);
      // Visual feedback.
      const btn = el.btnTare();
      btn.classList.add('pressed');
      setTimeout(() => btn.classList.remove('pressed'), 350);
      btn.querySelector('.tare-flash').classList.add('show');
      setTimeout(() => btn.querySelector('.tare-flash').classList.remove('show'), 900);
    });
  }

  /* ------------------------------------------------------------------
   * Bus subscriptions
   * ---------------------------------------------------------------- */
  function subscribeBus() {
    OrbitBus.on('ws-status', (state) => {
      const map = {
        connected: ['online', 'Live'],
        disconnected: ['offline', 'Offline'],
        reconnecting: ['reconnecting', 'Reconnecting…'],
      };
      const [cls, label] = map[state] || ['offline', state];
      setStatus(cls, label);

      // Footer indicator mirrors the connection state.
      const dot = el.footerDot();
      if (dot) dot.className = 'footer-dot ' + (cls === 'online' ? 'live' : cls === 'reconnecting' ? 'reconnecting' : '');
    });

    // Live orientation readouts.
    OrbitBus.on('sample', ({ sample }) => {
      if (sample) updateReadouts(sample);
    });

    // Tare resets the readout baseline to 0°.
    OrbitBus.on('tare', () => {
      for (const ax of Object.keys(readOffsets)) {
        readOffsets[ax] += readValues[ax];
      }
      updateReadouts({ pitch: 0, roll: 0, yaw: 0 });
    });

    setInterval(refreshDevices, 5000);
  }

  /* ------------------------------------------------------------------
   * Footer: live clock + stream rate
   * ---------------------------------------------------------------- */
  function initFooter() {
    const clock = () => {
      const n = el.footerClock();
      if (!n) return;
      const d = new Date();
      const p = (x) => String(x).padStart(2, '0');
      n.textContent = p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
    };
    clock();
    setInterval(clock, 1000);

    // Stream rate: count samples in a 2s window.
    let frames = 0, lastFlush = Date.now();
    OrbitBus.on('sample', () => {
      frames++;
    });
    setInterval(() => {
      const st = (Date.now() - lastFlush) / 1000;
      const rate = frames / st;
      frames = 0;
      lastFlush = Date.now();
      const n = el.footerStream();
      if (!n) return;
      n.textContent = rate >= 1 ? `~${rate.toFixed(0)} frames/s` : 'No frames yet';
    }, 2000);
  }

  /* ------------------------------------------------------------------
   * Boot - dashboard opens directly
   * ---------------------------------------------------------------- */
  function boot() {
    el.viewDashboard().classList.remove('hidden');

    wireControls();
    subscribeBus();
    initFooter();

    setStatus('offline', 'Connecting…');
    refreshDevices();
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
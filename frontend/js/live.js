/* ====================================================================
 * ORBIT - Live WebSocket viewer client
 * ====================================================================
 * Connects to the broker as a VIEWER (no deviceId/secret) and
 * receives broadcast envelopes:
 *     { type: 'sample', deviceId, sample: { t, pitch, roll, yaw, ... } }
 * Every valid frame is re-published on the OrbitBus as:
 *     'sample'  payload: { deviceId, sample }
 * Connection state is published as 'ws-status':
 *     'connected' | 'disconnected' | 'reconnecting'
 * Auto-reconnects every 3s until the tab is closed.
 * ================================================================== */
(() => {
  const CFG = window.ORBIT_CONFIG;
  let ws = null;
  let closedByUs = false;

  function connect() {
    if (closedByUs) return;

    OrbitBus.emit('ws-status', 'reconnecting');
    try {
      ws = new WebSocket(CFG.WS_URL);
    } catch (err) {
      console.error('[live] failed to create WebSocket:', err);
      setTimeout(connect, 3000);
      return;
    }

    ws.onopen = () => {
      OrbitBus.emit('ws-status', 'connected');
    };

    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return; // ignore non-JSON
      }
      if (msg && msg.type === 'sample' && msg.sample) {
        OrbitBus.emit('sample', {
          deviceId: msg.deviceId || 'unknown',
          sample: msg.sample,
        });
      }
    };

    ws.onclose = () => {
      OrbitBus.emit('ws-status', 'disconnected');
      if (!closedByUs) setTimeout(connect, 3000);
    };

    ws.onerror = () => {
      try { ws.close(); } catch { /* noop */ }
    };
  }

  window.addEventListener('beforeunload', () => { closedByUs = true; });
  document.addEventListener('DOMContentLoaded', connect);
})();
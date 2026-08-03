/* ====================================================================
 * ORBIT - State bus (tiny vanilla pub/sub)
 * ====================================================================
 * Central event bus. The visualization modules subscribe to 'sample'
 * events; the WebSocket layer publishes them. Nothing here
 * depends on the DOM, so it stays testable.
 *
 * Topics:
 *   'sample'        payload: parsed broker frame { t, pitch, roll, yaw, ... }
 *   'ws-status'     payload: 'connected' | 'disconnected' | 'reconnecting'
 *   'device-list'   payload: array from GET /api/devices
 *   'tare'          payload: null  (fired so charts/3D can reset)
 * ================================================================== */

const OrbitBus = (() => {
  const listeners = new Map();

  function on(topic, fn) {
    if (!listeners.has(topic)) listeners.set(topic, new Set());
    listeners.get(topic).add(fn);
    // Return an unsubscribe function for convenience.
    return () => listeners.get(topic)?.delete(fn);
  }

  function emit(topic, payload) {
    listeners.get(topic)?.forEach((fn) => {
      try {
        fn(payload);
      } catch (err) {
        console.error(`[bus] listener error on "${topic}":`, err);
      }
    });
  }

  return { on, emit };
})();

window.OrbitBus = OrbitBus;
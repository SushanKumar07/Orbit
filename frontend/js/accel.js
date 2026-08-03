/* ====================================================================
 * ORBIT - Live acceleration viewer (X / Y / Z)
 * ====================================================================
 * Displays direct per-axis acceleration readouts. The firmware
 * streams ax / ay / az (in g) inside every sample.
 *
 * Each tile shows:
 *   - the axis letter (X / Y / Z)
 *   - the live value in g (signed, 3 decimals)
 *   - a center-anchored bar: negative values grow UP, positive values
 *     grow DOWN. Clamped at +-2.5 g for a readable scale.
 *
 * Responsive: tiles flow 1x3 on desktop, stack 1 column on phones
 * (CSS grid handles it). Zero extra animation - bars move with the
 * sensor and that's it.
 *
 * Subscribes to OrbitBus:
 *   'sample'    -> updates the three tiles from { ax, ay, az }
 *   'ws-status' -> shared connection state (soft dim, no red flash)
 * ================================================================== */
(() => {
  const SCALE = 2.5;   // max g for the bar (clamped)

  let elX = null, elY = null, elZ = null;
  let panel = null, dimmed = false;

  /* ------------------------------------------------------------------
   * Element cache (after DOM ready)
   * ---------------------------------------------------------------- */
  function cache() {
    panel = document.querySelector('.accel-panel');
    elX = document.getElementById('accel-x');
    elY = document.getElementById('accel-y');
    elZ = document.getElementById('accel-z');
  }

  /* ------------------------------------------------------------------
   * One tile update: value text + bar direction/scale
   * ---------------------------------------------------------------- */
  function updateTile(tile, v) {
    if (!tile) return;

    const mag = tile.querySelector('.accel-mag');
    const fill = tile.querySelector('.accel-fill');
    if (!mag || !fill) return;

    if (typeof v !== 'number' || !Number.isFinite(v)) {
      mag.textContent = '--.--- g';
      fill.style.transform = 'scaleY(0)';
      return;
    }

    // Signed value: "−0.123" / "+0.123" (minus uses U+2212).
    mag.textContent = (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(3) + ' g';

    // Bar: |v| clamped to SCALE. Positive grows down from centre,
    // negative flips to the top half and grows up from the centre.
    const s = Math.min(Math.abs(v) / SCALE, 1);
    fill.style.transform =
      v >= 0
        ? `scaleY(${s.toFixed(3)})`
        : `translateY(-100%) scaleY(${s.toFixed(3)})`;
  }

  /* ------------------------------------------------------------------
   * Shared connection state: dim tiles while not connected.
   * ---------------------------------------------------------------- */
  function applyStatus(state) {
    if (!panel) return;
    if (state === 'connected') {
      dimmed = false;
      panel.classList.remove('accel-dim');
    } else {
      dimmed = true;
      panel.classList.add('accel-dim');
    }
  }

  /* ------------------------------------------------------------------
   * Boot
   * ---------------------------------------------------------------- */
  function boot() {
    cache();

    OrbitBus.on('sample', ({ sample }) => {
      if (!sample) return;
      updateTile(elX, sample.ax);
      updateTile(elY, sample.ay);
      updateTile(elZ, sample.az);
    });

    OrbitBus.on('ws-status', (state) => {
      applyStatus(state);
      if (state !== 'connected') {
        // Clear the numbers when the stream drops (bars zero out).
        updateTile(elX, NaN);
        updateTile(elY, NaN);
        updateTile(elZ, NaN);
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
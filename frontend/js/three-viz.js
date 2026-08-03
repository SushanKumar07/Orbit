/* ====================================================================
 * ORBIT - Three.js minimal orientation cube (perf-first)
 * ====================================================================
 * One navy cube that tracks pitch/roll/yaw from the sensor. No rings,
 * no axes, no particles, no floor, no grid - nothing decorative.
 *
 * Responsive by design:
 *   - canvas bound to the container via CSS (100% x 100%)
 *   - debounced resize (150 ms) + ResizeObserver
 *   - pixel ratio capped at 1.5
 *   - renders pause while the tab is hidden (saves CPU/battery)
 *
 * Precision / drift:
 *   The firmware kills gyro drift (deadband, yaw lock, accel gate).
 *   This file adds a REST-SNAP: once the sensor is back still and near
 *   level (within 0.2 degrees) for 1.25 s, the cube snaps EXACTLY to
 *   the true orientation (0,0,0 after tare) - no residual offset.
 *
 * Subscribes to OrbitBus:
 *   'sample' -> sets the target orientation
 *   'tare'   -> zeroes the displayed orientation (accumulates offsets)
 * ================================================================== */
(() => {
  // Accumulated tare offsets.
  let offPitch = 0, offRoll = 0, offYaw = 0;

  // Target (from sensor) and smoothed (displayed) angles, in degrees.
  const target  = { p: 0, r: 0, y: 0 };
  const current = { p: 0, r: 0, y: 0 };
  const LERP = 0.30;   // responsive but still smooth

  // Rest-snap: near-zero orientation held for this long -> snap.
  const REST_EPS = 0.2;   // degrees
  const REST_MS = 1250;   // ms
  let restTimer = null;
  let snapped = false;

  const vizEl = () => document.getElementById('three-mount');
  let renderer = null, scene = null, camera = null, cube = null;
  let hidden = false;

  /* ------------------------------------------------------------------
   * Build the scene (once) - cube only
   * ---------------------------------------------------------------- */
  function build() {
    const mount = vizEl();
    if (!mount || !window.THREE) return false;

    const w = mount.clientWidth || 420;
    const h = mount.clientHeight || 420;

    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setSize(w, h);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    mount.innerHTML = '';
    mount.appendChild(renderer.domElement);

    scene = new THREE.Scene();

    camera = new THREE.PerspectiveCamera(45, w / h, 0.1, 100);
    camera.position.set(3.2, 2.4, 4.4);
    camera.lookAt(0, 0, 0);

    // Two plain white lights are enough for a clean flat shaded cube.
    scene.add(new THREE.AmbientLight(0xffffff, 0.85));
    const key = new THREE.DirectionalLight(0xffffff, 1.1);
    key.position.set(4, 6, 5);
    scene.add(key);

    // Navy-charcoal cube ("Slate and signal" ink).
    cube = new THREE.Mesh(
      new THREE.BoxGeometry(1.5, 1.5, 1.5),
      new THREE.MeshPhongMaterial({
        color: 0x1E2A3A,
        specular: 0xffffff,
        shininess: 24,
      })
    );
    scene.add(cube);

    applyRotation(0, 0, 0);
    animate();
    return true;
  }

  /* ------------------------------------------------------------------
   * Orientation helpers
   * ---------------------------------------------------------------- */
  function applyRotation(p, r, y) {
    if (!cube) return;
    cube.rotation.set(
      THREE.MathUtils.degToRad(p),
      THREE.MathUtils.degToRad(r),
      THREE.MathUtils.degToRad(y),
      'ZYX'
    );
  }

  /* ------------------------------------------------------------------
   * Render loop (paused while the tab is hidden to save battery/CPU)
   * ---------------------------------------------------------------- */
  function animate() {
    requestAnimationFrame(animate);
    if (hidden) return;

    // When rest-snapped, the orientation is already exact - no lerp.
    if (!snapped) {
      current.p += (target.p - current.p) * LERP;
      current.r += (target.r - current.r) * LERP;
      current.y += (target.y - current.y) * LERP;
    }
    applyRotation(current.p, current.r, current.y);

    renderer.render(scene, camera);
  }

  /* ------------------------------------------------------------------
   * Debounced resize (resize events fire constantly on mobile scroll)
   * ---------------------------------------------------------------- */
  let resizeTimer = null;
  function handleResize() {
    if (resizeTimer) return;
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      const mount = vizEl();
      if (!mount || !renderer) return;
      const w = mount.clientWidth;
      const h = mount.clientHeight;
      if (w <= 0 || h <= 0) return;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    }, 150);
  }

  /* ------------------------------------------------------------------
   * Boot
   * ---------------------------------------------------------------- */
  function boot() {
    if (!build()) {
      setTimeout(boot, 150); // THREE not loaded yet
      return;
    }

    OrbitBus.on('sample', ({ sample }) => {
      if (!sample) return;
      target.p = (sample.pitch || 0) - offPitch;
      target.r = (sample.roll || 0) - offRoll;
      target.y = (sample.yaw || 0) - offYaw;

      // Rest-snap: when the sensor sits still and near level for
      // REST_MS, settle EXACTLY on the true orientation. This is what
      // makes the cube clearly return to its initial position.
      const level =
        Math.abs(target.p) < REST_EPS &&
        Math.abs(target.r) < REST_EPS &&
        Math.abs(target.y) < REST_EPS;

      if (level) {
        if (!snapped && !restTimer) {
          restTimer = setTimeout(() => {
            restTimer = null;
            snapped = true;
            current.p = target.p;
            current.r = target.r;
            current.y = target.y;
          }, REST_MS);
        }
      } else {
        if (restTimer) { clearTimeout(restTimer); restTimer = null; }
        snapped = false;
      }
    });

    OrbitBus.on('tare', () => {
      offPitch += current.p;
      offRoll += current.r;
      offYaw += current.y;
      target.p = target.r = target.y = 0;
      if (restTimer) { clearTimeout(restTimer); restTimer = null; }
      snapped = false;
    });

    // Pause rendering while the tab is hidden; the rAF loop keeps running.
    document.addEventListener('visibilitychange', () => {
      hidden = document.hidden;
    });

    if (window.ResizeObserver) {
      new ResizeObserver(handleResize).observe(vizEl());
    }
    window.addEventListener('resize', handleResize);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
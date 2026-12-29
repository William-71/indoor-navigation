/**
 * core/pdr.js — step detection and heading from phone motion sensors.
 */

function wrap360(d) {
  return ((d % 360) + 360) % 360;
}

function angleDiff(a, b) {
  return ((a - b + 540) % 360) - 180;
}

/**
 * Peak detector on accelerometer magnitude, independent of the unit and
 * sampling rate. The threshold follows the walker's own step strength, and a
 * lone jolt is only counted once a second step follows it.
 */
function createStepDetector(onStep) {
  let gravity = 0;
  let smooth = 0;
  let prev = 0;
  let rising = false;
  let lastT = null;
  let startT = 0;
  let lastStep = -1e9;
  let low = 0;
  let high = 0;
  let level = 0;
  let cadence = 550;
  let pending = null;
  let walking = false;

  return {
    push(x, y, z, t) {
      const m = Math.sqrt(x * x + y * y + z * z);
      if (!isFinite(m) || m <= 0) return;
      if (lastT == null || t - lastT > 1000 || t < lastT) {
        gravity = m;
        smooth = prev = 0;
        rising = false;
        startT = t;
        pending = null;
        walking = false;
      }
      const dtS = lastT == null ? 20 : Math.max(5, Math.min(200, t - lastT));
      lastT = t;
      const kg = 1 - Math.exp(-dtS / 1000);
      gravity += (m - gravity) * kg;
      const a = (m - gravity) / gravity;
      smooth += (a - smooth) * (1 - Math.exp(-dtS / 55));
      if (smooth > high) high = smooth;
      if (smooth < low) low = smooth;
      if (t - lastStep > 1600) {
        walking = false;
        pending = null;
        level *= Math.exp(-dtS / 1500);
        high *= Math.exp(-dtS / 800);
        low *= Math.exp(-dtS / 800);
      }
      if (smooth > prev) rising = true;
      else if (rising && smooth < prev) {
        rising = false;
        const dt = t - lastStep;
        const threshold = Math.max(0.04, Math.min(0.2, level * 0.55));
        const gap = walking ? Math.max(300, Math.min(450, cadence * 0.6)) : 300;
        if (t - startT > 200 && prev > threshold && dt > gap) {
          const amp = Math.max(0.05, high - low);
          // Weinberg-style estimate, clamped to a walking range.
          const len = Math.min(0.85, Math.max(0.45, 0.42 * Math.pow(amp * 9.81, 0.25)));
          level = level ? level * 0.8 + prev * 0.2 : prev;
          if (dt < 1600) cadence = cadence * 0.7 + Math.min(1200, dt) * 0.3;
          lastStep = t;
          high = 0;
          low = 0;
          if (walking) onStep(len, t);
          else if (pending) {
            walking = true;
            onStep(pending.len, pending.t);
            pending = null;
            onStep(len, t);
          } else pending = { len, t };
        }
      }
      prev = smooth;
    }
  };
}

/**
 * Heading tracker. Uses relative turns from device motion and falls back to
 * the compass. The absolute heading is fixed when the user calibrates.
 */
function createHeading() {
  let heading = 0;
  let lastAlpha = null;
  let lastCompass = null;
  let compass = null;
  let source = "none";
  let sign = -1;
  let motionTurn = 0;
  let compassTurn = 0;
  let lastMotionAt = -1e9;
  let votes = 0;
  let locked = false;

  function rotate(delta) {
    heading = wrap360(heading + delta);
  }

  return {
    set(deg) {
      heading = wrap360(deg);
    },
    nudge(delta) {
      if (isFinite(delta)) rotate(delta);
    },
    get: () => heading,
    source: () => source,
    compass: () => compass,
    motion(alpha, t) {
      if (typeof alpha !== "number" || !isFinite(alpha)) return;
      if (t - lastMotionAt > 1000) lastAlpha = null;
      lastMotionAt = t;
      source = "motion";
      if (lastAlpha != null) {
        const d = angleDiff(alpha, lastAlpha);
        if (Math.abs(d) < 60) {
          motionTurn += d;
          rotate(sign * d);
        }
      }
      lastAlpha = alpha;
      // Learn the sign of alpha from the compass once both have turned.
      if (!locked && Math.abs(compassTurn) > 45 && Math.abs(motionTurn) > 30) {
        const s = Math.sign(compassTurn) === Math.sign(motionTurn) ? 1 : -1;
        votes += s;
        const want = votes > 0 ? 1 : votes < 0 ? -1 : sign;
        if (want !== sign) {
          rotate((want - sign) * motionTurn);
          sign = want;
        }
        if (Math.abs(votes) >= 3) locked = true;
        motionTurn = 0;
        compassTurn = 0;
      }
    },
    compassReading(direction, t, accuracy) {
      if (typeof direction !== "number" || !isFinite(direction)) return;
      if (accuracy === "unreliable" || accuracy === "no-contact" || /^unknow/.test(String(accuracy))) return;
      compass = wrap360(direction);
      if (lastCompass != null) {
        const d = angleDiff(compass, lastCompass);
        if (Math.abs(d) < 90) {
          if (t - lastMotionAt < 1000) compassTurn += d;
          else {
            source = "compass";
            rotate(d);
          }
        }
      } else if (source === "none") source = "compass";
      lastCompass = compass;
    },
    reset() {
      lastAlpha = null;
      lastCompass = null;
      compass = null;
      motionTurn = 0;
      compassTurn = 0;
    }
  };
}

module.exports = { createStepDetector, createHeading, wrap360, angleDiff };

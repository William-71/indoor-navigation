/**
 * core/pdr.js — step detection and heading from phone motion sensors.
 */

function wrap360(d) {
  return ((d % 360) + 360) % 360;
}

function angleDiff(a, b) {
  return ((a - b + 540) % 360) - 180;
}

/** Peak detector on accelerometer magnitude, independent of the unit used. */
function createStepDetector(onStep) {
  let gravity = 0;
  let smooth = 0;
  let prev = 0;
  let rising = false;
  let lastStep = -1e9;
  let low = 0;
  let high = 0;
  let samples = 0;

  return {
    push(x, y, z, t) {
      const m = Math.sqrt(x * x + y * y + z * z);
      if (!isFinite(m) || m <= 0) return;
      samples++;
      gravity = gravity ? gravity * 0.98 + m * 0.02 : m;
      const a = (m - gravity) / gravity;
      smooth = smooth * 0.7 + a * 0.3;
      if (smooth > high) high = smooth;
      if (smooth < low) low = smooth;
      if (smooth > prev) rising = true;
      else if (rising && smooth < prev) {
        rising = false;
        const dt = t - lastStep;
        if (samples > 10 && prev > 0.07 && dt > 300) {
          const amp = Math.max(0.05, high - low);
          // Weinberg-style estimate, clamped to a walking range.
          const len = Math.min(0.85, Math.max(0.45, 0.42 * Math.pow(amp * 9.81, 0.25)));
          lastStep = t;
          high = 0;
          low = 0;
          onStep(len, t);
        }
      }
      prev = smooth;
      if (t - lastStep > 1500) {
        high *= 0.98;
        low *= 0.98;
      }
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

  function rotate(delta) {
    heading = wrap360(heading + delta);
  }

  return {
    set(deg) {
      heading = wrap360(deg);
    },
    get: () => heading,
    source: () => source,
    compass: () => compass,
    motion(alpha, t) {
      if (typeof alpha !== "number" || !isFinite(alpha)) return;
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
      if (Math.abs(compassTurn) > 45 && Math.abs(motionTurn) > 30) {
        const s = Math.sign(compassTurn) === Math.sign(motionTurn) ? 1 : -1;
        if (s !== sign) {
          rotate((s - sign) * motionTurn);
          sign = s;
        }
        motionTurn = 0;
        compassTurn = 0;
      }
    },
    compassReading(direction, t) {
      if (typeof direction !== "number" || !isFinite(direction)) return;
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
      motionTurn = 0;
      compassTurn = 0;
    }
  };
}

module.exports = { createStepDetector, createHeading, wrap360, angleDiff };

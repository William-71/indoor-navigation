/**
 * core/position.js — keep a live position on walkable space.
 *
 * Output: { t, floorId, x, y, headingDeg, accuracyM, source, state }
 */

const { projectOnLeg, pointAlong } = require("./route.js");
const { angleDiff, wrap360 } = require("./pdr.js");

const rad = (d) => (d * Math.PI) / 180;

/** Parse a calibration QR code: "apm:A1" or "apm:C:52.1:40.3[:90]". */
function parseAnchorCode(text, venue) {
  const raw = String(text || "").trim();
  const m = /(?:^|[?&#/])((?:[a-z0-9_-]+):[^?#&\s]+)$/i.exec(raw);
  const code = m ? m[1] : raw;
  const parts = code.split(":");
  if (parts.length < 2 || parts[0].toLowerCase() !== String(venue.venue.id).toLowerCase()) return null;
  if (parts.length === 2) {
    const a = (venue.anchors || []).find((x) => x.id.toLowerCase() === parts[1].toLowerCase());
    return a ? { floorId: a.floorId, x: a.x, y: a.y, headingDeg: a.headingDeg, label: a.label } : null;
  }
  if (parts.length >= 4) {
    const floorId = parts[1].toUpperCase();
    const x = Number(parts[2]);
    const y = Number(parts[3]);
    const h = parts[4] != null ? Number(parts[4]) : null;
    const b = venue.bounds;
    if (!venue.floors.some((f) => f.id === floorId) || !isFinite(x) || !isFinite(y)) return null;
    if (x < b.minX || x > b.maxX || y < b.minY || y > b.maxY) return null;
    return { floorId, x, y, headingDeg: isFinite(h) ? h : null, label: floorId + " 扫码点" };
  }
  return null;
}

function createPositioner(walkable) {
  let pos = null;
  let sinceFix = 0;
  let avoidSteps = false;
  let route = null;
  let matched = 0;
  let away = 0;

  function snap(floorId, x, y) {
    return walkable.nearest(floorId, x, y, 8, avoidSteps) || walkable.nearest(floorId, x, y, 20, false);
  }

  function fix(p, source, t) {
    const s = snap(p.floorId, p.x, p.y);
    if (!s) return null;
    sinceFix = 0;
    matched = 0;
    away = 0;
    pos = {
      t: t || 0,
      floorId: p.floorId,
      x: s.x,
      y: s.y,
      headingDeg: p.headingDeg != null ? p.headingDeg : pos ? pos.headingDeg : 0,
      accuracyM: p.accuracyM || 2,
      source: source || "anchor",
      state: "tracking",
      headingFix: 0
    };
    return pos;
  }

  function move(headingDeg, len) {
    const f = pos.floorId;
    // Try the measured heading first, then slide along nearby directions.
    const offsets = [0, 15, -15, 30, -30, 45, -45, 60, -60];
    for (const o of offsets) {
      const h = rad(headingDeg + o);
      const nx = pos.x + Math.sin(h) * len;
      const ny = pos.y + Math.cos(h) * len;
      if (walkable.clear(f, pos.x, pos.y, nx, ny, avoidSteps)) {
        pos.x = nx;
        pos.y = ny;
        return o;
      }
    }
    return null;
  }

  function nearestLeg() {
    let best = null;
    for (const l of route.legs) {
      if (l.floorId !== pos.floorId || l.length < 2) continue;
      const pr = projectOnLeg(l, pos.x, pos.y);
      if (!best || pr.d < best.pr.d) best = { l, pr };
    }
    return best;
  }

  /** Pull the estimate toward the route while the walker follows it. */
  function match(headingDeg, len) {
    const m = route && nearestLeg();
    if (!m) return 0;
    const l = m.l;
    const pr = m.pr;
    const ahead = pointAlong(l, Math.min(l.start + l.length, pr.along + 1.5));
    const back = pointAlong(l, Math.max(l.start, pr.along - 1.5));
    if (Math.hypot(ahead.x - back.x, ahead.y - back.y) < 1) return 0;
    const dir = wrap360((Math.atan2(ahead.x - back.x, ahead.y - back.y) * 180) / Math.PI);
    const diff = angleDiff(dir, headingDeg);
    if (pr.d > 6 || Math.abs(diff) > 40) {
      away++;
      if (away > 3) matched = 0;
      return 0;
    }
    away = 0;
    matched++;
    if (matched < 3) return 0;
    // Lateral correction, never through a wall.
    const k = Math.min(0.25, 0.12 + matched * 0.01);
    const nx = pos.x + (pr.x - pos.x) * k;
    const ny = pos.y + (pr.y - pos.y) * k;
    if (walkable.clear(pos.floorId, pos.x, pos.y, nx, ny, avoidSteps)) {
      pos.x = nx;
      pos.y = ny;
    }
    // Correct slow heading drift only on straight stretches.
    const far = pointAlong(l, Math.min(l.start + l.length, pr.along + 6));
    if (l.start + l.length - pr.along < 6 || Math.abs(angleDiff(far.headingDeg, dir)) > 15) return 0;
    return Math.max(-2.5, Math.min(2.5, diff * 0.08)) * Math.min(1, len / 0.6);
  }

  function step(len, headingDeg, t) {
    if (!pos) return null;
    const o = move(headingDeg, len);
    const moved = o != null;
    let headingFix = match(headingDeg, len);
    // Sliding along a corridor wall also hints at the true heading.
    if (!headingFix && moved && o !== 0 && Math.abs(o) <= 30) headingFix = o * 0.04;
    sinceFix += matched >= 3 ? len * 0.6 : len;
    pos.headingFix = headingFix;
    pos.headingDeg = wrap360(headingDeg + headingFix);
    pos.t = t || 0;
    pos.source = "pdr";
    pos.accuracyM = Math.min(25, 2 + sinceFix * (moved ? 0.08 : 0.12));
    pos.state = pos.accuracyM > 10 || sinceFix > 80 ? "low" : "tracking";
    return pos;
  }

  function beacon(est, t) {
    if (!est) return pos;
    if (!pos || pos.floorId !== est.floorId) return fix(Object.assign({}, est, { headingDeg: pos ? pos.headingDeg : 0 }), "ble", t);
    const k = 0.3;
    const s = snap(pos.floorId, pos.x + (est.x - pos.x) * k, pos.y + (est.y - pos.y) * k);
    if (s) {
      pos.x = s.x;
      pos.y = s.y;
    }
    sinceFix *= 0.7;
    pos.accuracyM = Math.min(pos.accuracyM, est.accuracyM);
    pos.source = "fused";
    pos.state = "tracking";
    pos.t = t || 0;
    pos.headingFix = 0;
    return pos;
  }

  function set(p) {
    pos = Object.assign({ headingFix: 0 }, p);
    if (p.source === "manual") sinceFix = 0;
    return pos;
  }

  return {
    fix,
    step,
    beacon,
    set,
    setRoute: (r) => { route = r || null; matched = 0; away = 0; },
    get: () => pos,
    clear: () => { pos = null; },
    setAvoidSteps: (v) => { avoidSteps = !!v; }
  };
}

module.exports = { createPositioner, parseAnchorCode };

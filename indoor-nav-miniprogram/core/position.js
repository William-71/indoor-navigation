/**
 * core/position.js — keep a live position on walkable space.
 *
 * Output: { t, floorId, x, y, headingDeg, accuracyM, source, state }
 */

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

  function snap(floorId, x, y) {
    return walkable.nearest(floorId, x, y, 8, avoidSteps) || walkable.nearest(floorId, x, y, 20, false);
  }

  function fix(p, source, t) {
    const s = snap(p.floorId, p.x, p.y);
    if (!s) return null;
    sinceFix = 0;
    pos = {
      t: t || 0,
      floorId: p.floorId,
      x: s.x,
      y: s.y,
      headingDeg: p.headingDeg != null ? p.headingDeg : pos ? pos.headingDeg : 0,
      accuracyM: p.accuracyM || 2,
      source: source || "anchor",
      state: "tracking"
    };
    return pos;
  }

  function step(len, headingDeg, t) {
    if (!pos) return null;
    const f = pos.floorId;
    // Try the measured heading first, then slide along nearby directions.
    const offsets = [0, 15, -15, 30, -30, 45, -45, 60, -60];
    let moved = false;
    for (const o of offsets) {
      const h = rad(headingDeg + o);
      const nx = pos.x + Math.sin(h) * len;
      const ny = pos.y + Math.cos(h) * len;
      if (walkable.clear(f, pos.x, pos.y, nx, ny, avoidSteps)) {
        pos.x = nx;
        pos.y = ny;
        moved = true;
        break;
      }
    }
    sinceFix += len;
    pos.headingDeg = headingDeg;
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
    return pos;
  }

  function set(p) {
    pos = Object.assign({}, p);
    return pos;
  }

  return {
    fix,
    step,
    beacon,
    set,
    get: () => pos,
    clear: () => { pos = null; },
    setAvoidSteps: (v) => { avoidSteps = !!v; }
  };
}

module.exports = { createPositioner, parseAnchorCode };

/**
 * core/viewport.js — pan and zoom state between venue meters and screen pixels.
 *
 * view.cx, view.cy is the venue point shown at view.ox, view.oy on screen.
 * view.scale is pixels per meter. view.angle rotates the map (radians).
 */

function createView(opts) {
  const o = opts || {};
  return {
    width: o.width || 375,
    height: o.height || 667,
    ox: o.ox != null ? o.ox : (o.width || 375) / 2,
    oy: o.oy != null ? o.oy : (o.height || 667) / 2,
    cx: 0,
    cy: 0,
    scale: 1,
    minScale: 0.5,
    maxScale: 40,
    angle: o.angle || 0,
    limits: null
  };
}

function rotate(view, x, y) {
  const c = Math.cos(view.angle);
  const s = Math.sin(view.angle);
  return [x * c - y * s, x * s + y * c];
}

function unrotate(view, x, y) {
  const c = Math.cos(view.angle);
  const s = Math.sin(view.angle);
  return [x * c + y * s, -x * s + y * c];
}

function toScreen(view, x, y) {
  const r = rotate(view, x - view.cx, y - view.cy);
  return [view.ox + r[0] * view.scale, view.oy - r[1] * view.scale];
}

function toWorld(view, sx, sy) {
  const r = unrotate(view, (sx - view.ox) / view.scale, (view.oy - sy) / view.scale);
  return [view.cx + r[0], view.cy + r[1]];
}

/** Affine matrix [a, b, c, d, e, f] mapping venue meters to screen pixels. */
function matrix(view) {
  const c = Math.cos(view.angle) * view.scale;
  const s = Math.sin(view.angle) * view.scale;
  const a = c;
  const b = -s;
  const cc = -s;
  const d = -c;
  return [a, b, cc, d, view.ox - a * view.cx - cc * view.cy, view.oy - b * view.cx - d * view.cy];
}

function clampCenter(view) {
  const l = view.limits;
  if (!l) return;
  view.cx = Math.min(l.maxX, Math.max(l.minX, view.cx));
  view.cy = Math.min(l.maxY, Math.max(l.minY, view.cy));
}

function panBy(view, dx, dy) {
  const r = unrotate(view, dx / view.scale, -dy / view.scale);
  view.cx -= r[0];
  view.cy -= r[1];
  clampCenter(view);
}

/** Zoom by factor while keeping the venue point under (sx, sy) fixed. */
function zoomAt(view, factor, sx, sy) {
  const px = sx == null ? view.ox : sx;
  const py = sy == null ? view.oy : sy;
  const before = toWorld(view, px, py);
  view.scale = Math.min(view.maxScale, Math.max(view.minScale, view.scale * factor));
  const after = toWorld(view, px, py);
  view.cx += before[0] - after[0];
  view.cy += before[1] - after[1];
  clampCenter(view);
}

/** Fit a set of venue points inside the screen rectangle area. */
function fitPoints(view, points, area) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    const r = rotate(view, p[0], p[1]);
    if (r[0] < minX) minX = r[0];
    if (r[0] > maxX) maxX = r[0];
    if (r[1] < minY) minY = r[1];
    if (r[1] > maxY) maxY = r[1];
  }
  const w = Math.max(1, maxX - minX);
  const h = Math.max(1, maxY - minY);
  const scale = Math.min(area.width / w, area.height / h);
  const c = unrotate(view, (minX + maxX) / 2, (minY + maxY) / 2);
  view.ox = area.x + area.width / 2;
  view.oy = area.y + area.height / 2;
  view.cx = c[0];
  view.cy = c[1];
  view.scale = scale;
  view.fitScale = scale;
  view.minScale = scale * 0.7;
  view.maxScale = Math.max(scale * 8, 16);
  return scale;
}

/** Dominant wall direction of a set of rings, folded into [-45°, 45°). */
function dominantAngle(rings) {
  const bins = new Array(90).fill(0);
  const edges = [];
  for (const r of rings) {
    const pts = r.exterior;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len = Math.hypot(dx, dy);
      if (len < 1) continue;
      let deg = (Math.atan2(dy, dx) * 180) / Math.PI;
      deg = ((deg % 90) + 90) % 90;
      bins[Math.floor(deg) % 90] += len;
      edges.push([deg, len]);
    }
  }
  let best = 0;
  let bestW = -1;
  for (let i = 0; i < 90; i++) {
    const w = bins[(i + 89) % 90] + bins[i] + bins[(i + 1) % 90];
    if (w > bestW) {
      bestW = w;
      best = i;
    }
  }
  let sum = 0;
  let weight = 0;
  for (const e of edges) {
    let diff = e[0] - (best + 0.5);
    if (diff > 45) diff -= 90;
    if (diff < -45) diff += 90;
    if (Math.abs(diff) <= 2) {
      sum += diff * e[1];
      weight += e[1];
    }
  }
  let deg = best + 0.5 + (weight ? sum / weight : 0);
  if (deg >= 45) deg -= 90;
  return (deg * Math.PI) / 180;
}

module.exports = { createView, toScreen, toWorld, matrix, panBy, zoomAt, fitPoints, dominantAngle };

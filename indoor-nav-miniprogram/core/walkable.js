/**
 * core/walkable.js — per-floor occupancy grid of walkable space.
 */

const CELL = 0.4;
const WALK = 1;
const STEPS = 2;

function fillRings(grid, rings, value) {
  for (const r of rings) {
    const all = [r.exterior].concat(r.holes);
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of r.exterior) {
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
    const j0 = Math.max(0, Math.floor((minY - grid.y0) / CELL));
    const j1 = Math.min(grid.h - 1, Math.ceil((maxY - grid.y0) / CELL));
    for (let j = j0; j <= j1; j++) {
      const y = grid.y0 + (j + 0.5) * CELL;
      const xs = [];
      for (const ring of all) {
        for (let i = 0, k = ring.length - 1; i < ring.length; k = i++) {
          const a = ring[i];
          const b = ring[k];
          if ((a[1] > y) !== (b[1] > y)) xs.push(a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
        }
      }
      xs.sort((m, n) => m - n);
      for (let t = 0; t + 1 < xs.length; t += 2) {
        const i0 = Math.max(0, Math.ceil((xs[t] - grid.x0) / CELL - 0.5));
        const i1 = Math.min(grid.w - 1, Math.floor((xs[t + 1] - grid.x0) / CELL - 0.5));
        for (let i = i0; i <= i1; i++) grid.cells[j * grid.w + i] = value;
      }
    }
  }
}

function createWalkable(venue) {
  const cache = {};
  const byFloor = {};
  for (const u of venue.units) {
    if (!u.walkable) continue;
    (byFloor[u.floorId] = byFloor[u.floorId] || []).push(u);
  }
  const nodesByFloor = {};
  for (const n of venue.nodes) (nodesByFloor[n.floorId] = nodesByFloor[n.floorId] || []).push(n);

  function grid(floorId) {
    if (cache[floorId]) return cache[floorId];
    const b = venue.bounds;
    const g = {
      x0: b.minX - 2,
      y0: b.minY - 2,
      w: Math.ceil((b.maxX - b.minX + 4) / CELL),
      h: Math.ceil((b.maxY - b.minY + 4) / CELL)
    };
    g.cells = new Uint8Array(g.w * g.h);
    const units = byFloor[floorId] || [];
    for (const u of units) if (u.category !== "steps") fillRings(g, u.rings, WALK);
    for (const u of units) if (u.category === "steps") fillRings(g, u.rings, STEPS);
    // Doorways and facility entrances sit on the boundary of walkable space.
    for (const n of nodesByFloor[floorId] || []) {
      const c = cellOf(g, n.x, n.y);
      if (c >= 0 && !g.cells[c]) g.cells[c] = WALK;
    }
    cache[floorId] = g;
    return g;
  }

  function cellOf(g, x, y) {
    const i = Math.floor((x - g.x0) / CELL);
    const j = Math.floor((y - g.y0) / CELL);
    if (i < 0 || j < 0 || i >= g.w || j >= g.h) return -1;
    return j * g.w + i;
  }

  function at(floorId, x, y) {
    const g = grid(floorId);
    const c = cellOf(g, x, y);
    return c < 0 ? 0 : g.cells[c];
  }

  function isWalkable(floorId, x, y, avoidSteps) {
    const v = at(floorId, x, y);
    return v === WALK || (v === STEPS && !avoidSteps);
  }

  /** True when the straight segment stays on walkable cells. */
  function clear(floorId, ax, ay, bx, by, avoidSteps) {
    const len = Math.hypot(bx - ax, by - ay);
    const n = Math.max(1, Math.ceil(len / (CELL * 0.75)));
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      if (!isWalkable(floorId, ax + (bx - ax) * t, ay + (by - ay) * t, avoidSteps)) return false;
    }
    return true;
  }

  /** Like clear, but also keeps a margin from walls along the middle of the segment. */
  function roomy(floorId, ax, ay, bx, by, avoidSteps) {
    const len = Math.hypot(bx - ax, by - ay);
    if (len < 2) return clear(floorId, ax, ay, bx, by, avoidSteps);
    const g = grid(floorId);
    const nx = (-(by - ay) / len) * 0.45;
    const ny = ((bx - ax) / len) * 0.45;
    const n = Math.ceil(len / (CELL * 0.75));
    const ok = (x, y) => {
      const c = cellOf(g, x, y);
      const v = c < 0 ? 0 : g.cells[c];
      return v === WALK || (v === STEPS && !avoidSteps);
    };
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const x = ax + (bx - ax) * t;
      const y = ay + (by - ay) * t;
      if (!ok(x, y)) return false;
      const s = t * len;
      if (s > 1 && len - s > 1 && (!ok(x + nx, y + ny) || !ok(x - nx, y - ny))) return false;
    }
    return true;
  }

  function nearest(floorId, x, y, maxDist, avoidSteps) {
    if (isWalkable(floorId, x, y, avoidSteps)) return { x, y, d: 0 };
    const g = grid(floorId);
    const r = Math.ceil((maxDist || 6) / CELL);
    const ci = Math.floor((x - g.x0) / CELL);
    const cj = Math.floor((y - g.y0) / CELL);
    let best = null;
    for (let j = cj - r; j <= cj + r; j++) {
      if (j < 0 || j >= g.h) continue;
      for (let i = ci - r; i <= ci + r; i++) {
        if (i < 0 || i >= g.w) continue;
        const v = g.cells[j * g.w + i];
        if (!v || (avoidSteps && v === STEPS)) continue;
        const px = g.x0 + (i + 0.5) * CELL;
        const py = g.y0 + (j + 0.5) * CELL;
        const d = Math.hypot(px - x, py - y);
        if (d <= (maxDist || 6) && (!best || d < best.d)) best = { x: px, y: py, d };
      }
    }
    return best;
  }

  return { isWalkable, clear, roomy, nearest, at };
}

module.exports = { createWalkable, CELL };

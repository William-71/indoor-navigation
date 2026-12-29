/**
 * core/sim.js — simulated walk along a route for demos away from the venue.
 */
const { pointAlong, projectOnLeg, bearing } = require("./route.js");

function createSimulator(route, venue, opts) {
  const o = Object.assign({ speed: 3 }, opts, { venue });
  let legIndex = 0;
  let along = 0;
  let detour = null;
  let waiting = false;

  function pos(t) {
    const l = route.legs[legIndex];
    const p = detour ? detour : pointAlong(l, along);
    return { t, floorId: l.floorId, x: p.x, y: p.y, headingDeg: p.headingDeg, accuracyM: 2, source: "sim", state: "tracking" };
  }

  function tick(dt, t) {
    const l = route.legs[legIndex];
    if (detour) {
      let left = o.speed * dt;
      while (left > 0 && detour.path.length) {
        const q = detour.path[0];
        const d = Math.hypot(q.x - detour.x, q.y - detour.y);
        if (d > 0.01) detour.headingDeg = bearing(detour.x, detour.y, q.x, q.y);
        if (d <= left) {
          detour.x = q.x;
          detour.y = q.y;
          detour.path.shift();
          left -= d;
        } else {
          detour.x += ((q.x - detour.x) / d) * left;
          detour.y += ((q.y - detour.y) / d) * left;
          left = 0;
        }
      }
      return pos(t);
    }
    if (!waiting) {
      along = Math.min(l.start + l.length, along + o.speed * dt);
      if (l.ride && along >= l.start + l.length) waiting = true;
    }
    return pos(t);
  }

  /** Leave the route along the graph toward a point well away from it. */
  function goOffRoute() {
    const l = route.legs[legIndex];
    const p = pointAlong(l, along);
    const nodes = o.venue.nodes;
    const adj = {};
    for (const e of o.venue.edges) {
      const a = nodes[e.from];
      const b = nodes[e.to];
      if (a.floorId !== l.floorId || b.floorId !== l.floorId || a.category !== "walkway" || b.category !== "walkway") continue;
      (adj[a.id] = adj[a.id] || []).push(b.id);
      (adj[b.id] = adj[b.id] || []).push(a.id);
    }
    const ids = Object.keys(adj).map(Number);
    if (!ids.length) return false;
    const start = ids.reduce((m, i) => (Math.hypot(nodes[i].x - p.x, nodes[i].y - p.y) < Math.hypot(nodes[m].x - p.x, nodes[m].y - p.y) ? i : m));
    // Walk away from the route as directly as the corridors allow.
    const away = {};
    const off = (i) => (away[i] != null ? away[i] : (away[i] = projectOnLeg(l, nodes[i].x, nodes[i].y).d));
    const prev = { [start]: -1 };
    const cost = { [start]: 0 };
    const open = [start];
    const closed = {};
    let goal = start;
    let far = 0;
    while (open.length) {
      let bi = 0;
      for (let k = 1; k < open.length; k++) if (cost[open[k]] < cost[open[bi]]) bi = k;
      const u = open.splice(bi, 1)[0];
      if (closed[u]) continue;
      closed[u] = true;
      const d = off(u);
      if (d > far) { far = d; goal = u; }
      if (far > 20 || cost[u] > 80) break;
      for (const v of adj[u]) {
        const len = Math.hypot(nodes[v].x - nodes[u].x, nodes[v].y - nodes[u].y);
        const c = cost[u] + len * (off(v) < 6 ? 3 : 1);
        if (cost[v] != null && cost[v] <= c) continue;
        cost[v] = c;
        prev[v] = u;
        open.push(v);
      }
    }
    if (far < 8) return false;
    const path = [];
    for (let v = goal; v !== -1; v = prev[v]) path.unshift({ x: nodes[v].x, y: nodes[v].y });
    detour = { x: p.x, y: p.y, headingDeg: p.headingDeg, path };
    waiting = false;
    return true;
  }

  function nextFloor() {
    if (legIndex + 1 >= route.legs.length) return false;
    legIndex++;
    along = route.legs[legIndex].start;
    waiting = false;
    detour = null;
    return true;
  }

  function seek(index, x, y) {
    legIndex = index;
    along = projectOnLeg(route.legs[index], x, y).along;
    waiting = false;
    detour = null;
  }

  return { tick, pos, goOffRoute, nextFloor, seek, isWaiting: () => waiting, isOffRoute: () => !!detour, detourDone: () => !!detour && !detour.path.length };
}

module.exports = { createSimulator };

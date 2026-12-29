/**
 * core/route.js — route planning on the venue graph.
 */

const MODES = {
  shortest: { speed: 1.25, avoid: [], wait: { lift: 30, escalator: 14, stairs: 25 }, factor: { stairs: 5, steps: 1.5, escalator: 1, lift: 1 } },
  accessible: { speed: 0.9, avoid: ["stairs", "steps", "escalator"], wait: { lift: 45 }, factor: { ramp: 1.3 } }
};

const FACILITY = { lift: "升降机", escalator: "扶手电梯", stairs: "楼梯" };

function Heap() {
  this.items = [];
}
Heap.prototype.push = function (cost, id) {
  const a = this.items;
  a.push([cost, id]);
  let i = a.length - 1;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (a[p][0] <= a[i][0]) break;
    const t = a[p]; a[p] = a[i]; a[i] = t;
    i = p;
  }
};
Heap.prototype.pop = function () {
  const a = this.items;
  const top = a[0];
  const last = a.pop();
  if (a.length) {
    a[0] = last;
    let i = 0;
    for (;;) {
      const l = 2 * i + 1;
      const r = l + 1;
      let m = i;
      if (l < a.length && a[l][0] < a[m][0]) m = l;
      if (r < a.length && a[r][0] < a[m][0]) m = r;
      if (m === i) break;
      const t = a[m]; a[m] = a[i]; a[i] = t;
      i = m;
    }
  }
  return top;
};

function createRouter(venue, walkable) {
  const nodes = venue.nodes;
  const adj = nodes.map(() => []);
  venue.edges.forEach((e, i) => {
    adj[e.from].push({ to: e.to, e: i });
    if (!e.oneway) adj[e.to].push({ to: e.from, e: i });
  });
  const floors = {};
  for (const f of venue.floors) floors[f.id] = f;
  const walkNodes = {};
  for (const n of nodes) {
    if (n.category === "walkway") (walkNodes[n.floorId] = walkNodes[n.floorId] || []).push(n);
  }
  const placesByFloor = {};
  for (const p of venue.places) (placesByFloor[p.floorId] = placesByFloor[p.floorId] || []).push(p);

  function allowed(e, mode, closed) {
    const m = MODES[mode];
    if (closed && e.connectorId != null && closed.indexOf(e.connectorId) >= 0) return false;
    if (mode === "accessible") {
      if (m.avoid.indexOf(e.kind) >= 0 || e.access === "blocked") return false;
    }
    return true;
  }

  function cost(e, mode) {
    const m = MODES[mode];
    const f = m.factor[e.kind] || 1;
    let c = (e.meters / m.speed) * f;
    if (e.access === "unknown") c *= 1.5;
    return c;
  }

  function nearestNode(floorId, x, y, mode) {
    const list = (walkNodes[floorId] || [])
      .map((n) => ({ n, d: Math.hypot(n.x - x, n.y - y) }))
      .sort((a, b) => a.d - b.d);
    for (const c of list.slice(0, 12)) {
      if (walkable.clear(floorId, x, y, c.n.x, c.n.y, mode === "accessible")) return c.n;
    }
    return list.length ? list[0].n : null;
  }

  function dijkstra(start, goal, mode, closed) {
    const dist = new Float64Array(nodes.length).fill(Infinity);
    const prev = new Int32Array(nodes.length).fill(-1);
    const prevEdge = new Int32Array(nodes.length).fill(-1);
    const heap = new Heap();
    dist[start] = 0;
    heap.push(0, start);
    while (heap.items.length) {
      const [d, u] = heap.pop();
      if (d > dist[u]) continue;
      if (u === goal) break;
      const inEdge = prevEdge[u] >= 0 ? venue.edges[prevEdge[u]] : null;
      for (const { to, e: ei } of adj[u]) {
        const e = venue.edges[ei];
        if (!allowed(e, mode, closed)) continue;
        // Do not pass through another shop's doorway.
        if (nodes[to].category === "door" && to !== goal) continue;
        let c = cost(e, mode);
        if (e.connectorId != null && !(inEdge && inEdge.connectorId === e.connectorId)) {
          c += MODES[mode].wait[e.kind] || 0;
        }
        const nd = d + c;
        if (nd < dist[to]) {
          dist[to] = nd;
          prev[to] = u;
          prevEdge[to] = ei;
          heap.push(nd, to);
        }
      }
    }
    if (dist[goal] === Infinity) return null;
    const path = [];
    const edges = [];
    for (let v = goal; v !== -1; v = prev[v]) {
      path.push(v);
      if (prevEdge[v] >= 0) edges.push(venue.edges[prevEdge[v]]);
      if (v === start) break;
    }
    path.reverse();
    edges.reverse();
    return { path, edges, seconds: dist[goal] };
  }

  function endpoint(ref, mode) {
    if (ref.placeId != null) {
      const p = venue.places[ref.placeId];
      if (!p) return null;
      return { floorId: p.floorId, nodeId: p.nodeId, x: p.x, y: p.y, label: p.label, placeId: p.id };
    }
    const n = nearestNode(ref.floorId, ref.x, ref.y, mode);
    if (!n) return null;
    return { floorId: ref.floorId, nodeId: n.id, x: ref.x, y: ref.y, label: ref.label || "我的位置", free: true };
  }

  function smooth(floorId, pts, mode) {
    if (pts.length <= 2) return pts;
    const avoid = mode === "accessible";
    const out = [pts[0]];
    let i = 0;
    while (i < pts.length - 1) {
      let j = i + 1;
      // Extend while the straight line stays clear and keeps the same kind.
      for (let k = i + 2; k < pts.length && k - i < 40; k++) {
        if (pts[k].kind !== pts[i + 1].kind) break;
        if (!walkable.clear(floorId, pts[i].x, pts[i].y, pts[k].x, pts[k].y, avoid || pts[i + 1].kind !== "steps")) break;
        j = k;
      }
      out.push(pts[j]);
      i = j;
    }
    return out;
  }

  function landmark(floorId, x, y, exclude, exclude2) {
    let best = null;
    let bd = 9;
    for (const p of placesByFloor[floorId] || []) {
      if (p.id === exclude || p.id === exclude2 || p.kind === "restroom" || p.label === "餐饮" || p.label === "小食") continue;
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < bd) { bd = d; best = p; }
    }
    return best ? best.label : "";
  }

  function plan(fromRef, toRef, mode, closed) {
    mode = MODES[mode] ? mode : "shortest";
    const a = endpoint(fromRef, mode);
    const b = endpoint(toRef, mode);
    if (!a || !b) return fail("请先选择起点和终点");
    if (a.nodeId == null) return fail(a.label + " 在地图数据里没有可用的入口，无法规划路线");
    if (b.nodeId == null) return fail(b.label + " 在地图数据里没有可用的入口，无法规划路线");
    if (a.nodeId === b.nodeId && !a.free) return fail("起点和终点是同一个地点");

    const res = dijkstra(a.nodeId, b.nodeId, mode, closed);
    if (!res) {
      if (mode === "accessible" && dijkstra(a.nodeId, b.nodeId, "shortest", closed)) {
        return fail("没有找到无障碍路线：从 " + a.label + " 到 " + b.label + " 只能经过楼梯、台阶或扶手电梯。可以改用最短路线，或到顾客服务中心求助。");
      }
      return fail(a.label + " 和 " + b.label + " 之间在当前地图数据里没有连通的通道。");
    }

    // Split into same-floor legs joined by facility rides.
    const legs = [];
    let leg = null;
    const first = nodes[res.path[0]];
    leg = { floorId: first.floorId, pts: [] };
    if (a.free) leg.pts.push({ x: a.x, y: a.y, kind: "walk" });
    leg.pts.push({ x: first.x, y: first.y, kind: "walk" });
    for (let i = 0; i < res.edges.length; i++) {
      const e = res.edges[i];
      const n = nodes[res.path[i + 1]];
      if (e.connectorId != null) {
        const prevEdge = i > 0 ? res.edges[i - 1] : null;
        if (prevEdge && prevEdge.connectorId === e.connectorId) {
          const ride = legs[legs.length - 1].ride;
          ride.to = n.floorId;
          ride.meters += e.meters;
          leg.floorId = n.floorId;
        } else {
          leg.ride = { kind: e.kind, connectorId: e.connectorId, from: leg.floorId, to: n.floorId, meters: e.meters };
          legs.push(leg);
          leg = { floorId: n.floorId, pts: [] };
        }
        leg.pts = [{ x: n.x, y: n.y, kind: "walk" }];
        continue;
      }
      leg.pts.push({ x: n.x, y: n.y, kind: e.kind === "steps" ? "steps" : e.kind === "ramp" ? "ramp" : "walk" });
    }
    legs.push(leg);

    let total = 0;
    for (const l of legs) {
      l.points = smooth(l.floorId, l.pts, mode).map((p) => ({ x: p.x, y: p.y, kind: p.kind }));
      delete l.pts;
      l.start = total;
      l.cum = [0];
      for (let i = 1; i < l.points.length; i++) {
        const p = l.points[i - 1];
        const q = l.points[i];
        l.cum.push(l.cum[i - 1] + Math.hypot(q.x - p.x, q.y - p.y));
      }
      l.length = l.cum[l.cum.length - 1];
      total += l.length;
    }

    const steps = buildSteps(legs, b, a.placeId);
    const changes = legs.filter((l) => l.ride).length;
    const seconds = Math.round(res.seconds);
    return {
      ok: true,
      mode,
      from: a,
      to: b,
      legs,
      steps,
      meters: Math.round(total),
      seconds,
      floorChanges: changes,
      note: mode === "accessible" ? "无障碍情况根据地图推断，未经现场核实" : ""
    };
  }

  function buildSteps(legs, dest, fromId) {
    const steps = [];
    legs.forEach((leg, li) => {
      const pts = leg.points;
      // Turns are found on a coarser version of the line to skip small kinks.
      const coarse = coarsen(pts, leg.cum);
      let segStart = 0;
      for (let i = 1; i < coarse.length - 1; i++) {
        const p0 = coarse[i - 1];
        const p1 = coarse[i];
        const p2 = coarse[i + 1];
        const h1 = Math.atan2(p1.y - p0.y, p1.x - p0.x);
        const h2 = Math.atan2(p2.y - p1.y, p2.x - p1.x);
        let turn = ((h2 - h1) * 180) / Math.PI;
        turn = ((turn + 540) % 360) - 180;
        if (Math.abs(turn) < 45) continue;
        const at = p1.d;
        if (at - segStart < 6 || leg.length - at < 4) continue;
        const dir = turn > 0 ? "left" : "right";
        const mark = landmark(leg.floorId, p1.x, p1.y, dest.placeId, fromId);
        const word = dir === "left" ? "左转" : "右转";
        steps.push({
          type: dir, leg: li, floorId: leg.floorId, at: leg.start + at, x: p1.x, y: p1.y,
          instruction: (mark ? "在" + mark + "附近" : "前方") + word,
          detail: "直行 " + Math.round(at - segStart) + " 米后" + word
        });
        segStart = at;
      }
      const end = pts[pts.length - 1];
      if (leg.ride) {
        const r = leg.ride;
        const up = floors[r.to].ordinal > floors[r.from].ordinal;
        const name = FACILITY[r.kind];
        const verb = r.kind === "stairs" ? (up ? "走楼梯上到 " : "走楼梯下到 ") : "乘" + name + "到 ";
        steps.push({
          type: r.kind, leg: li, floorId: leg.floorId, at: leg.start + leg.length, x: end.x, y: end.y,
          toFloor: r.to, instruction: verb + r.to,
          detail: "直行 " + Math.round(leg.length - segStart) + " 米到" + name + "，从 " + r.from + " 到 " + r.to
        });
      } else {
        steps.push({
          type: "arrive", leg: li, floorId: leg.floorId, at: leg.start + leg.length, x: end.x, y: end.y,
          instruction: "到达" + dest.label,
          detail: "直行 " + Math.round(leg.length - segStart) + " 米到达"
        });
      }
    });
    return steps;
  }

  return { plan, nearestNode };
}

function coarsen(pts, cum) {
  if (pts.length <= 2) return pts.map((p, i) => ({ x: p.x, y: p.y, d: cum[i] }));
  const out = [{ x: pts[0].x, y: pts[0].y, d: 0 }];
  for (let i = 1; i < pts.length - 1; i++) {
    const last = out[out.length - 1];
    if (cum[i] - last.d >= 5) out.push({ x: pts[i].x, y: pts[i].y, d: cum[i] });
  }
  const n = pts.length - 1;
  if (out.length > 1 && cum[n] - out[out.length - 1].d < 2) out.pop();
  out.push({ x: pts[n].x, y: pts[n].y, d: cum[n] });
  return out;
}

function fail(reason) {
  return { ok: false, reason };
}

/** Project a point onto one leg of a route. */
function projectOnLeg(leg, x, y) {
  let best = { d: Infinity, along: leg.start, x: leg.points[0].x, y: leg.points[0].y, seg: 0 };
  if (leg.points.length === 1) {
    best.d = Math.hypot(x - best.x, y - best.y);
    return best;
  }
  for (let i = 1; i < leg.points.length; i++) {
    const a = leg.points[i - 1];
    const b = leg.points[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / L)) : 0;
    const px = a.x + dx * t;
    const py = a.y + dy * t;
    const d = Math.hypot(x - px, y - py);
    if (d < best.d) best = { d, along: leg.start + leg.cum[i - 1] + (leg.cum[i] - leg.cum[i - 1]) * t, x: px, y: py, seg: i - 1 };
  }
  return best;
}

function pointAlong(leg, along) {
  const d = Math.max(0, Math.min(leg.length, along - leg.start));
  for (let i = 1; i < leg.points.length; i++) {
    if (leg.cum[i] >= d) {
      const a = leg.points[i - 1];
      const b = leg.points[i];
      const seg = leg.cum[i] - leg.cum[i - 1];
      const t = seg ? (d - leg.cum[i - 1]) / seg : 0;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, headingDeg: bearing(a.x, a.y, b.x, b.y) };
    }
  }
  const p = leg.points[leg.points.length - 1];
  return { x: p.x, y: p.y, headingDeg: 0 };
}

/** Bearing in degrees, 0 = +y, clockwise. */
function bearing(ax, ay, bx, by) {
  return ((Math.atan2(bx - ax, by - ay) * 180) / Math.PI + 360) % 360;
}

module.exports = { createRouter, projectOnLeg, pointAlong, bearing, MODES };

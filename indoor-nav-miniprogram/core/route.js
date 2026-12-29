/**
 * core/route.js — route planning on the venue graph.
 */

const MODES = {
  shortest: { speed: 1.25, avoid: [], wait: { lift: 18, escalator: 15, stairs: 20 }, factor: { stairs: 4, steps: 1.3, escalator: 1, lift: 1 } },
  accessible: { speed: 0.9, avoid: ["stairs", "steps", "escalator"], wait: { lift: 45 }, factor: {} }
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

  const placesByFloor = {};
  for (const p of venue.places) (placesByFloor[p.floorId] = placesByFloor[p.floorId] || []).push(p);

  // Places outside the main connected network cannot be routed to.
  const comp = new Int32Array(nodes.length).fill(-1);
  const sizes = [];
  for (let i = 0; i < nodes.length; i++) {
    if (comp[i] >= 0) continue;
    const c = sizes.length;
    const stack = [i];
    comp[i] = c;
    let n = 0;
    while (stack.length) {
      const u = stack.pop();
      n++;
      for (const x of adj[u]) if (comp[x.to] < 0) { comp[x.to] = c; stack.push(x.to); }
    }
    sizes.push(n);
  }
  const mainComp = sizes.indexOf(Math.max.apply(null, sizes));
  const reachable = (p) => p.nodeId != null && comp[p.nodeId] === mainComp;
  for (const n of nodes) {
    if (n.category === "walkway" && comp[n.id] === mainComp) (walkNodes[n.floorId] = walkNodes[n.floorId] || []).push(n);
  }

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

  function nearNodes(floorId, x, y, mode) {
    const list = (walkNodes[floorId] || [])
      .map((n) => ({ n, d: Math.hypot(n.x - x, n.y - y) }))
      .sort((a, b) => a.d - b.d);
    const out = list.slice(0, 16).filter((c) => walkable.clear(floorId, x, y, c.n.x, c.n.y, mode === "accessible")).slice(0, 6);
    return out.length ? out : list.slice(0, 1);
  }

  function nearestNode(floorId, x, y, mode) {
    const c = nearNodes(floorId, x, y, mode)[0];
    return c ? c.n : null;
  }

  // Each node has two states: reached on foot (2i) or reached riding a
  // facility (2i + 1). Only the riding state continues on that facility
  // without paying the wait again.
  function dijkstra(start, goal, mode, closed, seeds) {
    const N = nodes.length * 2;
    const dist = new Float64Array(N).fill(Infinity);
    const prev = new Int32Array(N).fill(-1);
    const prevEdge = new Int32Array(N).fill(-1);
    const heap = new Heap();
    const roots = seeds || [{ id: start, cost: 0 }];
    for (const s of roots) {
      dist[s.id * 2] = s.cost;
      heap.push(s.cost, s.id * 2);
    }
    let end = -1;
    while (heap.items.length) {
      const top = heap.pop();
      const d = top[0];
      const st = top[1];
      if (d > dist[st]) continue;
      const u = st >> 1;
      if (u === goal) { end = st; break; }
      const riding = st & 1 ? venue.edges[prevEdge[st]].connectorId : null;
      for (const x of adj[u]) {
        const to = x.to;
        const e = venue.edges[x.e];
        if (!allowed(e, mode, closed)) continue;
        // Do not pass through another shop's doorway.
        if (nodes[to].category === "door" && to !== goal) continue;
        let c = cost(e, mode);
        let ns = to * 2;
        if (e.connectorId != null) {
          ns += 1;
          if (riding !== e.connectorId) c += MODES[mode].wait[e.kind] || 0;
        }
        const nd = d + c;
        if (nd < dist[ns]) {
          dist[ns] = nd;
          prev[ns] = st;
          prevEdge[ns] = x.e;
          heap.push(nd, ns);
        }
      }
    }
    if (end < 0) return null;
    const path = [];
    const edges = [];
    for (let v = end; v !== -1; v = prev[v]) {
      path.push(v >> 1);
      if (prevEdge[v] >= 0) edges.push(venue.edges[prevEdge[v]]);
    }
    path.reverse();
    edges.reverse();
    return { path, edges, seconds: dist[end] };
  }

  function endpoint(ref, mode) {
    if (ref.placeId != null) {
      const p = venue.places[ref.placeId];
      if (!p) return null;
      return { floorId: p.floorId, nodeId: p.nodeId, x: p.x, y: p.y, label: p.label, placeId: p.id };
    }
    const near = nearNodes(ref.floorId, ref.x, ref.y, mode);
    if (!near.length) return null;
    const speed = MODES[mode].speed;
    return {
      floorId: ref.floorId, nodeId: near[0].n.id, x: ref.x, y: ref.y, label: ref.label || "我的位置", free: true,
      seeds: near.map((c) => ({ id: c.n.id, cost: c.d / speed }))
    };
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
        if (!walkable.roomy(floorId, pts[i].x, pts[i].y, pts[k].x, pts[k].y, avoid || pts[i + 1].kind !== "steps")) break;
        j = k;
      }
      out.push(pts[j]);
      i = j;
    }
    return out;
  }

  function landmark(floorId, x, y, exclude, exclude2) {
    let best = null;
    let bd = 10;
    for (const p of placesByFloor[floorId] || []) {
      if (p.id === exclude || p.id === exclude2 || p.kind === "restroom" || p.label === "餐饮" || p.label === "小食") continue;
      if (!reachable(p) || p.label.length > 14) continue;
      const door = nodes[p.nodeId];
      let d = Math.min(Math.hypot(p.x - x, p.y - y), Math.hypot(door.x - x, door.y - y) + 2);
      if (p.kind !== "shop" && p.kind !== "food") d += 4;
      if (d < bd) { bd = d; best = p; }
    }
    return best ? best.label : "";
  }

  /** Distance text for the stretch before a maneuver, noting steps or ramps on it. */
  function approach(leg, from, to) {
    const m = Math.round(to - from);
    let text = m < 3 ? "就在附近" : "直行 " + m + " 米";
    let steps = false;
    let ramp = false;
    for (let i = 1; i < leg.points.length; i++) {
      if (leg.cum[i] <= from || leg.cum[i - 1] >= to) continue;
      if (leg.points[i].kind === "steps") steps = true;
      if (leg.points[i].kind === "ramp") ramp = true;
    }
    if (steps) text += "，途经台阶";
    else if (ramp) text += "，途经坡道";
    return text;
  }

  function sideOf(leg, dest) {
    if (dest.placeId == null || leg.length < 3) return "";
    const end = leg.points[leg.points.length - 1];
    const back = pointAlong(leg, leg.start + leg.length - 3);
    const fx = end.x - back.x;
    const fy = end.y - back.y;
    const dx = dest.x - end.x;
    const dy = dest.y - end.y;
    const L1 = Math.hypot(fx, fy);
    const L2 = Math.hypot(dx, dy);
    if (L1 < 1 || L2 < 1.5) return "";
    const cross = (fx * dy - fy * dx) / (L1 * L2);
    if (cross > 0.6) return "左侧";
    if (cross < -0.6) return "右侧";
    return "";
  }

  function plan(fromRef, toRef, mode, closed) {
    mode = MODES[mode] ? mode : "shortest";
    const a = endpoint(fromRef, mode);
    const b = endpoint(toRef, mode);
    if (!a || !b) return fail("请先选择起点和终点");
    for (const e of [a, b]) {
      if (e.nodeId == null || comp[e.nodeId] !== mainComp) {
        return fail(e.label + " 在公开地图数据里没有连通到公共走廊，无法规划路线");
      }
    }
    if (a.nodeId === b.nodeId && !a.free) return fail("起点和终点是同一个地点");
    if (a.free && a.floorId === b.floorId && Math.hypot(a.x - nodes[b.nodeId].x, a.y - nodes[b.nodeId].y) < 2) {
      return fail("你已经在" + b.label + "附近");
    }

    const res = dijkstra(a.nodeId, b.nodeId, mode, closed, a.seeds);
    if (!res) {
      const alt = mode === "accessible" && dijkstra(a.nodeId, b.nodeId, "shortest", closed, a.seeds);
      if (alt) {
        const block = alt.edges.find((e) => !allowed(e, "accessible", closed));
        const at = nodes[block.from];
        const what = { steps: "台阶", stairs: "楼梯", escalator: "扶手电梯" }[block.kind] || "不通的路段";
        return fail("没有找到无障碍路线：" + at.floorId + " 层需要经过" + what + "，地图数据里没有可替代的平路或升降机。可以改用最短路线，或到 C 层顾客服务中心求助。");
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
      // Turns are found on a simplified line so small kinks are ignored.
      const coarse = simplify(pts, leg.cum, 1.8);
      let segStart = 0;
      for (let i = 1; i < coarse.length - 1; i++) {
        const p0 = coarse[i - 1];
        const p1 = coarse[i];
        const p2 = coarse[i + 1];
        const h1 = Math.atan2(p1.y - p0.y, p1.x - p0.x);
        const h2 = Math.atan2(p2.y - p1.y, p2.x - p1.x);
        let turn = ((h2 - h1) * 180) / Math.PI;
        turn = ((turn + 540) % 360) - 180;
        const abs = Math.abs(turn);
        if (abs < 40) continue;
        const at = p1.d;
        if (at - segStart < 6 || leg.length - at < 4 || (p2.d - at < 3 && abs < 70)) continue;
        const dir = turn > 0 ? "left" : "right";
        const mark = landmark(leg.floorId, p1.x, p1.y, dest.placeId, fromId);
        const side = dir === "left" ? "左" : "右";
        const word = abs < 60 ? "稍向" + side + "转" : abs > 140 ? "向" + side + "急转" : side + "转";
        steps.push({
          type: dir, maneuver: abs < 60 ? "slight-" + dir : abs > 140 ? "sharp-" + dir : dir, leg: li, floorId: leg.floorId, at: leg.start + at, x: p1.x, y: p1.y,
          instruction: (mark ? "在" + mark + "附近" : "前方") + word,
          detail: approach(leg, segStart, at) + "后" + word
        });
        segStart = at;
      }
      const end = pts[pts.length - 1];
      const pre = approach(leg, segStart, leg.length);
      if (leg.ride) {
        const r = leg.ride;
        const up = floors[r.to].ordinal > floors[r.from].ordinal;
        const name = FACILITY[r.kind];
        const verb = r.kind === "stairs" ? (up ? "走楼梯上到 " : "走楼梯下到 ") : "乘" + name + (up ? "上到 " : "下到 ");
        steps.push({
          type: r.kind, leg: li, floorId: leg.floorId, at: leg.start + leg.length, x: end.x, y: end.y,
          toFloor: r.to, instruction: verb + r.to,
          detail: pre + "，到" + name + "后从 " + r.from + " 到 " + r.to
        });
      } else {
        const side = sideOf(leg, dest);
        steps.push({
          type: "arrive", leg: li, floorId: leg.floorId, at: leg.start + leg.length, x: end.x, y: end.y,
          instruction: "到达" + dest.label,
          side,
          detail: pre + "到达" + (side ? "，目的地在" + side : "")
        });
      }
    });
    return steps;
  }

  return { plan, nearestNode, reachable };
}

/** Douglas-Peucker simplification that keeps each point's distance along the line. */
function simplify(pts, cum, tol) {
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const seg = stack.pop();
    const i = seg[0];
    const j = seg[1];
    const a = pts[i];
    const b = pts[j];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const L = Math.hypot(dx, dy) || 1;
    let far = -1;
    let fd = tol;
    for (let k = i + 1; k < j; k++) {
      const d = Math.abs((pts[k].x - a.x) * dy - (pts[k].y - a.y) * dx) / L;
      if (d > fd) { fd = d; far = k; }
    }
    if (far > 0) {
      keep[far] = 1;
      stack.push([i, far], [far, j]);
    }
  }
  const out = [];
  for (let i = 0; i < pts.length; i++) if (keep[i]) out.push({ x: pts[i].x, y: pts[i].y, d: cum[i] });
  return out;
}

function fail(reason) {
  return { ok: false, reason };
}

/** Project a point onto one leg of a route. */
function projectOnLeg(leg, x, y, lo, hi) {
  let best = { d: Infinity, along: leg.start, x: leg.points[0].x, y: leg.points[0].y, seg: 0 };
  if (leg.points.length === 1) {
    best.d = Math.hypot(x - best.x, y - best.y);
    return best;
  }
  for (let i = 1; i < leg.points.length; i++) {
    if (lo != null && (leg.start + leg.cum[i] < lo || leg.start + leg.cum[i - 1] > hi)) continue;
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
  const n = leg.points.length;
  const p = leg.points[n - 1];
  const q = leg.points[Math.max(0, n - 2)];
  return { x: p.x, y: p.y, headingDeg: n > 1 ? bearing(q.x, q.y, p.x, p.y) : 0 };
}

/** Bearing in degrees, 0 = +y, clockwise. */
function bearing(ax, ay, bx, by) {
  return ((Math.atan2(bx - ax, by - ay) * 180) / Math.PI + 360) % 360;
}

module.exports = { createRouter, projectOnLeg, pointAlong, bearing, MODES };

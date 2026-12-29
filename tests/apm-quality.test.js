import assert from "node:assert/strict";
import { createLoader } from "./mp-loader.js";

const L = createLoader();
const venue = L("core/venue.js").decodeVenue(L("data/apm.js"));
const navData = L("data/apm-nav.js");
const walkable = L("core/walkable.js").createWalkable(venue);
const R = L("core/route.js");
const router = R.createRouter(venue, walkable);
const pdr = L("core/pdr.js");
const { createPositioner } = L("core/position.js");
const { createGuidance } = L("core/guidance.js");
const { createSimulator } = L("core/sim.js");
const places = venue.places.filter(router.reachable);

let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const noise = () => (rnd() + rnd() + rnd() - 1.5) * 2;

// Search quality.
const search = L("core/search.js").createSearch(venue, { ...navData, reachable: router.reachable });
const find = (q, ctx = { floorId: "C" }) => search.search(q, ctx);
assert.equal(find("starbuks")[0].label, "星巴克");
assert.equal(find("seven eleven")[0].label, "7-11便利店");
assert.equal(find("去L2的星巴克")[0].floorId, "L2");
assert.ok(find("地下").length && find("地下").every((r) => r.floorId === "G"));
assert.ok(find("搵食").every((r) => venue.places[r.id].kind === "food"));
assert.equal(find("睇戏").length, 1);
assert.ok(find("寿司").every((r) => /寿司|千兩/.test(r.label)));
assert.ok(find("洗手间", { floorId: "L1", accessible: true })[0].label === "无障碍洗手间");
for (const q of ["洗手间", "接待处", "LG"]) for (const r of find(q, { limit: 50 })) assert.ok(router.reachable(venue.places[r.id]));
assert.ok(venue.places.length - places.length <= 10);

// Routing quality.
let pairs = 0;
const routes = [];
for (let i = 0; i < places.length; i += 2) {
  const a = places[i];
  const b = places[(i * 37 + 5) % places.length];
  if (a === b) continue;
  const s = router.plan({ placeId: a.id }, { placeId: b.id }, "shortest");
  assert.ok(s.ok, `${a.label} -> ${b.label}`);
  routes.push(s);
  const c = router.plan({ placeId: a.id }, { placeId: b.id }, "accessible");
  if (c.ok) {
    pairs++;
    assert.ok(c.meters >= s.meters - 5, `accessible ${c.meters} shorter than ${s.meters}`);
    for (const l of c.legs) assert.ok(l.points.every((p) => p.kind !== "steps"));
  } else assert.match(c.reason, /需要经过/);
  for (let k = 1; k < s.steps.length; k++) assert.ok(s.steps[k].at >= s.steps[k - 1].at);
  for (const st of s.steps) {
    assert.ok(st.instruction && st.detail);
    if (st.toFloor) assert.match(st.instruction, /[上下]到/);
  }
}
assert.ok(pairs > 50);

// Walk edges no longer run across steps.
let overSteps = 0;
for (const e of venue.edges) {
  const a = venue.nodes[e.from];
  const b = venue.nodes[e.to];
  if (e.kind === "walk" && a.floorId === b.floorId && walkable.clear(a.floorId, a.x, a.y, b.x, b.y) && !walkable.clear(a.floorId, a.x, a.y, b.x, b.y, true)) overSteps++;
}
assert.ok(overSteps < 25, `${overSteps} walk edges touch steps`);

// A free start point joins the graph in the direction of travel.
const leg0 = routes.find((r) => r.legs[0].length > 40).legs[0];
const mid = R.pointAlong(leg0, 10);
const dest = places.find((p) => p.floorId === leg0.floorId && Math.hypot(p.x - mid.x, p.y - mid.y) > 15) || places[0];
const free = router.plan({ floorId: leg0.floorId, x: mid.x, y: mid.y }, { placeId: dest.id }, "shortest");
assert.ok(free.ok);
const fp = free.legs[0].points;
assert.ok(Math.hypot(fp[0].x - mid.x, fp[0].y - mid.y) < 0.01);
const door = venue.nodes[dest.nodeId];
assert.match(router.plan({ floorId: door.floorId, x: door.x, y: door.y }, { placeId: dest.id }, "shortest").reason, /附近/);

// Step detection.
function countSteps(amp, period, dt, harm = 0) {
  let n = 0;
  const d = pdr.createStepDetector(() => n++);
  for (let t = 0; t < 20000; t += dt) {
    const ph = (2 * Math.PI * t) / period;
    d.push(0, 0, 1 + amp * Math.sin(ph) + harm * Math.sin(2 * ph + 1) + 0.008 * noise(), t);
  }
  return n / (20000 / period);
}
for (const args of [[0.065, 600, 20], [0.25, 550, 20], [0.2, 550, 60], [0.35, 800, 20, 0.3], [0.3, 450, 20]]) {
  const ratio = countSteps(...args);
  assert.ok(ratio > 0.9 && ratio < 1.1, `step ratio ${ratio} for ${args}`);
}
let bumps = 0;
const bd = pdr.createStepDetector(() => bumps++);
for (let t = 0; t < 30000; t += 20) bd.push(0, 0, 1 + (t % 3000 < 200 ? 0.3 * Math.sin(((t % 3000) / 200) * Math.PI) : 0), t);
assert.equal(bumps, 0);

// Heading ignores unreliable compass readings.
const h = pdr.createHeading();
h.set(10);
h.compassReading(0, 0);
h.compassReading(80, 100, "unreliable");
assert.equal(h.get(), 10);

// Map matching keeps a drifting walker on the route.
function walk(route, bias, drift, scale) {
  const src = route.legs.find((l) => l.length > 40);
  const leg = { ...src, start: 0, ride: undefined };
  const sub = { ...route, legs: [leg], steps: [{ type: "arrive", leg: 0, at: leg.length, floorId: leg.floorId }] };
  const pos = createPositioner(walkable);
  const g = createGuidance(sub);
  const p0 = R.pointAlong(leg, 0.1);
  pos.fix({ floorId: leg.floorId, x: p0.x, y: p0.y });
  pos.setRoute(sub);
  let heading = p0.headingDeg + bias;
  let prev = p0.headingDeg;
  let err = 0, n = 0, off = false;
  for (let s = 0.68, t = 500; s < leg.length - 5; s += 0.68, t += 550) {
    const q = R.pointAlong(leg, s);
    heading += pdr.angleDiff(q.headingDeg, prev) + drift + noise();
    prev = q.headingDeg;
    const p = pos.step(0.68 * scale, heading, t);
    heading += p.headingFix;
    err += Math.hypot(p.x - q.x, p.y - q.y);
    n++;
    const st = g.update(p, t);
    if (st.reroute) { off = true; break; }
    if (st.arrived) break;
  }
  return { err: err / n, off };
}
const long = routes.filter((r) => r.legs.some((l) => l.length > 40)).slice(0, 30);
const runs = long.map((r) => walk(r, 10, 0.25, 1.05));
const meanErr = runs.reduce((s, r) => s + r.err, 0) / runs.length;
assert.ok(meanErr < 5, `mean error ${meanErr}`);
assert.ok(runs.filter((r) => r.off).length <= 1);

// Real detours are still detected while map matching is on.
let tried = 0, caught = 0;
for (const r of routes.filter((x) => x.legs[0].length > 25).slice(0, 20)) {
  const g = createGuidance(r);
  const sim = createSimulator(r, venue, { speed: 0.68 });
  const pos = createPositioner(walkable);
  let q = sim.pos(0);
  pos.fix(q);
  pos.setRoute(r);
  let heading = q.headingDeg, prev = q.headingDeg, t = 0;
  const adv = () => {
    t += 550;
    q = sim.tick(1, t);
    heading += pdr.angleDiff(q.headingDeg, prev);
    prev = q.headingDeg;
    const p = pos.step(0.68, heading, t);
    heading += p.headingFix;
    return g.update(p, t);
  };
  for (let k = 0; k < 10; k++) adv();
  if (!sim.goOffRoute()) continue;
  tried++;
  for (let k = 0; k < 80; k++) if (adv().reroute) { caught++; break; }
}
assert.ok(tried > 8 && caught / tried >= 0.8, `${caught}/${tried} detours caught`);

// Every route can be followed to the end.
for (const r of routes) {
  const g = createGuidance(r);
  const sim = createSimulator(r, venue, { speed: 1.2 });
  let t = 0, st;
  for (let k = 0; k < 4000; k++) {
    t += 500;
    st = g.update(sim.tick(0.5, t), t);
    if (st.askFloor) { g.confirmFloor(st.askFloor); sim.nextFloor(); }
    if (st.arrived || st.reroute) break;
  }
  assert.ok(st.arrived, `${r.from.label} -> ${r.to.label}`);
}

// The renderer reuses the cached base map while only the user moves.
{
  let fills = 0, blits = 0;
  const ctxFor = (isCache) => new Proxy({}, {
    get: (o, k) => (k in o ? o[k] : k === "measureText" ? (s) => ({ width: s.length * 8 })
      : k === "fill" && isCache ? () => fills++ : k === "drawImage" ? () => blits++ : () => {}),
    set: (o, k, v) => ((o[k] = v), true)
  });
  const map = L("render/map-renderer.js").createMapRenderer({
    canvas: { requestAnimationFrame: (f) => f() }, ctx: ctxFor(false), width: 390, height: 844, dpr: 2, venue,
    floorId: "C", createCanvas: () => ({ getContext: () => ctxFor(true) })
  });
  map.setRoute(routes[0]);
  map.draw();
  const base = fills;
  assert.ok(base > 0);
  for (let i = 0; i < 5; i++) map.setUser({ floorId: "C", x: map.view.cx + i * 0.1, y: map.view.cy, headingDeg: 0 }, "soft");
  assert.equal(fills, base);
  assert.ok(blits >= 5);
  map.zoomIn();
  map.draw();
  assert.ok(fills > base);
}

console.log(`apm quality tests passed (mean tracking error ${meanErr.toFixed(1)} m, ${caught}/${tried} detours caught)`);

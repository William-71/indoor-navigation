import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const app = path.join(root, "indoor-nav-miniprogram");

/** Load mini program CommonJS modules inside this ES module repo. */
function createLoader(globals = {}) {
  const cache = new Map();
  const context = vm.createContext({ console, setTimeout, clearTimeout, ...globals });
  function load(file) {
    file = path.resolve(file);
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} };
    cache.set(file, module);
    const src = fs.readFileSync(file, "utf8");
    const fn = vm.runInContext(`(function (require, module, exports) {${src}\n})`, context, { filename: file });
    fn((rel) => load(path.resolve(path.dirname(file), rel)), module, module.exports);
    return module.exports;
  }
  return (rel) => load(path.join(app, rel));
}

function fakeCtx() {
  const calls = { fill: 0, texts: [] };
  const ctx = new Proxy({}, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === "measureText") return (t) => ({ width: Array.from(t).reduce((w, c) => w + (c.charCodeAt(0) > 255 ? 11 : 6), 0) });
      if (key === "fill") return () => { calls.fill++; };
      if (key === "fillText") return (t) => { calls.texts.push(t); };
      return () => {};
    },
    set(target, key, value) { target[key] = value; return true; }
  });
  return { ctx, calls };
}

function fakeCanvas() {
  const queue = [];
  return {
    width: 0,
    height: 0,
    requestAnimationFrame: (fn) => queue.push(fn),
    flush() { while (queue.length) queue.shift()(); },
    pending: () => queue.length
  };
}

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

// Core modules stay free of wx.*.
for (const f of fs.readdirSync(path.join(app, "core"))) {
  assert.ok(!/\bwx\./.test(fs.readFileSync(path.join(app, "core", f), "utf8")), `${f} has no wx calls`);
}

const load = createLoader();
const geo = load("core/geo.js");
const venueLib = load("core/venue.js");
const viewport = load("core/viewport.js");
const labels = load("core/labels.js");
const { createMapRenderer } = load("render/map-renderer.js");

// Venue data.
const venue = venueLib.decodeVenue(load("data/apm.js"));
assert.equal(venue.schemaVersion, 1);
assert.equal(venue.frame.unit, "m");
assert.match(venue.venue.attribution, /Lands Department/);
assert.deepEqual([...venue.floors.map((f) => f.id)], ["LG", "G", "C", "UC", "L1", "L2", "L3", "L4", "L5", "L6"]);
assert.equal(venueLib.floorLabels(venue)[0], "L6");
assert.ok(venue.floors.some((f) => f.id === venue.defaultFloor));

const floorIds = new Set(venue.floors.map((f) => f.id));
const b = venue.bounds;
for (const u of venue.units) {
  assert.ok(floorIds.has(u.floorId));
  assert.ok(u.rings.length && u.rings[0].exterior.length >= 3);
  assert.ok(u.bounds.minX >= b.minX - 1 && u.bounds.maxX <= b.maxX + 1);
  assert.ok(u.bounds.minY >= b.minY - 1 && u.bounds.maxY <= b.maxY + 1);
}

const kinds = new Set(["walk", "steps", "ramp", "stairs", "escalator", "lift"]);
const adj = venue.nodes.map(() => []);
for (const e of venue.edges) {
  const a = venue.nodes[e.from];
  const c = venue.nodes[e.to];
  assert.ok(a && c && kinds.has(e.kind));
  if (a.floorId !== c.floorId) {
    const conn = venue.connectors[e.connectorId];
    assert.ok(conn && conn.kind === e.kind, "cross-floor edge has a connector");
    assert.ok(conn.floors.includes(a.floorId) && conn.floors.includes(c.floorId));
  }
  adj[e.from].push(e.to);
  adj[e.to].push(e.from);
}
assert.ok(adj.every((n) => n.length > 0), "no isolated nodes");

const comp = new Array(venue.nodes.length).fill(-1);
const sizes = [];
for (let i = 0; i < comp.length; i++) {
  if (comp[i] >= 0) continue;
  const id = sizes.length;
  const stack = [i];
  comp[i] = id;
  let n = 0;
  while (stack.length) {
    const k = stack.pop();
    n++;
    for (const m of adj[k]) if (comp[m] < 0) { comp[m] = id; stack.push(m); }
  }
  sizes.push(n);
}
const main = sizes.indexOf(Math.max(...sizes));
const reachedFloors = new Set(venue.nodes.filter((n) => comp[n.id] === main).map((n) => n.floorId));
assert.equal(reachedFloors.size, venue.floors.length, "graph connects every floor");

for (const p of venue.places) {
  assert.equal(venue.units[p.unitId].floorId, p.floorId);
  if (p.nodeId != null) {
    assert.equal(venue.nodes[p.nodeId].floorId, p.floorId);
    assert.equal(venue.nodes[p.nodeId].category, "door");
  }
}
const shops = venue.places.filter((p) => p.kind === "shop" || p.kind === "food");
assert.ok(shops.length > 100);
assert.ok(shops.every((p) => p.nodeId != null && comp[p.nodeId] === main), "every shop is reachable");

const ll = geo.toLonLat(venue.geo, 50, 40);
const back = geo.toLocal(venue.geo, ll[0], ll[1]);
near(back[0], 50, 1e-4);
near(back[1], 40, 1e-4);

// Viewport.
const v = viewport.createView({ width: 400, height: 800, angle: 0.4 });
viewport.fitPoints(v, [[0, 0], [100, 0], [100, 80], [0, 80]], { x: 10, y: 200, width: 380, height: 400 });
const s = viewport.toScreen(v, 30, 20);
const w = viewport.toWorld(v, s[0], s[1]);
near(w[0], 30);
near(w[1], 20);
const m = viewport.matrix(v);
near(m[0] * 30 + m[2] * 20 + m[4], s[0]);
near(m[1] * 30 + m[3] * 20 + m[5], s[1]);
viewport.panBy(v, 15, -25);
const s2 = viewport.toScreen(v, 30, 20);
near(s2[0], s[0] + 15);
near(s2[1], s[1] - 25);
viewport.zoomAt(v, 2, s2[0], s2[1]);
const s3 = viewport.toScreen(v, 30, 20);
near(s3[0], s2[0]);
near(s3[1], s2[1]);
viewport.zoomAt(v, 1000);
assert.equal(v.scale, v.maxScale);
viewport.zoomAt(v, 1e-6);
assert.equal(v.scale, v.minScale);

const ang = 0.3;
const rot = (x, y) => [x * Math.cos(ang) - y * Math.sin(ang), x * Math.sin(ang) + y * Math.cos(ang)];
near(viewport.dominantAngle([{ exterior: [rot(0, 0), rot(40, 0), rot(40, 20), rot(0, 20)], holes: [] }]), ang, 1e-3);

// Labels.
const measure = (t) => t.length * 7;
assert.deepEqual([...labels.wrap("New Balance", 60, measure)], ["New", "Balance"]);
assert.ok(labels.wrap("Supercalifragilistic", 50, measure)[0].endsWith("…"));
const crowd = [
  { id: 1, kind: "shop", label: "Small", x: 0, y: 0, radiusM: 2 },
  { id: 2, kind: "shop", label: "Large", x: 1, y: 0, radiusM: 6 }
];
const laid = labels.layoutLabels(crowd, { project: (x, y) => [100 + x, 100 + y], measure, scale: 3, fitScale: 3, width: 400, height: 400 });
assert.equal(laid.length, 1);
assert.equal(laid[0].place.id, 2);

// Renderer.
const canvas = fakeCanvas();
const { ctx, calls } = fakeCtx();
const map = createMapRenderer({ canvas, ctx, dpr: 2, width: 390, height: 844, venue, insets: { top: 290, bottom: 80, right: 54 } });
assert.equal(map.getFloor(), venue.defaultFloor);
assert.equal(canvas.pending(), 1);
map.invalidate();
assert.equal(canvas.pending(), 1, "redraws are batched per frame");
canvas.flush();
assert.ok(calls.fill > 50);
assert.ok(calls.texts.includes(venue.venue.attribution));

const overview = map.getLabels();
assert.ok(overview.length >= 5, "overview shows shop labels");
for (let i = 0; i < overview.length; i++) {
  for (let j = i + 1; j < overview.length; j++) assert.ok(!labels.overlaps(overview[i].rect, overview[j].rect));
}

const fit = map.view.scale;
map.zoomIn();
near(map.view.scale, fit * 1.5);
map.zoomIn();
canvas.flush();
assert.ok(map.getLabels().length > 0);
map.zoomOut();
near(map.view.scale, fit * 1.5);
map.resetView();
near(map.view.scale, fit);

const before = viewport.toScreen(map.view, 70, 60);
map.touchStart([{ x: 100, y: 400 }]);
map.touchMove([{ x: 130, y: 420 }]);
map.touchEnd([]);
const after = viewport.toScreen(map.view, 70, 60);
near(after[0], before[0] + 30);
near(after[1], before[1] + 20);

map.touchStart([{ x: 150, y: 500 }]);
map.touchStart([{ x: 150, y: 500 }, { x: 250, y: 500 }]);
map.touchMove([{ x: 100, y: 500 }, { x: 300, y: 500 }]);
near(map.view.scale, fit * 2);
map.touchEnd([{ x: 100, y: 500 }]);
const cx = map.view.cx;
map.touchMove([{ x: 100, y: 500 }]);
near(map.view.cx, cx, 1e-9);
map.touchCancel();
canvas.flush();

const target = map.getLabels()[0];
assert.equal(map.placeAt(target.x, target.y).id, target.place.id);
map.touchStart([{ x: target.x, y: target.y }]);
map.touchEnd([]);
canvas.flush();
assert.ok(map.getLabels().some((l) => l.selected && l.place.id === target.place.id));

assert.ok(map.setFloor("L1"));
assert.ok(!map.setFloor("L99"));
canvas.flush();
assert.equal(map.getFloor(), "L1");
assert.ok(map.getLabels().every((l) => l.place.floorId === "L1"));
for (const f of venue.floors) {
  map.setFloor(f.id);
  canvas.flush();
}

// Page wiring.
let page;
const pageCanvas = fakeCanvas();
const pageCtx = fakeCtx();
pageCanvas.getContext = () => pageCtx.ctx;
const rects = { ".search-card": { bottom: 290 }, ".bottom-sheet": { top: 760 } };
const wx = {
  getWindowInfo: () => ({ pixelRatio: 3 }),
  showToast() {},
  createSelectorQuery() {
    const sels = [];
    const q = {
      select(sel) { sels.push(sel); return q; },
      fields() { return q; },
      boundingClientRect() { return q; },
      exec(cb) { cb(sels.map((sel) => (sel === "#map-canvas" ? { node: pageCanvas, width: 390, height: 844 } : rects[sel]))); }
    };
    return q;
  }
};
createLoader({ wx, Page: (p) => { page = p; }, getApp: () => ({ globalData: { safeTop: 90, safeBottom: 34 } }) })("pages/index/index.js");
page.data = JSON.parse(JSON.stringify(page.data));
page.setData = (patch) => Object.assign(page.data, patch);
page.onLoad();
assert.equal(page.data.floors.length, 10);
page.onReady();
assert.equal(page.data.mapMounted, true);
assert.equal(pageCanvas.width, 780, "pixel ratio capped at 2");
assert.ok(page.data.floorListHeight >= 108 && page.data.floorListHeight < 360);
page.onSelectFloor({ currentTarget: { dataset: { floor: "L4" } } });
assert.equal(page.data.activeFloor, "L4");
assert.equal(page.map.getFloor(), "L4");
const s0 = page.map.view.scale;
page.onZoomIn();
assert.ok(page.map.view.scale > s0);
page.onZoomOut();
near(page.map.view.scale, s0);
const c0 = page.map.view.cx;
page.onMapTouchStart({ touches: [{ x: 50, y: 400 }] });
page.onMapTouchMove({ touches: [{ x: 90, y: 400 }] });
page.onMapTouchEnd({ touches: [] });
assert.notEqual(page.map.view.cx, c0);
page.onMapTouchCancel({});
page.onUnload();
assert.equal(page.map, null);

const wxml = fs.readFileSync(path.join(app, "pages/index/index.wxml"), "utf8");
for (const h of ["onMapTouchStart", "onMapTouchMove", "onMapTouchEnd", "onMapTouchCancel"]) {
  assert.ok(wxml.includes(`"${h}"`) && typeof page[h] === "function", h);
}

// Package size.
function dirSize(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).reduce((n, e) => {
    const p = path.join(dir, e.name);
    return n + (e.isDirectory() ? dirSize(p) : fs.statSync(p).size);
  }, 0);
}
const size = dirSize(app);
assert.ok(size < 2 * 1024 * 1024, `package is ${size} bytes`);

console.log(`apm map tests passed (${(size / 1024).toFixed(0)} KiB mini program)`);

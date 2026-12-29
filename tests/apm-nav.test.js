import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { app, createLoader } from "./mp-loader.js";

const L = createLoader();
const venue = L("core/venue.js").decodeVenue(L("data/apm.js"));
const navData = L("data/apm-nav.js");
venue.anchors = navData.anchors;
const id = (label, floor) => {
  const p = venue.places.find((q) => q.label === label && (!floor || q.floorId === floor));
  assert.ok(p, label);
  return p.id;
};

// Search.
const search = L("core/search.js").createSearch(venue, navData);
const top = (q, ctx) => search.search(q, ctx).map((r) => r.label);
assert.equal(top("苹果")[0], "Apple");
assert.equal(top("蘋果")[0], "Apple");
assert.equal(top("starbucks")[0], "星巴克");
assert.equal(top("我想去耐克")[0], "Nike");
assert.equal(top("鲜芋仙")[0], "鮮芋仙");
assert.ok(top("厕所").every((l) => l.includes("洗手间")));
assert.ok(top("洗手間").length > 3);
assert.ok(top("女廁").every((l) => l === "女洗手间"));
assert.ok(search.search("3楼洗手间").every((r) => r.floorId === "L3"));
assert.ok(search.search("吃饭").every((r) => venue.places[r.id].kind === "food"));
assert.equal(top("母婴室")[0], "育婴室");
assert.equal(top("不存在的店铺xyz").length, 0);
assert.equal(search.search("厕所", { floorId: "L2" })[0].floorId, "L2");

// Routing.
const walkable = L("core/walkable.js").createWalkable(venue);
const routeLib = L("core/route.js");
const router = routeLib.createRouter(venue, walkable);
const r1 = router.plan({ placeId: id("Apple") }, { placeId: id("星巴克") }, "shortest");
assert.ok(r1.ok && r1.meters > 20 && r1.seconds > 0);
assert.ok(r1.floorChanges >= 1);
assert.equal(r1.steps[r1.steps.length - 1].type, "arrive");
assert.ok(r1.steps.some((s) => s.toFloor === "L2"));
for (let i = 1; i < r1.legs.length; i++) assert.equal(r1.legs[i - 1].ride.to, r1.legs[i].floorId);

const r2 = router.plan({ placeId: id("Apple") }, { placeId: id("星巴克") }, "accessible");
assert.ok(r2.ok && r2.note);
for (const l of r2.legs) {
  if (l.ride) assert.equal(l.ride.kind, "lift");
  assert.ok(l.points.every((p) => p.kind !== "steps"));
}
const r3 = router.plan({ placeId: id("7-11便利店") }, { placeId: id("Nike") }, "accessible");
assert.ok(!r3.ok && /无障碍/.test(r3.reason));
assert.ok(!router.plan({ placeId: id("Apple") }, { placeId: id("Apple") }, "shortest").ok);
const noDoor = venue.places.find((p) => p.nodeId == null);
assert.ok(!router.plan({ placeId: id("Apple") }, { placeId: noDoor.id }, "shortest").ok);

// Smoothed lines stay on walkable space.
let segs = 0, bad = 0;
for (let i = 0; i < venue.places.length; i += 5) {
  const r = router.plan({ placeId: id("LOG-ON") }, { placeId: i }, "shortest");
  if (!r.ok) continue;
  for (const l of r.legs) for (let k = 1; k < l.points.length; k++) {
    segs++;
    if (!walkable.clear(l.floorId, l.points[k - 1].x, l.points[k - 1].y, l.points[k].x, l.points[k].y)) bad++;
  }
}
assert.ok(bad / segs < 0.05, `${bad}/${segs} segments leave walkable space`);

// Step detection in both g and m/s^2.
const pdr = L("core/pdr.js");
for (const g of [1, 9.81]) {
  let n = 0;
  const det = pdr.createStepDetector(() => n++);
  for (let t = 0; t < 10000; t += 20) det.push(0, 0, g * (1 + 0.25 * Math.sin((2 * Math.PI * t) / 550)), t);
  assert.ok(n >= 15 && n <= 20, `steps ${n}`);
}
let still = 0;
const det2 = pdr.createStepDetector(() => still++);
for (let t = 0; t < 5000; t += 20) det2.push(0.01, 0, 1 + 0.005 * Math.sin(t), t);
assert.equal(still, 0);

const h = pdr.createHeading();
h.set(90);
h.motion(100, 0);
h.motion(70, 20);
assert.equal(Math.round(h.get()), 120);
const hc = pdr.createHeading();
hc.set(0);
hc.compassReading(350, 0);
hc.compassReading(20, 200);
assert.equal(Math.round(hc.get()), 30);

// Position stays walkable.
const { createPositioner, parseAnchorCode } = L("core/position.js");
const pos = createPositioner(walkable);
const a1 = parseAnchorCode("apm:A2", venue);
assert.equal(a1.floorId, "C");
assert.equal(parseAnchorCode("apm:L1:60:50:90", venue).headingDeg, 90);
assert.equal(parseAnchorCode("https://example.com", venue), null);
assert.equal(parseAnchorCode("apm:Z9:1:1", venue), null);
pos.fix(a1);
for (let i = 0; i < 200; i++) {
  const p = pos.step(0.7, (i * 7) % 360, i * 500);
  assert.ok(walkable.isWalkable(p.floorId, p.x, p.y));
}
assert.equal(pos.get().state, "low");

// BLE.
const ble = L("core/ble.js");
assert.equal(ble.createBeaconLocator(navData.beacons).enabled, false);
const loc = ble.createBeaconLocator({ uuid: "u-1", items: [
  { major: 1, minor: 1, floorId: "C", x: 10, y: 10, rssiAt1m: -59 },
  { major: 1, minor: 2, floorId: "C", x: 20, y: 10, rssiAt1m: -59 }
] });
const est = loc.update([{ uuid: "U-1", major: 1, minor: 1, rssi: -60 }, { uuid: "U-1", major: 1, minor: 2, rssi: -80 }], 0);
assert.ok(est.floorId === "C" && est.x < 13);

// Guidance and simulation.
const { createGuidance } = L("core/guidance.js");
const { createSimulator } = L("core/sim.js");
const g = createGuidance(r2);
const sim = createSimulator(r2, venue, { speed: 2 });
let t = 0, st, asked = false;
for (let i = 0; i < 2000; i++) {
  t += 500;
  st = g.update(sim.tick(0.5, t), t);
  assert.ok(!st.reroute);
  if (st.askFloor) {
    asked = true;
    assert.equal(st.askFloor, "L2");
    g.confirmFloor("L2");
    sim.nextFloor();
  }
  if (st.arrived) break;
}
assert.ok(asked && st.arrived);

const g2 = createGuidance(r1);
let steps = 0, res;
do { res = g2.advance(); steps++; } while (!res.status.arrived && steps < 50);
assert.ok(res.status.arrived);

const g3 = createGuidance(r2);
const leg0 = r2.legs[0];
const p0 = routeLib.pointAlong(leg0, leg0.start + 10);
g3.update({ floorId: "C", x: p0.x, y: p0.y, accuracyM: 2, state: "tracking" }, 0);
let off = null;
for (let i = 1; i <= 20 && !off; i++) {
  const s = g3.update({ floorId: "C", x: p0.x + 30 + i, y: p0.y + 30, accuracyM: 2, state: "tracking" }, i * 1000);
  if (s.reroute) off = s;
}
assert.ok(off && off.reason === "offroute");
assert.equal(createGuidance(r2).update({ floorId: "L6", x: 0, y: 0 }, 0).reason, "floor");

// Page integration with a fake wx runtime.
function makePage(opts = {}) {
  let page;
  const sensors = {};
  const spoken = [];
  const ctx = new Proxy({}, { get: (o, k) => (k in o ? o[k] : k === "measureText" ? (s) => ({ width: s.length * 8 }) : () => {}), set: (o, k, v) => ((o[k] = v), true) });
  const canvas = { getContext: () => ctx, requestAnimationFrame: (f) => f() };
  const rects = { ".search-card": { bottom: 290 }, ".bottom-sheet": { top: 760 } };
  const wx = {
    getWindowInfo: () => ({ pixelRatio: 2 }),
    showToast: (o) => { sensors.toast = o.title; },
    createSelectorQuery() {
      const sels = [], cbs = [];
      const q = {
        select(s) { sels.push(s); cbs.push(null); return q; },
        fields() { return q; },
        boundingClientRect(cb) { cbs[cbs.length - 1] = cb; return q; },
        exec(cb) {
          const res = sels.map((s) => (s === "#map-canvas" ? { node: canvas, width: 390, height: 844 } : rects[s]));
          cbs.forEach((f, i) => f && f(res[i]));
          if (cb) cb(res);
        }
      };
      return q;
    },
    requirePrivacyAuthorize: (o) => (opts.deny ? o.fail({ errMsg: "privacy permission is not authorized", errno: 104 }) : o.success()),
    onAccelerometerChange: (f) => { sensors.accel = f; },
    offAccelerometerChange: () => { sensors.accel = null; },
    startAccelerometer: (o) => { if (opts.noAccel) o.fail({ errMsg: "fail" }); },
    stopAccelerometer() {},
    onDeviceMotionChange: (f) => { sensors.motion = f; },
    offDeviceMotionChange() {},
    startDeviceMotionListening() {},
    stopDeviceMotionListening() {},
    onCompassChange: (f) => { sensors.compass = f; },
    offCompassChange() {},
    startCompass() {},
    stopCompass() {},
    startBeaconDiscovery: () => { sensors.beacon = true; },
    onBeaconUpdate() {},
    scanCode: (o) => o.success({ result: sensors.code }),
    createInnerAudioContext: () => ({ play() { spoken.push(this.src); }, stop() {}, destroy() {}, onError() {} })
  };
  if (opts.noAudio) delete wx.createInnerAudioContext;
  const timers = [];
  const loader = createLoader({
    wx, Page: (p) => { page = p; }, getApp: () => ({ globalData: { safeTop: 90, safeBottom: 34 } }),
    setInterval: (f) => { timers.push(f); return timers.length; }, clearInterval: () => { timers.length = 0; },
    setTimeout: () => 0, clearTimeout: () => {},
    Date: class extends Date { static now() { return sensors.clock ? sensors.clock() : Date.now(); } }
  });
  loader("pages/index/index.js");
  page.data = JSON.parse(JSON.stringify(page.data));
  page.setData = (patch) => Object.assign(page.data, patch);
  page.onLoad();
  page.onReady();
  return { page, sensors, spoken, timers };
}
const ev = (dataset) => ({ currentTarget: { dataset } });
function pick(page, field, q) {
  page[field === "start" ? "onStartInput" : "onEndInput"]({ detail: { value: q } });
  page.onSelectSearchResult(ev({ index: 0 }));
}

{
  const { page, sensors, spoken } = makePage();
  page.onStartNavigation();
  assert.equal(page.data.navigating, false);
  page.onEndInput({ detail: { value: "zzzz" } });
  assert.equal(page.data.searchResults[0].id, -2);
  page.onSelectSearchResult(ev({ index: 0 }));
  assert.equal(page.nav.end, null);

  // Tap a place on the map to set the start.
  const apple = page.venue.places[id("Apple")];
  page.setData({ placeCard: { id: apple.id } });
  page.onCardAction(ev({ action: "start" }));
  assert.equal(page.data.startQuery, "Apple");
  pick(page, "end", "星巴克");
  assert.ok(page.data.hasRoute);
  page.onSelectMode(ev({ mode: "accessible" }));
  assert.equal(page.nav.route.mode, "accessible");
  page.onSwap();
  assert.equal(page.data.startQuery, "星巴克");
  page.onSwap();

  page.onToggleVoice();
  assert.ok(page.data.voiceEnabled);
  page.onStartNavigation();
  assert.ok(page.data.navigating && !page.data.demo);
  assert.ok(sensors.accel && !sensors.beacon, "accelerometer on, beacons off");
  assert.ok(spoken.includes("/audio/start.mp3"));

  // Feed walking motion with a fake clock.
  let clock = Date.now();
  sensors.clock = () => clock;
  for (let i = 0; i < 300; i++) {
    clock += 20;
    sensors.accel({ x: 0, y: 0, z: 1 + 0.25 * Math.sin((2 * Math.PI * clock) / 550) });
  }
  assert.ok(page.nav.location.stepCount() >= 8);
  const p = page.nav.positioner.get();
  const x0 = p.x, y0 = p.y;
  for (let i = 0; i < 10; i++) page.nav.positioner.step(0.7, p.headingDeg, i);
  assert.ok(Math.hypot(p.x - x0, p.y - y0) > 3);

  // Manual steps through to arrival.
  for (let i = 0; i < 40 && !page.data.guide.arrived; i++) page.onNextStep();
  assert.ok(page.data.guide.arrived);
  assert.equal(page.map.getFloor(), "L2");
  page.onEndNavigation();
  assert.equal(page.data.navigating, false);

  // Scan calibration.
  sensors.code = "apm:A4";
  page.onScanLocation();
  assert.equal(page.nav.positioner.get().floorId, "L1");
  sensors.code = "hello";
  page.onScanLocation();
  assert.match(page.data.locateStatus, /不是/);

  // Map pick calibration.
  page.onPickLocation();
  const n = page.venue.nodes.find((q) => q.floorId === "L1" && q.category === "walkway");
  page.map.focus(n.x, n.y);
  const v = page.map.view;
  page.onMapTouchStart({ touches: [{ x: v.ox, y: v.oy }] });
  page.onMapTouchEnd({ touches: [] });
  assert.equal(page.data.locateMode, "");
  assert.ok(Math.hypot(page.nav.positioner.get().x - n.x, page.nav.positioner.get().y - n.y) < 1);

  page.onMapTouchStart({ touches: [{ x: 100, y: 400 }] });
  page.onMapTouchMove({ touches: [{ x: 150, y: 400 }] });
  page.onMapTouchEnd({ touches: [] });
  assert.equal(page.data.followEnabled, false);
  page.onToggleFollow();
  assert.equal(page.data.followEnabled, true);
  page.onHide();
  assert.equal(sensors.accel, null);
  page.onShow();
  assert.ok(sensors.accel);
  page.onUnload();
  assert.equal(sensors.accel, null);
}

for (const opts of [{ deny: true }, { noAccel: true }]) {
  const { page } = makePage(opts);
  pick(page, "start", "Apple");
  pick(page, "end", "Dior");
  page.onStartNavigation();
  assert.ok(page.data.navigating);
  assert.match(page.data.locateStatus, /下一步/);
  for (let i = 0; i < 20 && !page.data.guide.arrived; i++) page.onNextStep();
  assert.ok(page.data.guide.arrived);
  page.onUnload();
}

{
  const { page } = makePage({ noAudio: true });
  page.onToggleVoice();
  assert.equal(page.data.voiceEnabled, false);
  assert.match(page.data.voiceNote, /不支持/);
  page.onUnload();
}

{
  const { page, timers } = makePage();
  pick(page, "start", "Apple");
  pick(page, "end", "星巴克");
  page.onStartDemo();
  assert.ok(page.data.demo && timers.length === 1);
  let floors = 0;
  for (let i = 0; i < 3000 && !page.data.guide.arrived; i++) {
    if (page.data.floorPrompt) {
      floors++;
      page.onConfirmFloor(ev({ floor: page.data.floorPrompt.target }));
    }
    if (timers[0]) timers[0]();
  }
  assert.ok(page.data.guide.arrived && floors >= 1);
  page.onEndNavigation();
  assert.equal(page.nav.positioner.get(), null);
  page.onUnload();
}

{
  const { page, timers, sensors } = makePage();
  assert.ok(page.data.floorListHeight >= 36);
  // Unconnected places are shown but cannot be routed.
  const lost = page.venue.places.find((q) => !page.nav.router.reachable(q));
  page.setFloor(lost.floorId);
  const v = page.map.view;
  page.map.focus(lost.x, lost.y, 3);
  page.onMapTouchStart({ touches: [{ x: v.ox, y: v.oy }] });
  page.onMapTouchEnd({ touches: [] });
  assert.ok(page.data.placeCard && page.data.placeCard.blocked, JSON.stringify(page.data.placeCard));

  // Position first, then a destination: the start becomes "我的位置".
  sensors.code = "apm:A2";
  page.onScanLocation();
  pick(page, "end", "Nike");
  assert.equal(page.data.startQuery, "我的位置");
  page.onSwap();
  assert.equal(page.data.startQuery, "我的位置");
  assert.equal(page.data.endQuery, "Nike");

  // Demo detours always end in a new route, and live tracking resumes afterwards.
  page.onStartDemo();
  for (let i = 0; i < 10; i++) timers[0]();
  const before = page.nav.route;
  page.onDemoOffRoute();
  for (let i = 0; i < 400 && page.nav.route === before && timers[0]; i++) {
    if (page.data.floorPrompt) page.onConfirmFloor(ev({ floor: page.data.floorPrompt.target }));
    timers[0]();
  }
  assert.notEqual(page.nav.route, before);
  page.onEndNavigation();
  assert.ok(page.nav.location.isRunning());
  page.onStopLocate();
  assert.equal(page.data.startQuery, "");
  assert.equal(page.data.hasRoute, false);
  page.onUnload();
}

{
  const { page, timers, spoken } = makePage();
  const vp = L("core/viewport.js");
  pick(page, "start", "Apple");
  pick(page, "end", "Nike");
  const baseAngle = page.map.view.angle;
  page.onStartDemo();
  const v = page.map.view;
  assert.equal(page.map.getCamera(), "heading");
  assert.ok(v.scale >= 5.5, `nav scale ${v.scale}`);
  assert.equal(page.data.guide.state, "on");
  assert.ok(page.data.guide.dist && page.data.guide.maneuver && page.data.guide.time);
  assert.ok(page.data.voiceEnabled);

  // The route ahead points up and the marker stays at the camera anchor.
  for (let i = 0; i < 15; i++) timers[0]();
  const pos = page.nav.positioner.get();
  const leg = page.nav.route.legs[0];
  const along = routeLib.projectOnLeg(leg, pos.x, pos.y).along;
  const ahead = routeLib.pointAlong(leg, along + 3);
  const s0 = vp.toScreen(v, pos.x, pos.y);
  const s1 = vp.toScreen(v, ahead.x, ahead.y);
  assert.ok(Math.abs(s0[0] - v.ox) < 0.5 && Math.abs(s0[1] - v.oy) < 0.5);
  assert.ok(s1[1] < s0[1] - 5 && Math.abs(s1[0] - s0[0]) < 8, `${s0} ${s1}`);

  // Panning the rotated map follows the finger.
  const w0 = vp.toWorld(v, 150, 400);
  page.onMapTouchStart({ touches: [{ x: 150, y: 400 }] });
  page.onMapTouchMove({ touches: [{ x: 190, y: 430 }] });
  page.onMapTouchEnd({ touches: [] });
  assert.equal(page.data.cameraMode, "free");
  const moved = vp.toScreen(v, w0[0], w0[1]);
  assert.ok(Math.abs(moved[0] - 190) < 0.5 && Math.abs(moved[1] - 430) < 0.5);
  page.onRecenter();
  assert.equal(page.map.getCamera(), "heading");

  page.onCycleCamera();
  assert.equal(page.map.getCamera(), "north");
  assert.ok(Math.abs(v.angle) < 1e-6);
  page.onCycleCamera();
  page.onToggleOverview();
  assert.equal(page.map.getCamera(), "overview");
  assert.ok(v.scale < 5.5);
  page.onToggleOverview();
  assert.equal(page.map.getCamera(), "heading");

  // Off route shows a warning, then a reroute alert.
  page.onDemoOffRoute();
  let sawOff = false;
  for (let i = 0; i < 400 && !page.data.alert && timers[0]; i++) {
    timers[0]();
    if (page.data.guide.state === "off") sawOff = true;
  }
  assert.ok(sawOff);
  assert.equal(page.data.alert.kind, "rerouted");
  assert.ok(spoken.includes("/audio/offroute.mp3") && spoken.includes("/audio/rerouted.mp3"));
  page.onEndNavigation();
  assert.equal(page.map.getCamera(), "off");
  assert.equal(v.angle, baseAngle);
  assert.equal(page.data.alert, null);
  page.onUnload();
}

// Every handler named in the WXML exists.
{
  const { page } = makePage();
  const wxml = fs.readFileSync(path.join(app, "pages/index/index.wxml"), "utf8");
  for (const m of wxml.matchAll(/(?:bind|catch)[a-z]+="([A-Za-z0-9]+)"/g)) assert.equal(typeof page[m[1]], "function", m[1]);
  page.onUnload();
}
for (const k of ["start", "left", "right", "lift", "escalator", "stairs", "floor", "offroute", "arrive", "calibrate"]) {
  assert.ok(fs.existsSync(path.join(app, "audio", k + ".mp3")));
}
console.log("apm navigation tests passed");

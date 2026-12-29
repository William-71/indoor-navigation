/**
 * render/nav-page.js — search, routing, positioning and guidance for pages/index.
 */
const navData = require("../data/apm-nav.js");
const sensors = require("../utils/sensors.js");
const { createSearch } = require("../core/search.js");
const { createWalkable } = require("../core/walkable.js");
const { createRouter, pointAlong, projectOnLeg, bearing } = require("../core/route.js");
const { createPositioner, parseAnchorCode } = require("../core/position.js");
const { createGuidance } = require("../core/guidance.js");
const { createSimulator } = require("../core/sim.js");
const { createLocationService } = require("../services/location.js");
const { createVoice } = require("../services/voice.js");

const ICONS = { left: "↰", right: "↱", lift: "⇅", escalator: "⇗", stairs: "⇗", arrive: "●" };

const data = {
  placeCard: null,
  routeError: "",
  hasRoute: false,
  navigating: false,
  demo: false,
  guide: null,
  locatePanel: false,
  locateMode: "",
  locateStatus: "",
  hasPosition: false,
  floorPrompt: null,
  routeFloors: [],
  voiceNote: "",
  cameraMode: "heading",
  alert: null,
  sensorIssue: false
};

const DEMO_GUIDE = { offRouteMs: 2500, offRouteWalkM: 3 };

let relayout = () => {};

function fmtDist(m) {
  return m >= 1000 ? (m / 1000).toFixed(1) + " 公里" : Math.max(1, Math.round(m)) + " 米";
}

function fmtTime(s) {
  return Math.max(1, Math.round(s / 60)) + " 分钟";
}

function init(page) {
  const v = page.venue;
  v.anchors = navData.anchors;
  v.beacons = navData.beacons;
  const walkable = createWalkable(v);
  const positioner = createPositioner(walkable);
  const router = createRouter(v, walkable);
  const n = {
    search: createSearch(v, Object.assign({}, navData, { reachable: router.reachable })),
    walkable,
    router,
    positioner,
    start: null,
    end: null,
    route: null,
    guidance: null,
    sim: null,
    timer: null,
    spoken: "",
    lastUi: 0,
    lastReroute: 0
  };
  page.nav = n;
  n.voice = createVoice(() => {
    page.setData({ voiceEnabled: false, voiceNote: "语音播放失败，已关闭" });
    page.showTip("语音播放失败，已关闭");
  });
  n.location = createLocationService({
    positioner,
    beacons: v.beacons,
    yAxisBearingDeg: v.frame.yAxisBearingDeg,
    onUpdate: (p) => onPosition(page, p),
    onStatus: (s) => onSensorStatus(page, s)
  });
}

function onSensorStatus(page, s) {
  if (s.ok) {
    page.setData({ locateStatus: "正在追踪位置，请手持手机行走", sensorIssue: false });
    return;
  }
  page.setData({ sensorIssue: true });
  if (s.sensor === "accelerometer") {
    const why = s.reason === "privacy" ? "小程序尚未在隐私保护指引中声明运动传感器"
      : s.reason === "denied" ? "未获得传感器使用授权" : "这台设备无法读取运动传感器";
    page.setData({ locateStatus: why + "。可以用“下一步”手动推进，或使用模拟演示。" });
    page.showTip(why);
  } else if (s.sensor === "beacon") {
    page.setData({ locateStatus: "蓝牙信标不可用，继续使用步态推算" });
  } else if (page.nav.location.headingSource() === "none" && s.sensor === "compass") {
    page.setData({ locateStatus: "无法读取方向传感器，位置方向可能不准" });
  }
}

/* ---------- search and selection ---------- */

function context(page) {
  const p = page.nav.positioner.get();
  const accessible = page.data.routeMode === "accessible";
  return p ? { floorId: p.floorId, x: p.x, y: p.y, accessible } : { floorId: page.data.activeFloor, accessible };
}

function search(page, query, field) {
  const n = page.nav;
  if (field === "start") n.start = null;
  else n.end = null;
  clearRoute(page);
  if (!query) {
    const items = field === "start" && n.positioner.get() ? [{ id: -1, label: "我的位置", sublabel: n.positioner.get().floorId }] : [];
    page.setSearchResults(items, field);
    return;
  }
  const items = n.search.search(query, context(page));
  page.setSearchResults(items.length ? items : [{ id: -2, label: "没有找到“" + query + "”", sublabel: "只能选择地图上已有的地点" }], field);
}

function placeRef(page, id) {
  const p = page.venue.places[id];
  return { placeId: p.id, label: p.label, floorId: p.floorId };
}

function choose(page, field, ref) {
  const n = page.nav;
  n[field] = ref;
  const patch = { searchResults: [], placeCard: null };
  patch[field === "start" ? "startQuery" : "endQuery"] = ref ? ref.label : "";
  page.setData(patch);
  if (page.map) page.map.selectPlace(null);
  plan(page);
}

function selectResult(page, index) {
  const item = page.data.searchResults[index];
  if (!item || item.id === -2) return;
  const field = page.data.activeSearchField;
  if (item.id === -1) choose(page, field, myRef(page));
  else choose(page, field, placeRef(page, item.id));
}

function myRef(page) {
  const p = page.nav.positioner.get();
  return p ? { floorId: p.floorId, x: p.x, y: p.y, label: "我的位置", mine: true } : null;
}

function confirmSearch(page) {
  const list = page.data.searchResults;
  if (list.length && list[0].id !== -2) selectResult(page, 0);
}

function clearField(page, field) {
  page.nav[field] = null;
  clearRoute(page);
  page.setData({ searchResults: [] });
  relayout(page);
}

function swap(page) {
  const n = page.nav;
  if (n.start && n.start.mine) {
    page.setData({ startQuery: n.start.label, endQuery: n.end ? n.end.label : "" });
    page.showTip("“我的位置”只能作为起点");
    return;
  }
  const t = n.start;
  n.start = n.end;
  n.end = t;
  plan(page);
}

function onSelectPlace(page, place) {
  if (page.data.navigating) {
    if (page.map) page.map.selectPlace(null);
    return;
  }
  if (!place) {
    page.setData({ placeCard: null });
    return;
  }
  const ok = page.nav.router.reachable(place);
  page.setData({
    placeCard: {
      id: place.id, label: place.label, blocked: !ok,
      sub: place.floorId + " · " + page.nav.search.kindName(place.kind) + (ok ? "" : " · 地图数据中未连通公共走廊")
    },
    searchResults: []
  });
}

function cardAction(page, action) {
  const c = page.data.placeCard;
  if (!c) return;
  if (c.blocked) {
    page.showTip("这个地点没有连通到公共走廊");
    return;
  }
  if (action === "here") {
    page.setData({ placeCard: null });
    calibrateAtPlace(page, c.id);
    return;
  }
  choose(page, action, placeRef(page, c.id));
}

/* ---------- routing ---------- */

function clearRoute(page) {
  const n = page.nav;
  n.route = null;
  if (page.map) page.map.setRoute(null);
  page.setData({ hasRoute: false, routeError: "", routeFloors: [] });
  page.setRouteSummary(null);
  page.setSteps([]);
}

function plan(page) {
  const n = page.nav;
  let from = n.start;
  if (!from && n.positioner.get()) from = myRef(page);
  if (from && from.mine) from = myRef(page) || from;
  if (!from || !n.end) {
    clearRoute(page);
    if (n.end && !from) {
      focusPlace(page, n.end.placeId);
      page.setData({ routeError: "请选择起点，或先点定位按钮设置我的位置" });
    }
    relayout(page);
    return null;
  }
  if (!n.start && from.mine) {
    n.start = from;
    page.setData({ startQuery: from.label });
  }
  const r = n.router.plan(from, n.end, page.data.routeMode);
  if (!r.ok) {
    clearRoute(page);
    page.setData({ routeError: r.reason });
    relayout(page);
    return null;
  }
  showRoute(page, r);
  page.setFloor(r.legs[0].floorId);
  if (page.map) {
    page.map.fitRoute();
    relayout(page, () => {
      if (page.map && !page.data.navigating && page.nav.route === r) page.map.fitRoute();
    });
  }
  return r;
}

function showRoute(page, r) {
  const n = page.nav;
  n.route = r;
  const floors = [];
  for (const l of r.legs) if (floors.indexOf(l.floorId) < 0) floors.push(l.floorId);
  page.setData({ hasRoute: true, routeError: "", routeFloors: floors.length > 1 ? floors : [] });
  page.setRouteSummary({
    distance: fmtDist(r.meters),
    duration: fmtTime(r.seconds),
    floors: r.floorChanges ? r.floorChanges + " 次" : "不换层",
    note: r.note
  });
  page.setSteps(r.steps.map((s, i) => ({
    id: i, icon: iconOf(page, s), instruction: s.instruction, floor: s.floorId, detail: s.detail
  })));
  if (page.map) page.map.setRoute(r);
}

function iconOf(page, s) {
  if (s.toFloor && s.type !== "lift") {
    const ord = (f) => page.venue.floors.find((x) => x.id === f).ordinal;
    return ord(s.toFloor) < ord(s.floorId) ? "⇘" : "⇗";
  }
  return ICONS[s.type];
}

function maneuverOf(page, s) {
  if (s.maneuver) return s.maneuver;
  if (s.toFloor && s.type !== "lift") return iconOf(page, s) === "⇘" ? "down" : "up";
  return s.type;
}

/** Heading the camera should face: along the route ahead while on it. */
function cameraHeading(r, st, pos) {
  if (st.offRoute || st.drifting) return pos.headingDeg || 0;
  const l = r.legs[st.legIndex];
  if (!l || l.length < 1) return pos.headingDeg || 0;
  const end = l.start + l.length;
  const a = pointAlong(l, Math.max(l.start, Math.min(st.along, end - 3)));
  const b = pointAlong(l, Math.min(end, Math.max(st.along, l.start) + 4));
  if (Math.hypot(b.x - a.x, b.y - a.y) < 0.5) return a.headingDeg;
  return bearing(a.x, a.y, b.x, b.y);
}

function setCamera(page, mode) {
  const n = page.nav;
  if (!page.map || !page.data.navigating) return;
  const p = n.positioner.get();
  if (mode === "heading" || mode === "north") {
    n.followMode = mode;
    if (p && page.map.getFloor() !== p.floorId) page.setFloor(p.floorId);
  }
  if (mode === "overview" && p) {
    n.overviewFloor = p.floorId;
    if (page.map.getFloor() !== p.floorId) page.setFloor(p.floorId);
  }
  page.setData({ cameraMode: mode, followEnabled: mode === "heading" || mode === "north" });
  page.map.setCamera(mode);
}

function cycleCamera(page) {
  const cur = page.data.cameraMode;
  if (cur === "free") setCamera(page, page.nav.followMode || "heading");
  else setCamera(page, cur === "heading" ? "north" : "heading");
}

function toggleOverview(page) {
  setCamera(page, page.data.cameraMode === "overview" ? page.nav.followMode || "heading" : "overview");
}

function showAlert(page, alert, ms) {
  const n = page.nav;
  if (n.alertTimer) clearTimeout(n.alertTimer);
  n.alertTimer = null;
  page.setData({ alert });
  if (alert && ms) {
    n.alertTimer = setTimeout(() => {
      n.alertTimer = null;
      if (page.data.alert === alert || (page.data.alert && page.data.alert.kind === alert.kind)) {
        page.setData({ alert: null });
        relayout(page);
      }
    }, ms);
  }
  relayout(page);
}

function focusPlace(page, id) {
  const p = page.venue.places[id];
  if (!p || !page.map) return;
  page.setFloor(p.floorId);
  page.map.selectPlace(p);
  page.map.focus(p.x, p.y, 2);
}

function showStep(page, i) {
  const r = page.nav.route;
  const s = r && r.steps[i];
  if (!s || !page.map) return;
  page.setFloor(s.floorId);
  page.map.focus(s.x, s.y, 2.5);
  page.setData({ sheetExpanded: false, followEnabled: false, cameraMode: page.data.navigating ? "free" : page.data.cameraMode });
}

/* ---------- positioning ---------- */

function openLocate(page) {
  const n = page.nav;
  const p = n.positioner.get();
  if (page.data.navigating && p) {
    if (page.data.cameraMode === "free" || page.data.cameraMode === "overview" || (page.map && page.map.getFloor() !== p.floorId)) {
      setCamera(page, n.followMode || "heading");
      return;
    }
    if (page.data.demo) return;
    page.setData({ locatePanel: !page.data.locatePanel, locateMode: "", placeCard: null, searchResults: [] });
    return;
  }
  if (page.data.demo && p && page.map) {
    page.setFloor(p.floorId);
    page.map.focus(p.x, p.y, 2.5);
    page.setData({ followEnabled: true });
    return;
  }
  if (p && !page.data.locatePanel && page.map && (page.map.getFloor() !== p.floorId || !page.data.followEnabled) && !page.data.demo) {
    page.setFloor(p.floorId);
    page.map.focus(p.x, p.y, 2.5);
    page.setData({ followEnabled: true });
    return;
  }
  page.setData({ locatePanel: !page.data.locatePanel, locateMode: "", placeCard: null, searchResults: [] });
}

function startPickPlace(page) {
  page.setData({ locatePanel: false, locateMode: "pick" });
  page.showTip("点你所在的店铺或通道");
}

function onTapMap(page, pt) {
  if (page.data.searchResults.length) {
    page.setData({ searchResults: [] });
    relayout(page);
    return true;
  }
  if (page.data.locateMode !== "pick") return false;
  const near = page.nav.walkable.nearest(pt.floorId, pt.x, pt.y, 3);
  if (!near) {
    page.setData({ locateStatus: "这里不是可通行区域，请点走廊或店铺门口" });
    page.showTip("请点走廊或店铺门口");
    return true;
  }
  calibrate(page, { floorId: pt.floorId, x: near.x, y: near.y, label: pt.floorId + " 所选位置" });
  return true;
}

function calibrateAtPlace(page, id) {
  const p = page.venue.places[id];
  const node = page.nav.router.reachable(p) ? page.venue.nodes[p.nodeId] : null;
  if (!node) {
    page.showTip("这个地点没有可用的入口");
    return;
  }
  calibrate(page, { floorId: node.floorId, x: node.x, y: node.y, label: p.label });
}

function calibrateAtStart(page) {
  const s = page.nav.start;
  if (s && s.placeId != null) calibrateAtPlace(page, s.placeId);
}

function scan(page) {
  sensors.scanCode((text) => {
    const a = parseAnchorCode(text, page.venue);
    if (!a) {
      page.setData({ locateStatus: "这个二维码不是 apm 的校准点" });
      page.showTip("无法识别这个校准码");
      return;
    }
    calibrate(page, a);
  }, (err) => {
    const msg = String((err && err.errMsg) || "");
    if (/cancel/i.test(msg)) return;
    page.setData({ locateStatus: "无法打开扫码，请改为在地图上选位置" });
  });
}

function routeHeading(page, pt) {
  const r = page.nav.route;
  if (!r) return null;
  const leg = r.legs.find((l) => l.floorId === pt.floorId);
  if (!leg) return null;
  const first = leg.points[0];
  if (Math.hypot(first.x - pt.x, first.y - pt.y) > 12) return null;
  return pointAlong(leg, leg.start + 0.5).headingDeg;
}

function calibrate(page, pt) {
  const n = page.nav;
  if (page.data.demo) return;
  n.fixedHeading = pt.headingDeg != null;
  const heading = pt.headingDeg != null ? pt.headingDeg : routeHeading(page, pt);
  const p = n.location.calibrate({ floorId: pt.floorId, x: pt.x, y: pt.y, headingDeg: heading });
  if (!p) {
    page.showTip("这里无法定位");
    return;
  }
  page.setData({
    locatePanel: false, locateMode: "", hasPosition: true, followEnabled: true, placeCard: null,
    locateStatus: "已定位在 " + (pt.label || pt.floorId)
  });
  if (page.map) {
    page.map.selectPlace(null);
    page.setFloor(p.floorId);
    if (page.data.navigating) setCamera(page, n.followMode || "heading");
    else page.map.focus(p.x, p.y, 2.5);
  }
  n.location.start();
  if (!page.data.navigating && n.end && (!n.start || n.start.mine)) plan(page);
  if (page.data.navigating && n.guidance && !n.arrivedOnce) {
    // A fresh fix during navigation restarts guidance from here.
    n.lastReroute = 0;
    const g = n.guidance.status(p);
    const leg = n.route.legs[g.legIndex];
    if (leg.floorId !== p.floorId || projectOnLeg(leg, p.x, p.y).d > 6) reroute(page, p, "fix");
    else track(page, p, true);
  }
}

function alignHeading(page) {
  const n = page.nav;
  const p = n.positioner.get();
  if (!p || !n.route) {
    page.showTip("先规划一条路线，再按路线方向校正");
    return;
  }
  const g = n.guidance ? n.guidance.status(p) : null;
  const leg = g ? n.route.legs[g.legIndex] : n.route.legs.find((l) => l.floorId === p.floorId);
  if (!leg) return;
  const at = g ? g.along : leg.start;
  n.location.setHeading(pointAlong(leg, at + 0.5).headingDeg);
  page.setData({ locatePanel: false });
  if (page.map && !page.data.navigating) page.map.setUser(p, page.data.followEnabled);
  page.showTip("已按路线方向校正朝向");
}

function stopLocate(page) {
  const n = page.nav;
  n.location.stop();
  n.positioner.clear();
  if (page.map) page.map.setUser(null);
  page.setData({ hasPosition: false, locateStatus: "", locatePanel: false, followEnabled: false });
  if (!page.data.navigating && (!n.start || n.start.mine)) {
    n.start = null;
    page.setData({ startQuery: "" });
    plan(page);
  }
}

/* ---------- navigation ---------- */

function startNavigation(page, demo) {
  const n = page.nav;
  if (page.data.navigating) return;
  if (!n.end) {
    page.showTip("请先选择终点");
    return;
  }
  if (!n.route && !plan(page)) {
    page.showTip(page.data.routeError || "请先选择起点和终点");
    return;
  }
  const r = n.route;
  if (!demo) {
    const p = n.positioner.get();
    const first = r.legs[0].points[0];
    if (!p) {
      // Treat the chosen start as the user's position.
      n.location.calibrate({ floorId: r.legs[0].floorId, x: first.x, y: first.y, headingDeg: pointAlong(r.legs[0], 0.5).headingDeg });
      page.setData({ hasPosition: true, locateStatus: "已把起点设为我的位置" });
    } else if (p.floorId !== r.legs[0].floorId || Math.hypot(p.x - first.x, p.y - first.y) > 10) {
      const rr = n.router.plan(myRef(page), n.end, page.data.routeMode);
      if (!rr.ok) {
        page.setData({ routeError: rr.reason });
        return;
      }
      showRoute(page, rr);
    }
    const cur = n.positioner.get();
    if (cur && cur.source === "anchor" && !n.fixedHeading) {
      const l0 = n.route.legs[0];
      n.location.setHeading(pointAlong(l0, projectOnLeg(l0, cur.x, cur.y).along + 0.5).headingDeg);
    }
    n.positioner.setAvoidSteps(page.data.routeMode === "accessible");
    n.positioner.setRoute(n.route);
    n.location.start();
  } else {
    n.resumeAfterDemo = n.location.isRunning();
    n.location.stop();
    n.savedPos = n.positioner.get() ? Object.assign({}, n.positioner.get()) : null;
    n.sim = createSimulator(r, page.venue);
  }
  n.guidance = createGuidance(n.route, demo ? DEMO_GUIDE : {});
  n.spoken = "";
  n.shape = "";
  n.arrivedOnce = false;
  n.lastReroute = 0;
  n.followMode = "heading";
  n.offWarned = false;
  if (!n.voiceChosen && n.voice.available()) {
    n.voice.setEnabled(true);
    page.setData({ voiceEnabled: true, voiceNote: "仅播报预录的普通话提示" });
  }
  page.setData({
    cameraMode: "heading", alert: null,
    navigating: true, demo: !!demo, followEnabled: true, sheetExpanded: false,
    placeCard: null, locatePanel: false, locateMode: "", searchResults: [], floorPrompt: null
  });
  sensors.keepScreenOn(true);
  const leg = n.route.legs[0];
  page.setFloor(leg.floorId);
  if (page.map) {
    page.map.setInsets({ top: page.data.safeTop + 130, bottom: page.data.navBarHeight });
    page.map.setCamera("free");
  }
  n.voice.say("start");
  const pos = demo ? n.sim.pos(Date.now()) : n.positioner.get();
  if (demo) n.positioner.set(pos);
  track(page, pos, true);
  if (page.map) page.map.setCamera("heading");
  relayout(page);
  if (demo) n.timer = setInterval(() => simTick(page), 200);
}

function simTick(page) {
  const n = page.nav;
  if (!n.sim || page.data.floorPrompt) return;
  const p = n.sim.tick(0.2, Date.now());
  n.positioner.set(p);
  track(page, p);
  // Never leave the demo standing still at the end of a detour.
  if (n.sim && n.sim.detourDone()) {
    n.lastReroute = 0;
    reroute(page, p, "offroute");
    if (n.sim && n.sim.detourDone()) n.sim.seek(n.guidance.legIndex(), p.x, p.y);
  }
}

function demoOffRoute(page) {
  const n = page.nav;
  if (!n.sim || n.sim.isOffRoute()) return;
  if (page.data.floorPrompt || (page.data.guide && page.data.guide.arrived)) return;
  if (!n.sim.goOffRoute()) {
    page.showTip("这里没有可偏离的岔路，稍后再试");
    return;
  }
  page.showTip("模拟：正在偏离路线");
}

function onPosition(page, p) {
  if (!p || page.data.demo) return;
  if (page.data.navigating && page.nav.guidance) track(page, p);
  else if (page.map) page.map.setUser(p, page.data.followEnabled && "soft");
}

function track(page, pos, force) {
  const n = page.nav;
  const now = Date.now();
  const st = n.guidance.update(pos, now);
  if (st.reroute) {
    reroute(page, pos, st.reason);
    return;
  }
  if (st.offRoute && !n.offWarned) {
    n.offWarned = true;
    sensors.vibrateWrongTurn();
    n.voice.say("offroute");
    force = true;
  } else if (!st.offRoute && n.offWarned) {
    n.offWarned = false;
    force = true;
  }
  if (st.askFloor && !page.data.floorPrompt) askFloor(page, st.askFloor);
  else if (page.data.floorPrompt && st.toStep > 12) page.setData({ floorPrompt: null });
  render(page, st, pos, force);
}

function render(page, st, pos, force) {
  const n = page.nav;
  const r = n.route;
  const heading = cameraHeading(r, st, pos);
  if (page.map) {
    if (page.data.followEnabled && page.map.getFloor() !== pos.floorId) page.setFloor(pos.floorId);
    const overviewMoved = page.data.cameraMode === "overview" && n.overviewFloor !== pos.floorId;
    n.overviewFloor = pos.floorId;
    page.map.setProgress({ legIndex: st.legIndex, along: st.along, stepIndex: st.stepIndex, offRoute: !!st.offRoute });
    page.map.setUser(Object.assign({}, st.display || pos, { headingDeg: heading }), false, heading);
    if (overviewMoved) {
      page.setFloor(pos.floorId);
      page.map.setCamera("overview");
    }
  }
  const now = Date.now();
  if (!force && !st.arrived && now - n.lastUi < 400) return;
  n.lastUi = now;
  const s = st.step;
  const total = r.meters || 1;
  const secs = r.seconds * (st.remaining / total);
  const next = r.steps[st.stepIndex + 1];
  const eta = new Date(now + secs * 1000);
  const pad = (v) => (v < 10 ? "0" + v : "" + v);
  const state = st.arrived ? "arrived" : st.offRoute ? "off" : pos.state === "low" ? "low" : st.drifting ? "drift" : "on";
  const stateText = {
    arrived: "已到达",
    off: "已偏离路线 " + Math.round(st.deviation) + " 米",
    low: "定位不准，请重新校准",
    drift: "正在偏离路线",
    on: "路线正确 · " + s.floorId
  }[state];
  page.setData({
    guide: {
      icon: iconOf(page, s),
      maneuver: maneuverOf(page, s),
      dist: st.arrived ? "" : st.toStep < 3 ? "现在" : String(Math.round(st.toStep)),
      unit: st.arrived || st.toStep < 3 ? "" : "米",
      title: st.arrived ? "已到达" + r.to.label + "附近" : s.instruction,
      sub: st.arrived ? r.to.floorId + (s.side ? " · 目的地在" + s.side : "") + " · 导航结束"
        : (st.toStep < 3 ? "就在前方" : fmtDist(st.toStep) + "后") + " · " + s.floorId + (s.side ? " · 在" + s.side : ""),
      then: !st.arrived && next && next.at - s.at < 25 ? { maneuver: maneuverOf(page, next), text: next.instruction } : null,
      state,
      stateText,
      remaining: st.arrived ? "" : fmtDist(st.remaining) + " · 约 " + fmtTime(secs),
      time: st.arrived ? "已到达" : fmtTime(secs),
      distance: st.arrived ? r.to.label : fmtDist(st.remaining) + " · " + pad(eta.getHours()) + ":" + pad(eta.getMinutes()) + " 到达",
      progress: Math.round(st.progress * 100),
      stepIndex: st.stepIndex,
      arrived: st.arrived,
      low: pos.state === "low"
    }
  });
  // The banner height changes with its text, so keep the controls clear of it.
  const shape = st.stepIndex + "|" + state + "|" + page.data.sensorIssue;
  if (shape !== n.shape) {
    n.shape = shape;
    relayout(page);
  }
  const key = st.arrived ? "arrive" : st.stepIndex + s.type;
  if (key !== n.spoken && !st.offRoute && (st.arrived || (s.type !== "arrive" && st.toStep < 12))) {
    n.spoken = key;
    n.voice.say(st.arrived ? "arrive" : s.type);
  }
  if (pos.state === "low" && !n.lowWarned) {
    n.lowWarned = true;
    n.voice.say("calibrate");
  } else if (pos.state !== "low") n.lowWarned = false;
  if (st.arrived && !n.arrivedOnce) {
    n.arrivedOnce = true;
    sensors.vibrateArrived();
    stopTimer(page);
    if (page.data.alert) showAlert(page, null);
    n.positioner.setRoute(null);
    sensors.keepScreenOn(false);
  }
}

function reroute(page, pos, reason) {
  const n = page.nav;
  const now = Date.now();
  if (now - n.lastReroute < (page.data.demo ? 2000 : 10000)) {
    render(page, n.guidance.status(pos), pos, false);
    return;
  }
  n.lastReroute = now;
  const r = n.router.plan({ floorId: pos.floorId, x: pos.x, y: pos.y, label: "我的位置" }, n.end, n.route.mode);
  if (!r.ok) {
    page.setData({ locateStatus: "无法重新规划：" + r.reason });
    showAlert(page, { kind: "fail", title: "无法重新规划路线", text: r.reason }, 6000);
    render(page, n.guidance.status(pos), pos, true);
    return;
  }
  if (reason === "fix") {
    page.showTip("已从新位置重新规划");
  } else {
    if (!n.offWarned) {
      sensors.vibrateWrongTurn();
      n.voice.say("offroute");
    }
    n.voice.say("rerouted");
    showAlert(page, {
      kind: "rerouted",
      title: reason === "floor" ? "楼层变了，已重新规划" : "已偏离路线，已重新规划",
      text: "新路线 " + fmtDist(r.meters) + " · 约 " + fmtTime(r.seconds) + "，请按新路线前进"
    }, 5000);
  }
  n.offWarned = false;
  showRoute(page, r);
  n.guidance = createGuidance(r, page.data.demo ? DEMO_GUIDE : {});
  n.spoken = "";
  n.shape = "";
  if (n.sim) n.sim = createSimulator(r, page.venue);
  else n.positioner.setRoute(r);
  page.setData({ floorPrompt: null });
  track(page, n.sim ? n.sim.pos(now) : pos, true);
  if (page.map && page.data.cameraMode === "overview") page.map.setCamera("overview");
}

function askFloor(page, target) {
  const n = page.nav;
  const st = n.guidance.status(n.positioner.get());
  const leg = n.route.legs[st.legIndex];
  const conn = page.venue.connectors[leg.ride.connectorId];
  const ord = (f) => page.venue.floors.find((x) => x.id === f).ordinal;
  const others = conn.floors.filter((f) => f !== target && f !== leg.floorId)
    .sort((a, b) => Math.abs(ord(a) - ord(target)) - Math.abs(ord(b) - ord(target)));
  const options = [target].concat(others).slice(0, 3);
  page.setData({ floorPrompt: { target, options, text: st.step.instruction } });
  n.voice.say("floor");
}

function confirmFloor(page, floorId) {
  const n = page.nav;
  page.setData({ floorPrompt: null });
  if (!n.guidance) return;
  if (!floorId) {
    if (n.sim) setTimeout(() => { if (n.sim && n.guidance) { const l = n.route.legs[n.guidance.legIndex()]; if (l.ride) askFloor(page, l.ride.to); } }, 1500);
    return;
  }
  const next = n.guidance.confirmFloor(floorId);
  if (next) {
    if (n.sim) {
      n.sim.nextFloor();
      const p = n.sim.pos(Date.now());
      n.positioner.set(p);
      page.setFloor(floorId);
      track(page, p, true);
    } else {
      const p = n.location.calibrate(next);
      page.setFloor(floorId);
      if (p) track(page, p, true);
    }
    return;
  }
  // The user got off on another floor.
  const cur = n.positioner.get();
  const leg = n.route.legs[n.guidance.legIndex()];
  const connId = leg.ride && leg.ride.connectorId;
  const edge = page.venue.edges.find((e) => e.connectorId === connId && (page.venue.nodes[e.from].floorId === floorId || page.venue.nodes[e.to].floorId === floorId));
  const node = edge ? page.venue.nodes[page.venue.nodes[edge.from].floorId === floorId ? edge.from : edge.to] : cur;
  const p = n.positioner.fix({ floorId, x: node.x, y: node.y }, "anchor", Date.now());
  if (p) {
    page.setFloor(floorId);
    n.lastReroute = 0;
    reroute(page, p, "floor");
  }
}

function nextStep(page) {
  const n = page.nav;
  if (!n.guidance || (page.data.guide && page.data.guide.arrived)) return;
  const res = n.guidance.advance();
  const p = Object.assign({ t: Date.now(), accuracyM: 2, source: page.data.demo ? "sim" : "manual", state: "tracking" }, res.pos);
  if (n.sim) n.sim.seek(res.status.legIndex, p.x, p.y);
  n.positioner.set(p);
  if (!page.data.demo) n.location.setHeading(p.headingDeg);
  page.setData({ floorPrompt: null });
  page.setFloor(p.floorId);
  render(page, Object.assign({}, res.status, { display: p }), p, true);
}

function stopTimer(page) {
  const n = page.nav;
  if (n.timer) clearInterval(n.timer);
  n.timer = null;
}

function endNavigation(page) {
  const n = page.nav;
  stopTimer(page);
  const wasDemo = page.data.demo;
  n.sim = null;
  n.guidance = null;
  n.arrivedOnce = false;
  n.positioner.setRoute(null);
  n.positioner.setAvoidSteps(false);
  sensors.keepScreenOn(false);
  if (wasDemo) {
    if (n.savedPos) n.positioner.set(n.savedPos);
    else n.positioner.clear();
    n.savedPos = null;
    if (n.positioner.get() && n.resumeAfterDemo) n.location.start();
    n.resumeAfterDemo = false;
  }
  if (n.alertTimer) clearTimeout(n.alertTimer);
  n.alertTimer = null;
  page.setData({ navigating: false, demo: false, guide: null, alert: null, floorPrompt: null, followEnabled: false, sheetExpanded: false });
  if (page.map) {
    page.map.setCamera("off");
    page.map.setInsets(page.mapInsets);
    page.map.setUser(n.positioner.get());
  }
  plan(page);
}

function toggleVoice(page) {
  const v = page.nav.voice;
  if (!v.available()) {
    page.setData({ voiceEnabled: false, voiceNote: "当前环境不支持语音播放" });
    page.showTip("当前环境不支持语音播放");
    return;
  }
  page.nav.voiceChosen = true;
  const on = v.setEnabled(!v.isEnabled());
  page.setData({ voiceEnabled: on, voiceNote: on ? "仅播报预录的普通话提示" : "" });
  page.showTip(on ? "语音已开启：预录普通话提示" : "语音已关闭");
  if (on) v.say("start");
}

function toggleFollow(page) {
  const p = page.nav.positioner.get();
  if (!p) {
    page.setData({ followEnabled: false });
    page.showTip("先设置我的位置或开始导航");
    return;
  }
  if (page.data.navigating) {
    setCamera(page, page.data.followEnabled ? "free" : page.nav.followMode || "heading");
    return;
  }
  const on = !page.data.followEnabled;
  page.setData({ followEnabled: on });
  if (on && page.map) {
    page.setFloor(p.floorId);
    page.map.setUser(p, true);
  }
}

function onUserMove(page) {
  if (page.data.navigating) {
    if (page.data.cameraMode !== "free") page.setData({ cameraMode: "free", followEnabled: false });
    return;
  }
  if (page.data.followEnabled) page.setData({ followEnabled: false });
}

function hide(page) {
  const n = page.nav;
  n.resume = n.location.isRunning();
  n.location.stop();
  if (n.timer) {
    stopTimer(page);
    n.resumeSim = true;
  }
}

function show(page) {
  const n = page.nav;
  if (!n) return;
  if (n.resume) n.location.start();
  if (page.data.navigating && !n.arrivedOnce) sensors.keepScreenOn(true);
  if (n.resumeSim && n.sim) n.timer = setInterval(() => simTick(page), 200);
  n.resume = n.resumeSim = false;
}

function destroy(page) {
  const n = page.nav;
  if (!n) return;
  stopTimer(page);
  if (n.alertTimer) clearTimeout(n.alertTimer);
  n.location.stop();
  n.voice.destroy();
  sensors.keepScreenOn(false);
}

module.exports = {
  setLayout: (fn) => { relayout = fn; },
  data, init, search, selectResult, confirmSearch, clearField, swap, onSelectPlace, cardAction,
  plan, showStep, openLocate, startPickPlace, onTapMap, calibrateAtStart, scan, alignHeading, stopLocate,
  startNavigation, demoOffRoute, confirmFloor, nextStep, endNavigation, toggleVoice, toggleFollow,
  onUserMove, hide, show, destroy, setCamera, cycleCamera, toggleOverview
};

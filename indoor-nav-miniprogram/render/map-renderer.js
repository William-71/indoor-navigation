/**
 * render/map-renderer.js — 2D floor plan on a Canvas 2D context.
 *
 * Redraws only when the floor or the view changes, batched per animation frame.
 */
const geo = require("../core/geo.js");
const viewport = require("../core/viewport.js");
const labels = require("../core/labels.js");
const gestures = require("../core/gestures.js");
const { indexFloors } = require("../core/venue.js");
const { pointAlong } = require("../core/route.js");

const BACKGROUND = "#f1f3f4";
const FONT = '-apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';

const FILL = {
  walkway: "#ffffff",
  lobby: "#ffffff",
  steps: "#f4f1ea",
  ramp: "#f4f1ea",
  room: "#dce9f8",
  foodservice: "#fde6cc",
  theater: "#e6dcf5",
  bank: "#d9efe6",
  service: "#d9efe6",
  "restroom.female": "#d5eef2",
  "restroom.male": "#d5eef2",
  "restroom.wheelchair": "#d5eef2",
  mothersroom: "#f8dfe8",
  elevator: "#c9d6e8",
  escalator: "#e3dccf",
  stairs: "#dfe2e6",
  parking: "#e8eaed",
  road: "#e3e5e8",
  vegetation: "#d8ecd3",
  nonpublic: "#eceef1"
};

const DRAW_ORDER = [
  "nonpublic", "road", "parking", "vegetation", "walkway", "lobby", "steps", "ramp",
  "room", "foodservice", "theater", "bank", "service",
  "restroom.female", "restroom.male", "restroom.wheelchair", "mothersroom",
  "stairs", "escalator", "elevator"
];

const NO_STROKE = new Set(["nonpublic", "road", "walkway", "lobby", "steps", "ramp"]);

const TEXT = {
  shop: "#24456e",
  food: "#7a4a14",
  cinema: "#4f3a78",
  bank: "#1f5c45",
  service: "#1f5c45",
  restroom: "#1d5a66",
  nursery: "#7a3550",
  transit: "#3c4043"
};

const ICONS = {
  elevator: "#4a6fa5",
  escalator: "#a07f4f",
  stairs: "#7b8189"
};

function drawIcon(ctx, kind, x, y) {
  ctx.beginPath();
  ctx.arc(x, y, 7.5, 0, Math.PI * 2);
  ctx.fillStyle = ICONS[kind];
  ctx.fill();
  ctx.lineWidth = 1.3;
  ctx.strokeStyle = "#ffffff";
  ctx.stroke();

  ctx.lineWidth = 1.3;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  if (kind === "elevator") {
    ctx.moveTo(x - 2.6, y - 1.2);
    ctx.lineTo(x, y - 3.8);
    ctx.lineTo(x + 2.6, y - 1.2);
    ctx.moveTo(x - 2.6, y + 1.2);
    ctx.lineTo(x, y + 3.8);
    ctx.lineTo(x + 2.6, y + 1.2);
  } else if (kind === "escalator") {
    ctx.moveTo(x - 4, y + 2.8);
    ctx.lineTo(x - 2, y + 2.8);
    ctx.lineTo(x + 2, y - 2.8);
    ctx.lineTo(x + 4, y - 2.8);
  } else {
    ctx.moveTo(x - 4, y + 3);
    ctx.lineTo(x - 1.5, y + 3);
    ctx.lineTo(x - 1.5, y);
    ctx.lineTo(x + 1.2, y);
    ctx.lineTo(x + 1.2, y - 3);
    ctx.lineTo(x + 4, y - 3);
  }
  ctx.stroke();
}

function tracePath(ctx, rings) {
  ctx.beginPath();
  for (const r of rings) {
    const all = r.holes.length ? [r.exterior].concat(r.holes) : [r.exterior];
    for (const ring of all) {
      ctx.moveTo(ring[0][0], ring[0][1]);
      for (let i = 1; i < ring.length; i++) ctx.lineTo(ring[i][0], ring[i][1]);
      ctx.closePath();
    }
  }
}

/** One icon per group of nearby lifts, escalators or stairs. */
function facilityIcons(units) {
  const out = [];
  for (const kind of ["elevator", "escalator", "stairs"]) {
    const groups = [];
    for (const u of units) {
      if (u.category !== kind) continue;
      const c = geo.centroid(u.rings[0].exterior);
      const g = groups.find((q) => Math.hypot(q.x - c[0], q.y - c[1]) < 12);
      if (g) {
        g.n += 1;
        g.x += (c[0] - g.x) / g.n;
        g.y += (c[1] - g.y) / g.n;
      } else {
        groups.push({ kind, x: c[0], y: c[1], n: 1 });
      }
    }
    out.push.apply(out, groups);
  }
  return out;
}

function createMapRenderer(opts) {
  const canvas = opts.canvas;
  const screen = opts.ctx;
  let ctx = screen;
  const dpr = opts.dpr || 1;
  const venue = opts.venue;
  const width = opts.width;
  const height = opts.height;
  const insets = Object.assign({ top: 0, right: 0, bottom: 0, left: 0 }, opts.insets);
  const floors = indexFloors(venue);

  const rings = [];
  for (const u of venue.units) if (u.category === "room") rings.push.apply(rings, u.rings);
  const baseAngle = -viewport.dominantAngle(rings);
  const northAngle = (-((venue.frame && venue.frame.yAxisBearingDeg) || 0) * Math.PI) / 180;
  const view = viewport.createView({ width, height, angle: baseAngle });
  view.limits = venue.bounds;

  const area = {
    x: insets.left + 12,
    y: insets.top + 12,
    width: Math.max(80, width - insets.left - insets.right - 24),
    height: Math.max(80, height - insets.top - insets.bottom - 40)
  };

  let floorId = null;
  let layer = null;
  let selected = null;
  let pending = false;
  let destroyed = false;
  let shown = [];
  let route = null;
  let progress = null;
  let user = null;
  let widths = {};
  let widthSize = 0;

  function prepare(id) {
    const f = floors[id];
    if (f.prepared) return f;
    f.units.sort((a, b) => DRAW_ORDER.indexOf(a.category) - DRAW_ORDER.indexOf(b.category));
    f.icons = facilityIcons(f.units);
    f.points = [];
    for (const u of f.units) {
      for (const r of u.rings) for (let i = 0; i < r.exterior.length; i += 2) f.points.push(r.exterior[i]);
    }
    f.placeByUnit = {};
    for (const p of f.places) f.placeByUnit[p.unitId] = p;
    f.prepared = true;
    return f;
  }

  function measure(text) {
    let w = widths[text];
    if (w == null) {
      w = ctx.measureText(text).width;
      widths[text] = w;
    }
    return w;
  }

  function requestFrame(fn) {
    if (canvas && typeof canvas.requestAnimationFrame === "function") canvas.requestAnimationFrame(fn);
    else setTimeout(fn, 16);
  }

  let syncFrames = false;
  function invalidate() {
    if (pending || destroyed) return;
    pending = true;
    let returned = false;
    requestFrame(() => {
      if (!returned) syncFrames = true;
      pending = false;
      if (destroyed) return;
      const moving = stepCamera();
      draw();
      if (moving) invalidate();
    });
    returned = true;
  }

  /* ---------- navigation camera ---------- */

  // camera.mode: "" (free), "heading", "north" or "overview".
  const camera = { mode: "", target: null, last: 0, zoom: 0, heading: null, nav: false };
  let shownUser = null;

  function wrapAngle(a) {
    return Math.atan2(Math.sin(a), Math.cos(a));
  }

  function navScale() {
    // About 55 m across the screen.
    return Math.min(view.maxScale, Math.max(view.fitScale * 1.8, Math.min(width, 430) / 55));
  }

  function anchorY() {
    const span = height - insets.top - insets.bottom;
    return camera.mode === "heading" ? insets.top + span * 0.7 : area.y + area.height / 2;
  }

  function aim() {
    if (!user || (camera.mode !== "heading" && camera.mode !== "north")) return;
    const hd = camera.heading != null ? camera.heading : user.headingDeg || 0;
    camera.target = {
      cx: user.x,
      cy: user.y,
      ox: camera.mode === "heading" ? width / 2 : area.x + area.width / 2,
      oy: anchorY(),
      scale: camera.zoom || navScale(),
      angle: camera.mode === "heading" ? (hd * Math.PI) / 180 : northAngle
    };
    invalidate();
  }

  function snapCamera() {
    const t = camera.target;
    if (t) Object.assign(view, t);
    if (user) shownUser = Object.assign({}, user);
  }

  function stepCamera() {
    const t = camera.target;
    if (!t && !user) return false;
    const now = Date.now();
    const dt = camera.last ? Math.min(100, Math.max(1, now - camera.last)) : 16;
    camera.last = now;
    const instant = syncFrames || opts.animate === false;
    let moving = false;
    if (user && camera.nav) {
      if (!shownUser || shownUser.floorId !== user.floorId || instant || Math.hypot(user.x - shownUser.x, user.y - shownUser.y) > 15) {
        shownUser = Object.assign({}, user);
      } else {
        const k = 1 - Math.exp(-dt / 140);
        const x = shownUser.x + (user.x - shownUser.x) * k;
        const y = shownUser.y + (user.y - shownUser.y) * k;
        shownUser = Object.assign({}, user, { x, y });
        if (Math.hypot(user.x - x, user.y - y) > 0.03) moving = true;
        else { shownUser.x = user.x; shownUser.y = user.y; }
      }
    }
    if (t) {
      if (instant) snapCamera();
      else {
        const follow = camera.mode === "heading" || camera.mode === "north";
        const k = 1 - Math.exp(-dt / 180);
        const kr = 1 - Math.exp(-dt / 260);
        if (follow && camera.locked && shownUser) {
          view.cx = shownUser.x;
          view.cy = shownUser.y;
        } else {
          view.cx += (t.cx - view.cx) * k;
          view.cy += (t.cy - view.cy) * k;
          if (follow && Math.hypot(t.cx - view.cx, t.cy - view.cy) < 1.5) camera.locked = true;
        }
        view.ox += (t.ox - view.ox) * k;
        view.oy += (t.oy - view.oy) * k;
        view.scale = Math.exp(Math.log(view.scale) + (Math.log(t.scale) - Math.log(view.scale)) * k);
        view.angle = wrapAngle(view.angle + wrapAngle(t.angle - view.angle) * kr);
        const done = Math.hypot(t.cx - view.cx, t.cy - view.cy) * view.scale < 0.3 &&
          Math.abs(t.ox - view.ox) + Math.abs(t.oy - view.oy) < 0.3 &&
          Math.abs(t.scale - view.scale) / t.scale < 0.002 && Math.abs(wrapAngle(t.angle - view.angle)) < 0.002;
        if (done) {
          Object.assign(view, t);
          if (follow) camera.locked = true;
          else camera.target = null;
        } else moving = true;
      }
    }
    if (!moving) camera.last = 0;
    return moving;
  }

  function releaseCamera() {
    camera.mode = "";
    camera.target = null;
    camera.locked = false;
  }

  // The floor plan and labels are cached so moving the user marker is cheap.
  let cache = null;
  let cacheKey = "";
  let lastKey = "";
  if (opts.createCanvas) {
    try {
      const c = opts.createCanvas(Math.round(width * dpr), Math.round(height * dpr));
      const cc = c && c.getContext("2d");
      if (cc && typeof cc.fillText === "function" && typeof cc.setTransform === "function") cache = { canvas: c, ctx: cc };
    } catch (e) {
      cache = null;
    }
  }

  function baseKey() {
    return [floorId, view.cx, view.cy, view.scale, view.angle, view.ox, view.oy, insets.top, insets.bottom, selected ? selected.id : -1].join("|");
  }

  function draw() {
    const key = cache ? baseKey() : "";
    if (cache && key === cacheKey) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(cache.canvas, 0, 0);
    } else if (cache && key === lastKey) {
      // The view held still for a frame, so keep a copy for later frames.
      ctx = cache.ctx;
      drawBase();
      ctx = screen;
      cacheKey = key;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(cache.canvas, 0, 0);
    } else {
      drawBase();
    }
    lastKey = key;
    if (!layer) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawRoute();
    drawUser();
    if (camera.nav) drawCompass();
    drawAttribution();
  }

  function visibleBounds() {
    const c = [viewport.toWorld(view, 0, 0), viewport.toWorld(view, width, 0), viewport.toWorld(view, 0, height), viewport.toWorld(view, width, height)];
    const xs = c.map((p) => p[0]);
    const ys = c.map((p) => p[1]);
    return { minX: Math.min.apply(null, xs), maxX: Math.max.apply(null, xs), minY: Math.min.apply(null, ys), maxY: Math.max.apply(null, ys) };
  }

  function drawBase() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = BACKGROUND;
    ctx.fillRect(0, 0, width, height);
    if (!layer) return;

    const m = viewport.matrix(view);
    ctx.setTransform(m[0] * dpr, m[1] * dpr, m[2] * dpr, m[3] * dpr, m[4] * dpr, m[5] * dpr);
    const px = 1 / view.scale;
    ctx.lineJoin = "round";

    tracePath(ctx, layer.floor.outline);
    ctx.fillStyle = "#eceef1";
    ctx.fill();

    const vb = visibleBounds();
    for (const u of layer.units) {
      const b = u.bounds;
      if (b && (b.maxX < vb.minX || b.minX > vb.maxX || b.maxY < vb.minY || b.minY > vb.maxY)) continue;
      tracePath(ctx, u.rings);
      ctx.fillStyle = FILL[u.category] || FILL.nonpublic;
      ctx.fill();
      if (NO_STROKE.has(u.category)) {
        // Same-color stroke hides hairline seams between neighboring pieces.
        ctx.strokeStyle = ctx.fillStyle;
        ctx.lineWidth = 0.8 * px;
      } else {
        ctx.strokeStyle = "rgba(95, 99, 104, 0.28)";
        ctx.lineWidth = 0.7 * px;
      }
      ctx.stroke();
    }

    tracePath(ctx, layer.floor.outline);
    ctx.strokeStyle = "#b8bdc4";
    ctx.lineWidth = 1.2 * px;
    ctx.stroke();

    if (selected) {
      const u = venue.units[selected.unitId];
      tracePath(ctx, u.rings);
      ctx.fillStyle = "rgba(26, 115, 232, 0.22)";
      ctx.fill();
      ctx.strokeStyle = "#1a73e8";
      ctx.lineWidth = 1.6 * px;
      ctx.stroke();
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawLabelsAndIcons();
  }

  function drawRoute() {
    if (!route) return;
    const nav = camera.nav;
    const w = nav ? 9 : 6;
    const off = progress && progress.offRoute;
    route.legs.forEach((leg, li) => {
      if (leg.floorId !== floorId) return;
      const pts = leg.points.map((p) => viewport.toScreen(view, p.x, p.y));
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      const stroke = (from, to, color, width) => {
        ctx.beginPath();
        ctx.moveTo(from[0], from[1]);
        for (const p of to) ctx.lineTo(p[0], p[1]);
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.stroke();
      };
      if (pts.length > 1) {
        const rest = pts.slice(1);
        stroke(pts[0], rest, "#ffffff", w + 5);
        stroke(pts[0], rest, off ? "#c5221f" : "#1557b0", w + 2);
        stroke(pts[0], rest, off ? "#ea4335" : "#2f80ed", w);
        if (progress && li < progress.legIndex) stroke(pts[0], rest, "#bdc1c6", w + 2);
        else if (progress && li === progress.legIndex) {
          const done = [];
          for (let i = 1; i < pts.length && leg.start + leg.cum[i] <= progress.along; i++) done.push(pts[i]);
          const cur = pointAlong(leg, progress.along);
          done.push(viewport.toScreen(view, cur.x, cur.y));
          stroke(pts[0], done, "#bdc1c6", w + 2);
        }
        drawArrows(leg, li);
        if (nav && progress && li === progress.legIndex && !off) drawManeuver(leg);
      }
      if (leg.ride) {
        const e = pts[pts.length - 1];
        drawDot(e, "#1a73e8");
        const prev = pts.length > 1 ? pts[pts.length - 2] : [e[0], e[1] + 1];
        const below = prev[1] < e[1] - 4 || e[1] - 30 < insets.top;
        drawTag(e[0], e[1] + (below ? 20 : -20), "→ " + leg.ride.to, "#1a73e8");
      }
      if (li === 0 && !nav) drawDot(pts[0], "#1e8e3e");
      if (li === route.legs.length - 1) drawPin(pts[pts.length - 1]);
    });
    if (off && user && user.floorId === floorId) {
      const leg = route.legs[progress.legIndex];
      const q = pointAlong(leg, progress.along);
      const a = viewport.toScreen(view, user.x, user.y);
      const b = viewport.toScreen(view, q.x, q.y);
      ctx.save();
      if (ctx.setLineDash) ctx.setLineDash([4, 6]);
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.strokeStyle = "#d93025";
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.restore();
    }
  }

  /** A white arrow on the route marks the next turn. */
  function drawManeuver(leg) {
    const s = route.steps[progress.stepIndex];
    if (!s || (s.type !== "left" && s.type !== "right")) return;
    const span = Math.max(2.5, 22 / view.scale);
    const pts = [];
    for (let i = 0; i <= 8; i++) {
      const q = pointAlong(leg, s.at - span + (span * 2 * i) / 8);
      pts.push(viewport.toScreen(view, q.x, q.y));
    }
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 3.5;
    ctx.stroke();
    const e = pts[pts.length - 1];
    const f = pts[pts.length - 2];
    const a = Math.atan2(e[1] - f[1], e[0] - f[0]);
    ctx.beginPath();
    ctx.moveTo(e[0] + Math.cos(a) * 7, e[1] + Math.sin(a) * 7);
    ctx.lineTo(e[0] + Math.cos(a + 2.2) * 7, e[1] + Math.sin(a + 2.2) * 7);
    ctx.lineTo(e[0] + Math.cos(a - 2.2) * 7, e[1] + Math.sin(a - 2.2) * 7);
    ctx.closePath();
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.strokeStyle = "#1557b0";
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }

  function drawPin(p) {
    const x = p[0];
    const y = p[1];
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.bezierCurveTo(x - 4, y - 8, x - 10, y - 12, x - 10, y - 18);
    ctx.arc(x, y - 18, 10, Math.PI, 0);
    ctx.bezierCurveTo(x + 10, y - 12, x + 4, y - 8, x, y);
    ctx.closePath();
    ctx.fillStyle = "#d93025";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y - 18, 3.8, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
  }

  /** Small chevrons along the remaining route show the walking direction. */
  function drawArrows(leg, li) {
    if (progress && li < progress.legIndex) return;
    const gap = 44 / view.scale;
    const size = camera.nav ? 4.2 : 3.2;
    let from = leg.start + gap / 2;
    if (progress && li === progress.legIndex) from = Math.max(from, progress.along + gap / 2);
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = camera.nav ? 2 : 1.6;
    ctx.beginPath();
    for (let d = from; d < leg.start + leg.length - gap / 3; d += gap) {
      const q = pointAlong(leg, d);
      const s = viewport.toScreen(view, q.x, q.y);
      if (s[0] < 0 || s[1] < 0 || s[0] > width || s[1] > height) continue;
      const h = (q.headingDeg * Math.PI) / 180;
      const f = viewport.toScreen(view, q.x + Math.sin(h), q.y + Math.cos(h));
      const a = Math.atan2(f[1] - s[1], f[0] - s[0]);
      const tx = s[0] + Math.cos(a) * 1.5;
      const ty = s[1] + Math.sin(a) * 1.5;
      ctx.moveTo(tx + Math.cos(a + 2.4) * size, ty + Math.sin(a + 2.4) * size);
      ctx.lineTo(tx, ty);
      ctx.lineTo(tx + Math.cos(a - 2.4) * size, ty + Math.sin(a - 2.4) * size);
    }
    ctx.stroke();
  }

  /** Compass showing where north is on the rotated map. */
  function drawCompass() {
    const x = insets.left + 26;
    const y = height - insets.bottom - 46;
    const a = view.angle - northAngle;
    ctx.beginPath();
    ctx.arc(x, y, 16, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255, 255, 255, 0.95)";
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(60, 64, 67, 0.2)";
    ctx.stroke();
    const dx = -Math.sin(a);
    const dy = -Math.cos(a);
    const tri = (k, color) => {
      ctx.beginPath();
      ctx.moveTo(x + dx * 11 * k, y + dy * 11 * k);
      ctx.lineTo(x - dy * 4, y + dx * 4);
      ctx.lineTo(x + dy * 4, y - dx * 4);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
    };
    tri(1, "#d93025");
    tri(-1, "#9aa0a6");
  }

  function drawDot(p, color) {
    ctx.beginPath();
    ctx.arc(p[0], p[1], 7, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
  }

  function drawTag(x, y, text, color) {
    ctx.font = "600 11px " + FONT;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const w = ctx.measureText(text).width + 12;
    ctx.fillStyle = color;
    pill(x - w / 2, y - 10, w, 20);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(text, x, y);
  }

  function pill(x, y, w, h) {
    const r = h / 2;
    ctx.beginPath();
    ctx.arc(x + r, y + r, r, Math.PI / 2, Math.PI * 1.5);
    ctx.arc(x + w - r, y + r, r, -Math.PI / 2, Math.PI / 2);
    ctx.closePath();
    ctx.fill();
  }

  function drawUser() {
    const u = camera.nav && shownUser && user ? shownUser : user;
    if (!u || u.floorId !== floorId) return;
    const p = viewport.toScreen(view, u.x, u.y);
    const off = progress && progress.offRoute;
    const color = off ? "#d93025" : u.source === "sim" ? "#e37400" : u.state === "low" ? "#80868b" : "#1a73e8";
    const r = Math.max(12, (u.accuracyM || 3) * view.scale);
    ctx.beginPath();
    ctx.arc(p[0], p[1], r, 0, Math.PI * 2);
    ctx.fillStyle = off ? "rgba(217, 48, 37, 0.16)" : "rgba(26, 115, 232, 0.15)";
    ctx.fill();
    let a;
    if (camera.mode === "heading") a = -Math.PI / 2;
    else {
      const h = ((u.headingDeg || 0) * Math.PI) / 180;
      const q = viewport.toScreen(view, u.x + Math.sin(h), u.y + Math.cos(h));
      a = Math.atan2(q[1] - p[1], q[0] - p[0]);
    }
    if (camera.nav) {
      ctx.beginPath();
      ctx.arc(p[0], p[1], 15, 0, Math.PI * 2);
      ctx.fillStyle = "#ffffff";
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "rgba(60, 64, 67, 0.25)";
      ctx.stroke();
      const pt = (d, o) => [p[0] + Math.cos(a + o) * d, p[1] + Math.sin(a + o) * d];
      const tip = pt(11, 0);
      const l = pt(10, 2.45);
      const rr = pt(10, -2.45);
      const m = pt(4, Math.PI);
      ctx.beginPath();
      ctx.moveTo(tip[0], tip[1]);
      ctx.lineTo(l[0], l[1]);
      ctx.lineTo(m[0], m[1]);
      ctx.lineTo(rr[0], rr[1]);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      return;
    }
    ctx.beginPath();
    ctx.moveTo(p[0] + Math.cos(a) * 17, p[1] + Math.sin(a) * 17);
    ctx.lineTo(p[0] + Math.cos(a + 2.2) * 9, p[1] + Math.sin(a + 2.2) * 9);
    ctx.lineTo(p[0] + Math.cos(a - 2.2) * 9, p[1] + Math.sin(a - 2.2) * 9);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(p[0], p[1], 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
  }

  function drawLabelsAndIcons() {
    const zoom = view.scale / view.fitScale;
    const fontSize = camera.nav && zoom >= 2 ? 13 : zoom >= 2.5 ? 12 : 11;
    ctx.font = "500 " + fontSize + "px " + FONT;
    if (widthSize !== fontSize) {
      widths = {};
      widthSize = fontSize;
    }
    shown = labels.layoutLabels(layer.places, {
      project: (x, y) => viewport.toScreen(view, x, y),
      measure,
      scale: view.scale,
      fitScale: view.fitScale,
      width,
      height,
      fontSize,
      clip: { left: insets.left, top: insets.top, right: width - insets.right, bottom: height - insets.bottom - 22 },
      selectedId: selected ? selected.id : -1
    });

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    for (const l of shown) {
      if (l.selected) continue;
      const top = l.y - ((l.lines.length - 1) * l.lineH) / 2;
      ctx.lineWidth = 3;
      ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
      ctx.fillStyle = TEXT[l.place.kind] || "#3c4043";
      l.lines.forEach((t, i) => {
        ctx.strokeText(t, l.x, top + i * l.lineH);
        ctx.fillText(t, l.x, top + i * l.lineH);
      });
    }

    const taken = shown.map((l) => l.rect);
    const gap = zoom < 1.4 ? 14 : 9;
    for (const ic of layer.icons) {
      if (ic.kind === "stairs" && zoom < 2) continue;
      const s = viewport.toScreen(view, ic.x, ic.y);
      if (s[0] < -10 || s[1] < -10 || s[0] > width + 10 || s[1] > height + 10) continue;
      const rect = { x: s[0] - gap, y: s[1] - gap, w: gap * 2, h: gap * 2 };
      if (taken.some((r) => labels.overlaps(r, rect))) continue;
      taken.push(rect);
      drawIcon(ctx, ic.kind, s[0], s[1]);
    }

    const sel = shown.find((l) => l.selected);
    if (sel) {
      ctx.font = "600 " + fontSize + "px " + FONT;
      const r = sel.rect;
      ctx.fillStyle = "#1a73e8";
      ctx.fillRect(r.x - 3, r.y - 2, r.w + 6, r.h + 4);
      ctx.fillStyle = "#ffffff";
      const top = sel.y - ((sel.lines.length - 1) * sel.lineH) / 2;
      sel.lines.forEach((t, i) => ctx.fillText(t, sel.x, top + i * sel.lineH));
    }
  }

  function drawAttribution() {
    const text = venue.venue.attribution || "";
    if (!text) return;
    ctx.font = "10px " + FONT;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const w = ctx.measureText(text).width;
    const x = insets.left + 8;
    const y = height - insets.bottom - 12;
    ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
    ctx.fillRect(x - 4, y - 8, w + 8, 16);
    ctx.fillStyle = "#5f6368";
    ctx.fillText(text, x, y);
  }

  function placeAt(sx, sy) {
    if (!layer) return null;
    for (const l of shown) {
      const r = l.rect;
      if (sx >= r.x && sx <= r.x + r.w && sy >= r.y && sy <= r.y + r.h) return l.place;
    }
    const w = viewport.toWorld(view, sx, sy);
    for (let i = layer.units.length - 1; i >= 0; i--) {
      const u = layer.units[i];
      const p = layer.placeByUnit[u.id];
      if (!p) continue;
      const b = u.bounds;
      if (w[0] < b.minX || w[0] > b.maxX || w[1] < b.minY || w[1] > b.maxY) continue;
      if (geo.pointInRings(u.rings, w[0], w[1])) return p;
    }
    return null;
  }

  const input = gestures.createGestures(view, {
    onChange() {
      releaseCamera();
      invalidate();
      if (opts.onUserMove) opts.onUserMove();
    },
    onTap(sx, sy) {
      if (opts.onTapMap) {
        const w = viewport.toWorld(view, sx, sy);
        if (opts.onTapMap({ floorId, x: w[0], y: w[1] })) return;
      }
      const p = placeAt(sx, sy);
      selected = p && p !== selected ? p : null;
      invalidate();
      if (opts.onSelectPlace) opts.onSelectPlace(selected);
    }
  });

  function setFloor(id) {
    if (!floors[id] || id === floorId) return false;
    const first = floorId == null;
    floorId = id;
    layer = prepare(id);
    selected = null;
    if (first) {
      viewport.fitPoints(view, layer.points, area);
    } else {
      // Keep the current view so floors stay aligned, but refresh zoom limits.
      const keep = { cx: view.cx, cy: view.cy, scale: view.scale, ox: view.ox, oy: view.oy };
      viewport.fitPoints(view, layer.points, area);
      view.cx = keep.cx;
      view.cy = keep.cy;
      if (camera.nav) { view.ox = keep.ox; view.oy = keep.oy; }
      view.scale = Math.min(view.maxScale, Math.max(view.minScale, keep.scale));
    }
    invalidate();
    return true;
  }

  function zoomBy(factor) {
    if (camera.mode === "heading" || camera.mode === "north") {
      camera.zoom = Math.min(view.maxScale, Math.max(view.minScale, (camera.zoom || navScale()) * factor));
      aim();
      return;
    }
    camera.target = null;
    viewport.zoomAt(view, factor);
    invalidate();
  }

  setFloor(opts.floorId || venue.defaultFloor || venue.floors[0].id);

  return {
    view,
    setFloor,
    getFloor: () => floorId,
    zoomIn: () => zoomBy(1.5),
    zoomOut: () => zoomBy(1 / 1.5),
    resetView() {
      viewport.fitPoints(view, layer.points, area);
      invalidate();
    },
    touchStart: input.start,
    touchMove: input.move,
    touchEnd: input.end,
    touchCancel: input.cancel,
    placeAt,
    setRoute(r) {
      route = r || null;
      progress = null;
      invalidate();
    },
    setProgress(p) {
      progress = p;
      invalidate();
    },
    /** Switch the navigation camera: "heading", "north", "overview", "free" or "off". */
    setCamera(mode) {
      if (mode === "off") {
        releaseCamera();
        camera.nav = false;
        camera.zoom = 0;
        camera.heading = null;
        shownUser = null;
        view.angle = baseAngle;
        view.ox = area.x + area.width / 2;
        view.oy = area.y + area.height / 2;
        invalidate();
        return;
      }
      camera.nav = true;
      releaseCamera();
      if (mode === "free") { invalidate(); return; }
      camera.mode = mode;
      if (mode === "overview") {
        const pts = [];
        if (route) for (const l of route.legs) if (l.floorId === floorId) for (const p of l.points) pts.push([p.x, p.y]);
        if (user && user.floorId === floorId) pts.push([user.x, user.y]);
        const tmp = Object.assign({}, view, { angle: baseAngle });
        const pad = Math.max(0, Math.min(30, area.height / 6));
        viewport.fitPoints(tmp, pts.length ? pts : layer.points, { x: area.x + pad, y: area.y + pad, width: Math.max(40, area.width - pad * 2), height: Math.max(40, area.height - pad * 2) });
        camera.target = { cx: tmp.cx, cy: tmp.cy, ox: tmp.ox, oy: tmp.oy, angle: baseAngle, scale: Math.min(view.fitScale * 3, Math.max(view.minScale, tmp.scale)) };
        invalidate();
        return;
      }
      aim();
    },
    getCamera: () => camera.mode || (camera.nav ? "free" : "off"),
    setUser(u, follow, heading) {
      const jumped = !user || !u || user.floorId !== u.floorId || Math.hypot(user.x - u.x, user.y - u.y) > 15;
      user = u ? Object.assign({}, u) : null;
      if (!user) shownUser = null;
      if (camera.nav) {
        if (heading != null) {
          // Ignore small wobble so the map does not sway while walking.
          const d = camera.heading == null ? 999 : Math.abs(((heading - camera.heading + 540) % 360) - 180);
          if (jumped || d > 4) camera.heading = heading;
        } else if (user) camera.heading = user.headingDeg || 0;
        if (jumped && camera.locked && user) { view.cx = user.x; view.cy = user.y; }
        aim();
        invalidate();
        return;
      }
      if (user && follow && user.floorId === floorId) {
        // Recenter only once the marker drifts away from the middle.
        const s = viewport.toScreen(view, user.x, user.y);
        const slack = follow === "soft" ? Math.min(area.width, area.height) * 0.18 : 0;
        if (Math.hypot(s[0] - view.ox, s[1] - view.oy) > slack) {
          view.cx = user.x;
          view.cy = user.y;
        }
      }
      invalidate();
    },
    selectPlace(p) {
      selected = p && p.floorId === floorId ? p : null;
      invalidate();
    },
    focus(x, y, zoom) {
      releaseCamera();
      view.cx = x;
      view.cy = y;
      if (zoom) view.scale = Math.min(view.maxScale, Math.max(view.minScale, view.fitScale * zoom));
      invalidate();
    },
    fitRoute() {
      if (!route) return;
      releaseCamera();
      const pts = [];
      for (const l of route.legs) if (l.floorId === floorId) for (const p of l.points) pts.push([p.x, p.y]);
      if (!pts.length) return;
      const keep = { fitScale: view.fitScale, minScale: view.minScale, maxScale: view.maxScale };
      const pad = Math.max(0, Math.min(30, area.height / 6));
      viewport.fitPoints(view, pts, { x: area.x + pad, y: area.y + pad, width: Math.max(40, area.width - pad * 2), height: Math.max(40, area.height - pad * 2) });
      Object.assign(view, keep);
      view.scale = Math.min(view.fitScale * 3, Math.max(view.minScale, view.scale));
      invalidate();
    },
    setInsets(next) {
      Object.assign(insets, next);
      area.y = insets.top + 12;
      area.height = Math.max(80, height - insets.top - insets.bottom - 40);
      if (camera.mode === "heading" || camera.mode === "north") aim();
      else if (!camera.nav) view.oy = area.y + area.height / 2;
      invalidate();
    },
    getLabels: () => shown,
    draw,
    invalidate,
    destroy() {
      destroyed = true;
      cache = null;
    }
  };
}

module.exports = { createMapRenderer };

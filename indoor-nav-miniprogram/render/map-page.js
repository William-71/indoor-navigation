/**
 * render/map-page.js — connects the map renderer to pages/index.
 */
const venueData = require("../data/apm.js");
const venueLib = require("../core/venue.js");
const { createMapRenderer } = require("./map-renderer.js");
const navPage = require("./nav-page.js");

const MAX_DPR = 2;
const FLOOR_ROW = 36;
const CONTROLS_WIDTH = 54;

function pixelRatio(dpr) {
  return Math.min(MAX_DPR, dpr || 1);
}

function load(page) {
  page.venue = venueLib.decodeVenue(venueData);
  page.setFloor(page.venue.defaultFloor, venueLib.floorLabels(page.venue));
  navPage.init(page);
}

function mount(page, canvas, ctx, width, height, dpr) {
  if (!page.venue) load(page);
  page.mapSize = { width, height };
  const query = wx.createSelectorQuery();
  query.select(".search-card").boundingClientRect();
  query.select(".bottom-sheet").boundingClientRect();
  query.exec((res) => {
    const card = res && res[0];
    const sheet = res && res[1];
    const top = card ? card.bottom : page.data.safeTop + 200;
    const bottom = sheet ? height - sheet.top : 60 + page.data.safeBottom;

    page.mapInsets = { top, bottom, right: CONTROLS_WIDTH };
    page.map = createMapRenderer({
      canvas,
      ctx,
      width,
      height,
      dpr,
      venue: page.venue,
      createCanvas: typeof wx.createOffscreenCanvas === "function"
        ? (w, h) => wx.createOffscreenCanvas({ type: "2d", width: w, height: h })
        : null,
      floorId: page.data.activeFloor,
      insets: page.mapInsets,
      onSelectPlace: (place) => navPage.onSelectPlace(page, place),
      onTapMap: (pt) => navPage.onTapMap(page, pt),
      onUserMove: () => navPage.onUserMove(page)
    });
    page.map.draw();
    page.setData({ mapMounted: true });
    layoutControls(page, top);
  });
}

/** Fit the floor list and zoom buttons into the space between the panels. */
function layoutControls(page, top) {
  const size = page.mapSize;
  if (!size) return;
  const nav = page.data.navigating;
  const bottom = nav ? page.data.navBarHeight : page.data.controlsBottom;
  const room = size.height - bottom - top - 8;
  const base = 42 + 10 + 8;
  const zoomH = 81 + 10;
  const showZoom = room - base - zoomH >= FLOOR_ROW * 2;
  const left = room - base - (showZoom ? zoomH : 0);
  const rows = Math.max(1, Math.min(nav ? 3 : 6, page.data.floors.length, Math.floor(left / FLOOR_ROW)));
  page.floorRows = rows;
  page.setData({
    showZoom,
    floorListHeight: rows * FLOOR_ROW,
    floorScrollTop: scrollTopFor(page, page.data.activeFloor, rows)
  });
}

/** Measure the panels after they change and lay out the map around them. */
function relayout(page, done) {
  if (!page.map) return;
  const nav = page.data.navigating;
  const q = wx.createSelectorQuery();
  q.select(nav ? ".guide-stack" : ".search-card").boundingClientRect();
  q.select(".nav-bar").boundingClientRect();
  q.exec((res) => {
    if (!page.map || page.data.navigating !== nav) return;
    const head = res && res[0];
    const bar = res && res[1];
    if (nav && bar) page.setData({ navBarHeight: Math.round(page.mapSize.height - bar.top + 10) });
    const top = head ? head.bottom : page.data.safeTop + (nav ? 90 : 200);
    page.map.setInsets(nav ? { top, bottom: page.data.navBarHeight - 10 } : { top, bottom: page.mapInsets.bottom });
    layoutControls(page, top);
    if (done) done();
  });
}

function scrollTopFor(page, id, rows) {
  const i = page.data.floors.indexOf(id);
  if (i < 0) return 0;
  return Math.max(0, (i - Math.floor(rows / 2)) * FLOOR_ROW);
}

function setFloor(page, id) {
  if (page.map) page.map.setFloor(String(id));
  if (page.floorRows) page.setData({ floorScrollTop: scrollTopFor(page, String(id), page.floorRows) });
}

function zoom(page, dir) {
  if (!page.map) return;
  if (dir > 0) page.map.zoomIn();
  else page.map.zoomOut();
}

function points(e) {
  const list = (e && e.touches) || [];
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    out.push({ x: t.x != null ? t.x : t.clientX, y: t.y != null ? t.y : t.clientY });
  }
  return out;
}

function touch(page, type, e) {
  const map = page.map;
  if (!map) return;
  if (type === "start") map.touchStart(points(e));
  else if (type === "move") map.touchMove(points(e));
  else if (type === "end") map.touchEnd(points(e));
  else map.touchCancel();
}

function destroy(page) {
  navPage.destroy(page);
  if (page.map) page.map.destroy();
  page.map = null;
}

navPage.setLayout(relayout);

module.exports = { pixelRatio, load, mount, setFloor, zoom, touch, destroy, relayout };

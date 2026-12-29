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
      floorId: page.data.activeFloor,
      insets: page.mapInsets,
      onSelectPlace: (place) => navPage.onSelectPlace(page, place),
      onTapMap: (pt) => navPage.onTapMap(page, pt),
      onUserMove: () => navPage.onUserMove(page)
    });
    page.map.draw();

    // Locate button and zoom group below the floor list, plus gaps.
    const others = 42 + 81 + 20 + 16;
    const room = height - page.data.controlsBottom - top - others;
    const rows = Math.max(3, Math.min(6, page.data.floors.length, Math.floor(room / FLOOR_ROW)));
    page.setData({
      mapMounted: true,
      floorListHeight: rows * FLOOR_ROW,
      floorScrollTop: scrollTopFor(page, page.data.activeFloor, rows)
    });
  });
}

function scrollTopFor(page, id, rows) {
  const i = page.data.floors.indexOf(id);
  if (i < 0) return 0;
  return Math.max(0, (i - Math.floor(rows / 2)) * FLOOR_ROW);
}

function setFloor(page, id) {
  if (page.map) page.map.setFloor(String(id));
  if (page.data.navigating || page.data.hasRoute) {
    page.setData({ floorScrollTop: scrollTopFor(page, String(id), page.data.navigating ? 3 : 4) });
  }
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

module.exports = { pixelRatio, load, mount, setFloor, zoom, touch, destroy };

/**
 * core/gestures.js — turn touch points into pan, pinch-zoom and tap.
 */
const viewport = require("./viewport.js");

const TAP_SLOP = 8;

function createGestures(view, handlers) {
  const h = handlers || {};
  let mode = null;
  let last = null;
  let start = null;
  let moved = false;

  function begin(points) {
    if (points.length >= 2) {
      const a = points[0];
      const b = points[1];
      mode = "pinch";
      moved = true;
      last = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
    } else if (points.length === 1) {
      mode = "pan";
      last = { x: points[0].x, y: points[0].y };
    } else {
      mode = null;
      last = null;
    }
  }

  return {
    start(points) {
      if (!mode) {
        moved = false;
        start = points[0] ? { x: points[0].x, y: points[0].y } : null;
      }
      begin(points);
    },
    move(points) {
      if (!mode || !points.length) return;
      if ((points.length >= 2) !== (mode === "pinch")) {
        begin(points);
        return;
      }
      if (mode === "pan") {
        const p = points[0];
        if (!moved && start && Math.hypot(p.x - start.x, p.y - start.y) < TAP_SLOP) return;
        moved = true;
        viewport.panBy(view, p.x - last.x, p.y - last.y);
        last = { x: p.x, y: p.y };
      } else {
        const a = points[0];
        const b = points[1];
        const x = (a.x + b.x) / 2;
        const y = (a.y + b.y) / 2;
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        viewport.panBy(view, x - last.x, y - last.y);
        if (last.d > 0 && d > 0) viewport.zoomAt(view, d / last.d, x, y);
        last = { x, y, d };
      }
      if (h.onChange) h.onChange();
    },
    end(points) {
      if (!mode) return;
      if (points.length) {
        begin(points);
        return;
      }
      const tap = !moved && start;
      mode = null;
      last = null;
      if (tap && h.onTap) h.onTap(start.x, start.y);
      start = null;
    },
    cancel() {
      mode = null;
      last = null;
      start = null;
    }
  };
}

module.exports = { createGestures };

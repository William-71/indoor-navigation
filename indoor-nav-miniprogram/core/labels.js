/**
 * core/labels.js — choose which place labels fit on screen without overlap.
 */

const KIND_WEIGHT = {
  shop: 1,
  food: 1,
  cinema: 0.9,
  bank: 0.9,
  service: 0.7,
  transit: 0.7,
  nursery: 0.5,
  restroom: 0.4
};
const GENERIC = new Set(["餐饮", "小食"]);

function priority(place) {
  const w = KIND_WEIGHT[place.kind] || 0.5;
  const g = GENERIC.has(place.label) ? 0.15 : 1;
  return (place.radiusM || 1) * w * g;
}

/** Split a label into at most two lines that fit maxWidth. */
function wrap(text, maxWidth, measure) {
  if (measure(text) <= maxWidth) return [text];
  const words = text.indexOf(" ") > 0 ? text.split(" ") : null;
  if (words) {
    let best = null;
    for (let i = 1; i < words.length; i++) {
      const a = words.slice(0, i).join(" ");
      const b = words.slice(i).join(" ");
      const w = Math.max(measure(a), measure(b));
      if (!best || w < best.w) best = { w, lines: [a, b] };
    }
    if (best.w <= maxWidth) return best.lines;
    return [ellipsis(text, maxWidth, measure)];
  }
  const chars = Array.from(text);
  if (/[\u3400-\u9fff]/.test(text) && chars.length > 3) {
    const mid = Math.ceil(chars.length / 2);
    const a = chars.slice(0, mid).join("");
    const b = chars.slice(mid).join("");
    if (measure(a) <= maxWidth && measure(b) <= maxWidth) return [a, b];
  }
  return [ellipsis(text, maxWidth, measure)];
}

function ellipsis(text, maxWidth, measure) {
  const chars = Array.from(text);
  while (chars.length > 1 && measure(chars.join("") + "…") > maxWidth) chars.pop();
  return chars.join("").trim() + "…";
}

function overlaps(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/**
 * places: decoded places on one floor.
 * opts: { project(x, y) -> [sx, sy], measure(text) -> px, scale, fitScale,
 *         width, height, fontSize, reserved: [rect], selectedId }
 */
function layoutLabels(places, opts) {
  const fontSize = opts.fontSize || 11;
  const lineH = Math.round(fontSize * 1.25);
  const zoom = opts.scale / (opts.fitScale || opts.scale);
  const taken = (opts.reserved || []).slice();
  const out = [];

  const sorted = places.slice().sort((a, b) => {
    if (a.id === opts.selectedId) return -1;
    if (b.id === opts.selectedId) return 1;
    return priority(b) - priority(a) || a.id - b.id;
  });

  // At the overview zoom only the larger, better-known places are labeled.
  const minPriority = zoom < 1.4 ? 1.6 : zoom < 2.5 ? 0.8 : 0;
  const maxLabels = zoom < 1.4 ? 14 : zoom < 2.5 ? 30 : Infinity;

  const clip = opts.clip || { left: 0, top: 0, right: opts.width, bottom: opts.height };
  const restrooms = [];

  for (const p of sorted) {
    const selected = p.id === opts.selectedId;
    if (!selected && (out.length >= maxLabels || priority(p) < minPriority)) continue;
    const s = opts.project(p.x, p.y);
    if (s[0] < clip.left || s[1] < clip.top || s[0] > clip.right || s[1] > clip.bottom) continue;

    let text = p.label;
    if (p.kind === "restroom" && !selected) {
      // One label per restroom block.
      if (restrooms.some((r) => Math.hypot(r.x - p.x, r.y - p.y) < 15)) continue;
      text = "洗手间";
    }

    const room = (p.radiusM || 1) * opts.scale * 2.6;
    const maxWidth = selected ? 180 : Math.max(84, Math.min(130, room));
    const lines = wrap(text, maxWidth, opts.measure);
    let w = 0;
    for (const l of lines) w = Math.max(w, opts.measure(l));
    const h = lines.length * lineH;
    const x = Math.min(clip.right - w / 2 - 4, Math.max(clip.left + w / 2 + 4, s[0]));
    if (!selected && Math.abs(x - s[0]) > 24) continue;
    const rect = { x: x - w / 2 - 3, y: s[1] - h / 2 - 2, w: w + 6, h: h + 4 };
    if (!selected && taken.some((t) => overlaps(t, rect))) continue;
    taken.push(rect);
    if (p.kind === "restroom") restrooms.push(p);
    out.push({ place: p, x, y: s[1], lines, lineH, rect, selected });
  }
  return out;
}

module.exports = { layoutLabels, wrap, priority, overlaps };

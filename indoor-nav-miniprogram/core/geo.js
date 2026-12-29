/**
 * core/geo.js — geometry helpers in venue meters and screen pixels.
 */

function toLocal(geo, lon, lat) {
  return [(lon - geo.lon0) * geo.metersPerDegLon, (lat - geo.lat0) * geo.metersPerDegLat];
}

function toLonLat(geo, x, y) {
  return [geo.lon0 + x / geo.metersPerDegLon, geo.lat0 + y / geo.metersPerDegLat];
}

function ringBounds(rings) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rings) {
    for (const p of r.exterior) {
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
  }
  return { minX, minY, maxX, maxY };
}

function pointInRing(ring, x, y) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) {
      inside = !inside;
    }
  }
  return inside;
}

function pointInRings(rings, x, y) {
  for (const r of rings) {
    if (pointInRing(r.exterior, x, y) && !r.holes.some((h) => pointInRing(h, x, y))) return true;
  }
  return false;
}

function ringArea(ring) {
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    s += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
  }
  return Math.abs(s / 2);
}

function ringsArea(rings) {
  let a = 0;
  for (const r of rings) {
    a += ringArea(r.exterior);
    for (const h of r.holes) a -= ringArea(h);
  }
  return a;
}

function centroid(ring) {
  let x = 0;
  let y = 0;
  for (const p of ring) {
    x += p[0];
    y += p[1];
  }
  return [x / ring.length, y / ring.length];
}

module.exports = { toLocal, toLonLat, ringBounds, pointInRing, pointInRings, ringsArea, centroid };

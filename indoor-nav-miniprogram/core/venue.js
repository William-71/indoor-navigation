/**
 * core/venue.js — decode packed venue data into the schemaVersion 1 format.
 */
const geo = require("./geo.js");

function decodeRing(flat) {
  const out = [];
  let x = flat[0];
  let y = flat[1];
  out.push([x / 10, y / 10]);
  for (let i = 2; i < flat.length; i += 2) {
    x += flat[i];
    y += flat[i + 1];
    out.push([x / 10, y / 10]);
  }
  return out;
}

function decodeRings(packed) {
  return packed.map((r) => ({ exterior: decodeRing(r[0]), holes: r.slice(1).map(decodeRing) }));
}

function decodeVenue(src) {
  if (!src || src.schemaVersion !== 1) throw new Error("Unsupported venue schema");
  if (src.format !== "apm-packed-1") return src;
  const d = src.dict;
  const walkable = new Set(d.walkable);
  const floors = src.floors.map((f) => {
    const rings = decodeRings(f.rings);
    return {
      id: f.id,
      ordinal: f.ordinal,
      labelZh: f.labelZh,
      labelEn: f.labelEn,
      z: f.z,
      outline: rings,
      bounds: geo.ringBounds(rings)
    };
  });
  const fid = (i) => floors[i].id;

  const units = src.units.map((u, id) => {
    const category = d.categories[u[1]];
    const rings = decodeRings(u[2]);
    return {
      id,
      floorId: fid(u[0]),
      category,
      walkable: walkable.has(category),
      rings,
      bounds: geo.ringBounds(rings)
    };
  });

  const nodes = [];
  for (let i = 0; i < src.nodes.length; i += 4) {
    const f = floors[src.nodes[i]];
    nodes.push({
      id: i / 4,
      floorId: f.id,
      x: src.nodes[i + 1] / 10,
      y: src.nodes[i + 2] / 10,
      z: f.z,
      category: d.nodeCategories[src.nodes[i + 3]]
    });
  }

  const edges = [];
  for (let i = 0; i < src.edges.length; i += 6) {
    const e = {
      from: src.edges[i],
      to: src.edges[i + 1],
      kind: d.edgeKinds[src.edges[i + 2]],
      meters: src.edges[i + 3] / 10,
      oneway: false,
      access: d.access[src.edges[i + 5]]
    };
    if (src.edges[i + 4] >= 0) e.connectorId = src.edges[i + 4];
    edges.push(e);
  }

  const counters = {};
  const connectors = src.connectors.map((c, id) => {
    const kind = d.edgeKinds[c[0]];
    counters[kind] = (counters[kind] || 0) + 1;
    return { id, kind, nameZh: c[1] + " " + counters[kind], floors: c[2].map(fid) };
  });

  const places = src.places.map((p, id) => ({
    id,
    kind: d.placeKinds[p[1]],
    label: p[2],
    aliases: p[8],
    floorId: fid(p[0]),
    nodeId: p[3] >= 0 ? p[3] : null,
    unitId: p[4],
    x: p[5] / 10,
    y: p[6] / 10,
    radiusM: p[7] / 10
  }));

  return {
    schemaVersion: 1,
    venue: src.venue,
    frame: src.frame,
    geo: src.geo,
    bounds: src.bounds,
    defaultFloor: src.defaultFloor,
    floors,
    units,
    nodes,
    edges,
    connectors,
    places,
    anchors: [],
    beacons: { uuid: "", items: [] }
  };
}

/** Group drawing data by floor so the renderer can switch floors cheaply. */
function indexFloors(venue) {
  const byFloor = {};
  for (const f of venue.floors) byFloor[f.id] = { floor: f, units: [], places: [] };
  for (const u of venue.units) byFloor[u.floorId].units.push(u);
  for (const p of venue.places) byFloor[p.floorId].places.push(p);
  return byFloor;
}

function floorLabels(venue) {
  return venue.floors.slice().sort((a, b) => b.ordinal - a.ordinal).map((f) => f.id);
}

module.exports = { decodeVenue, indexFloors, floorLabels };

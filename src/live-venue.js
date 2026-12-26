/** Build a walkable graph from Lands Department indoor features fetched in the browser. */

const WALK_CATS = new Set(["walkway", "lobby", "elevator", "stairs", "escalator", "ramp", "parking", "road", "steps", "unenclosedarea"]);
const DEST_CATS = new Set(["room", "theater", "foodservice", "office", "auditorium", "classroom", "restroom.female", "restroom.male", "restroom.wheelchair", "restroom.unisex", "mothersroom"]);
const VERT_CATS = new Set(["elevator", "escalator", "stairs", "ramp"]);
const MATCH_DIST = { elevator: 4, escalator: 10, stairs: 8, ramp: 10 };
const KIND = { elevator: "lift", escalator: "escalator", stairs: "stairs", ramp: "ramp" };
const KIND_ZH = { lift: "升降機", escalator: "扶手電梯", stairs: "樓梯", ramp: "斜道" };
const KIND_PREFIX = { lift: "L", escalator: "E", stairs: "S", ramp: "R" };
const CATEGORY_ZH = {
  walkway: "通道",
  lobby: "大堂",
  elevator: "升降機",
  stairs: "樓梯",
  escalator: "扶手電梯",
  ramp: "斜道",
  parking: "停車場",
  road: "行車道",
  steps: "梯級",
  unenclosedarea: "開放範圍",
  room: "單位",
  foodservice: "餐飲單位",
};
const GENERIC = new Set(["corridor", "stairs", "lift", "escalator", "ramp", "shop", "store", "planter", "walkway"]);

const WFS = "https://mapapi.hkmapservice.gov.hk/ogc/wfs/indoor";

export async function fetchIndoorFeatures(venueId) {
  const features = ["level_polygon", "unit_polygon", "opening_line", "occupant_point"];
  const out = {};
  for (const feature of features) {
    const filt = encodeURIComponent(`venue_id='${venueId}'`);
    const url = `${WFS}/${feature}?service=WFS&version=1.1.0&request=GetFeature&outputFormat=application/json&cql_filter=${filt}`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`地政總署室內地圖沒有傳回 ${feature}（HTTP ${response.status}）。`);
    const body = await response.json();
    out[feature] = body.features || [];
  }
  return out;
}

function ringsOf(geometry) {
  if (!geometry) return [];
  if (geometry.type === "Polygon") return [geometry.coordinates];
  if (geometry.type === "MultiPolygon") return geometry.coordinates;
  return [];
}

function projectRing(ring, project) {
  const pts = [];
  for (const coord of ring) {
    const [x, y] = project(coord[0], coord[1]);
    const point = [Math.round(x * 100) / 100, Math.round(y * 100) / 100];
    if (!pts.length || pts[pts.length - 1][0] !== point[0] || pts[pts.length - 1][1] !== point[1]) pts.push(point);
  }
  if (pts.length >= 2 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
  return pts.length >= 3 ? pts : null;
}

function centroid(ring) {
  let x = 0;
  let y = 0;
  for (const point of ring) {
    x += point[0];
    y += point[1];
  }
  return { x: x / ring.length, y: y / ring.length };
}

function bboxOf(ring) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of ring) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { minX, minY, maxX, maxY };
}

function bboxGap(a, b) {
  const dx = a.minX > b.maxX ? a.minX - b.maxX : b.minX > a.maxX ? b.minX - a.maxX : 0;
  const dy = a.minY > b.maxY ? a.minY - b.maxY : b.minY > a.maxY ? b.minY - a.maxY : 0;
  return Math.hypot(dx, dy);
}

function arabicFloorName(zh) {
  const digits = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  return zh.replace(/([一二三四五六七八九十]+)樓/g, (all, raw) => {
    if (raw === "十") return "10樓";
    if (raw.startsWith("十")) return `${10 + (digits[raw.slice(1)] || 0)}樓`;
    if (raw.endsWith("十")) return `${(digits[raw[0]] || 0) * 10}樓`;
    if (raw.includes("十")) {
      const [tens, ones] = raw.split("十");
      return `${(digits[tens] || 0) * 10 + (digits[ones] || 0)}樓`;
    }
    return digits[raw] ? `${digits[raw]}樓` : all;
  });
}

function floorLabel(props, ordinal) {
  const zh = (props.level_name_zh || "").trim();
  const en = (props.level_name_en || "").trim();
  const short = (props.level_short_name_en || "").trim();
  const key = en.toLowerCase();
  if (zh) return { labelZh: arabicFloorName(zh), labelEn: short || en || zh };
  if (key.includes("ground") || short.toUpperCase() === "G/F") return { labelZh: "地下", labelEn: short || "G/F" };
  if (key.includes("mezzanine")) return { labelZh: "閣樓", labelEn: short || en };
  if (key.includes("upper")) {
    const digits = (key.match(/\d+/) || [String(ordinal)])[0];
    return { labelZh: `${digits}樓上層`, labelEn: short || en };
  }
  const digits = (short || key).match(/\d+/);
  return { labelZh: digits ? `${Number(digits[0])}樓` : en || `層 ${ordinal}`, labelEn: short || en };
}

function usefulName(zh, en) {
  const nameZh = (zh || "").trim();
  const nameEn = (en || "").trim();
  if (nameZh && !GENERIC.has(nameZh.toLowerCase()) && !["走廊", "樓梯", "升降機", "扶手電梯", "防煙間", "升降機大堂", "商店"].includes(nameZh)) return nameZh;
  if (nameEn && !GENERIC.has(nameEn.toLowerCase()) && !/refuse|store|control room|chute|smoke lobby|lift lobby/i.test(nameEn)) return nameEn;
  return null;
}

export function buildVenueFromFeatures(venueId, fetched, retrieved = "2026-12-26") {
  const levels = fetched.level_polygon || [];
  const unitsRaw = fetched.unit_polygon || [];
  if (!levels.length || !unitsRaw.length) {
    throw new Error("這個場地的公開室內圖沒有樓層或單位，不能建立可走路線。");
  }
  const sample = levels[0].properties || {};
  let lonSum = 0;
  let latSum = 0;
  let count = 0;
  for (const feature of levels) {
    for (const polygon of ringsOf(feature.geometry)) {
      for (const coord of polygon[0] || []) {
        lonSum += coord[0];
        latSum += coord[1];
        count += 1;
      }
    }
  }
  const lon0 = lonSum / count;
  const lat0 = latSum / count;
  const metersPerDegLat = 111320;
  const metersPerDegLon = 111320 * Math.cos((lat0 * Math.PI) / 180);
  const project = (lon, lat) => [(lon - lon0) * metersPerDegLon, (lat - lat0) * metersPerDegLat];

  const floors = [];
  const floorByLevel = new Map();
  const outlines = [];
  for (const feature of levels) {
    const props = feature.properties || {};
    if (floorByLevel.has(props.level_id)) continue;
    const ordinal = Number(props.level_ordinal || 0);
    const labels = floorLabel(props, ordinal);
    let labelZh = labels.labelZh;
    let copy = 2;
    while (floors.some((item) => item.labelZh === labelZh)) {
      labelZh = `${labels.labelZh}（${labels.labelEn || ordinal} ${copy}）`;
      copy += 1;
    }
    const floor = { id: `L${ordinal}-${floors.length}`, labelZh, labelEn: labels.labelEn, ordinal };
    floors.push(floor);
    floorByLevel.set(props.level_id, floor);
    const rings = [];
    for (const polygon of ringsOf(feature.geometry)) {
      const exterior = projectRing(polygon[0] || [], project);
      if (!exterior) continue;
      const holes = polygon.slice(1).map((hole) => projectRing(hole, project)).filter(Boolean);
      rings.push({ exterior, holes });
    }
    if (rings.length) outlines.push({ levelId: props.level_id, floorId: floor.id, rings });
  }
  floors.sort((a, b) => a.ordinal - b.ordinal || a.labelZh.localeCompare(b.labelZh, "zh"));

  const units = [];
  for (const feature of unitsRaw) {
    const props = feature.properties || {};
    const floor = floorByLevel.get(props.level_id);
    if (!floor) continue;
    const rings = [];
    for (const polygon of ringsOf(feature.geometry)) {
      const exterior = projectRing(polygon[0] || [], project);
      if (!exterior) continue;
      rings.push({ exterior, holes: polygon.slice(1).map((hole) => projectRing(hole, project)).filter(Boolean) });
    }
    if (!rings.length) continue;
    const category = props.unit_category || "unspecified";
    const restricted = props.unit_restriction === "restricted";
    const ring = rings[0].exterior;
    units.push({
      id: props.unit_id,
      floorId: floor.id,
      category,
      nameZh: props.unit_name_zh,
      nameEn: props.unit_name_en,
      label: usefulName(props.unit_name_zh, props.unit_name_en),
      unitNumber: props.unit_unitnumbername,
      restricted,
      rings,
      box: bboxOf(ring),
      center: centroid(ring),
    });
  }

  const navigable = (unit) => !unit.restricted && (WALK_CATS.has(unit.category) || DEST_CATS.has(unit.category));
  const nodes = [];
  const nodeOf = new Map();
  for (const unit of units) {
    if (!navigable(unit)) continue;
    const id = `n-${unit.id}`;
    nodeOf.set(unit.id, id);
    nodes.push({
      id,
      floorId: unit.floorId,
      x: Math.round(unit.center.x * 100) / 100,
      y: Math.round(unit.center.y * 100) / 100,
      label: unit.label || unit.nameZh || unit.unitNumber || CATEGORY_ZH[unit.category] || "通道",
      category: unit.category,
      unitId: unit.id,
    });
  }
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const edges = [];
  const edgeKeys = new Set();
  const addEdge = (a, b, kind, meters, connectorId) => {
    if (!a || !b || a === b) return;
    const key = `${[a, b].sort().join("|")}|${kind}|${connectorId || ""}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    const edge = { from: a, to: b, kind, meters: Math.round(Math.max(0.5, meters) * 100) / 100 };
    if (connectorId) edge.connectorId = connectorId;
    edges.push(edge);
  };

  const byFloor = new Map();
  for (const unit of units) {
    if (!byFloor.has(unit.floorId)) byFloor.set(unit.floorId, []);
    byFloor.get(unit.floorId).push(unit);
  }
  for (const floorUnits of byFloor.values()) {
    for (let i = 0; i < floorUnits.length; i += 1) {
      const left = floorUnits[i];
      if (!nodeOf.has(left.id)) continue;
      for (let j = i + 1; j < floorUnits.length; j += 1) {
        const right = floorUnits[j];
        if (!nodeOf.has(right.id)) continue;
        const walkPair = WALK_CATS.has(left.category) && WALK_CATS.has(right.category);
        const limit = walkPair ? 2.2 : 1.1;
        if (bboxGap(left.box, right.box) > limit) continue;
        const a = nodeById.get(nodeOf.get(left.id));
        const b = nodeById.get(nodeOf.get(right.id));
        addEdge(a.id, b.id, "walk", Math.hypot(a.x - b.x, a.y - b.y));
      }
    }
  }

  const unitById = new Map(units.map((unit) => [unit.id, unit]));
  for (const feature of fetched.opening_line || []) {
    const props = feature.properties || {};
    if (props.opening_category && !String(props.opening_category).startsWith("pedestrian")) continue;
    const floor = floorByLevel.get(props.level_id);
    if (!floor) continue;
    const coords = feature.geometry?.coordinates || [];
    if (coords.length < 1) continue;
    const midCoord = coords[Math.floor(coords.length / 2)];
    const [mx, my] = project(midCoord[0], midCoord[1]);
    const nearby = (byFloor.get(floor.id) || []).filter((unit) => nodeOf.has(unit.id) && bboxGap(unit.box, { minX: mx, minY: my, maxX: mx, maxY: my }) <= 2.2);
    for (let i = 0; i < nearby.length; i += 1) {
      for (let j = i + 1; j < nearby.length; j += 1) {
        const a = nodeById.get(nodeOf.get(nearby[i].id));
        const b = nodeById.get(nodeOf.get(nearby[j].id));
        addEdge(a.id, b.id, "walk", Math.hypot(a.x - b.x, a.y - b.y));
      }
    }
  }

  const connectors = [];
  const used = new Set();
  const seq = { lift: 0, escalator: 0, stairs: 0, ramp: 0 };
  const vert = units.filter((unit) => VERT_CATS.has(unit.category) && nodeOf.has(unit.id));
  for (const unit of vert) {
    if (used.has(unit.id)) continue;
    const kind = KIND[unit.category];
    const group = [unit];
    used.add(unit.id);
    let changed = true;
    while (changed) {
      changed = false;
      for (const other of vert) {
        if (used.has(other.id) || other.category !== unit.category) continue;
        if (group.some((member) => Math.hypot(member.center.x - other.center.x, member.center.y - other.center.y) <= MATCH_DIST[unit.category])) {
          group.push(other);
          used.add(other.id);
          changed = true;
        }
      }
    }
    seq[kind] += 1;
    const code = `${KIND_PREFIX[kind]}${seq[kind]}`;
    const connectorId = `${kind}-${seq[kind]}`;
    const ordered = group.slice().sort((a, b) => floors.find((f) => f.id === a.floorId).ordinal - floors.find((f) => f.id === b.floorId).ordinal);
    const floorIds = [];
    for (const member of ordered) if (!floorIds.includes(member.floorId)) floorIds.push(member.floorId);
    for (let i = 0; i < floorIds.length - 1; i += 1) {
      const left = ordered.find((member) => member.floorId === floorIds[i]);
      const right = ordered.find((member) => member.floorId === floorIds[i + 1]);
      addEdge(nodeOf.get(left.id), nodeOf.get(right.id), kind, 4, connectorId);
    }
    connectors.push({
      id: connectorId,
      kind,
      nameZh: `${KIND_ZH[kind]} ${code}`,
      code,
      floors: floorIds,
      x: Math.round((group.reduce((sum, member) => sum + member.center.x, 0) / group.length) * 100) / 100,
      y: Math.round((group.reduce((sum, member) => sum + member.center.y, 0) / group.length) * 100) / 100,
      unitIds: group.map((member) => member.id),
    });
  }

  const floorZh = new Map(floors.map((floor) => [floor.id, floor.labelZh]));
  const places = [];
  const connectorByUnit = new Map();
  for (const connector of connectors) for (const unitId of connector.unitIds) connectorByUnit.set(unitId, connector);
  const seenConnector = new Set();
  for (const unit of units) {
    const nodeId = nodeOf.get(unit.id);
    if (!nodeId) continue;
    const floor = floorZh.get(unit.floorId);
    const connector = connectorByUnit.get(unit.id);
    if (connector) {
      const key = `${connector.id}|${unit.floorId}`;
      if (seenConnector.has(key)) continue;
      seenConnector.add(key);
      const label = `${floor} ${connector.nameZh}`;
      places.push({
        id: `connector-${connector.id}-${unit.floorId}`,
        kind: "connector",
        label,
        floorId: unit.floorId,
        nodeId,
        unitId: unit.id,
        connectorCode: connector.code,
        aliases: [connector.nameZh, connector.code, label],
        source: "derived-graph",
        note: "編號是按樓層圖位置編的，不是現場指示牌，也沒有即時狀態。",
      });
      continue;
    }
    if (unit.category.startsWith("restroom.") || unit.category === "mothersroom") {
      const name = unit.nameZh || "洗手間";
      const label = `${floor} ${name}`;
      places.push({
        id: `amenity-${unit.id}`,
        kind: "amenity",
        label,
        floorId: unit.floorId,
        nodeId,
        unitId: unit.id,
        aliases: [name, label, "洗手間"],
        source: "landsd",
        note: "地政總署標示的洗手間。同一層可能有多於一間。",
      });
      continue;
    }
    const base = unit.unitNumber ? `${unit.unitNumber}號舖` : unit.label;
    if (!base) continue;
    if (!DEST_CATS.has(unit.category) && !WALK_CATS.has(unit.category)) continue;
    const label = `${floor} ${base}`;
    places.push({
      id: `unit-${unit.id}`,
      kind: "shop",
      label,
      floorId: unit.floorId,
      nodeId,
      unitId: unit.id,
      unitNumber: unit.unitNumber,
      aliases: [base, label, unit.nameEn].filter(Boolean),
      source: "landsd",
      note: "名稱來自地政總署室內地圖，不是即時商戶狀態。",
    });
  }
  for (const feature of fetched.occupant_point || []) {
    const props = feature.properties || {};
    const name = usefulName(props.occupant_name_zh, props.occupant_name_en);
    const unit = unitById.get(props.unit_id);
    if (!name || !unit || !nodeOf.has(unit.id)) continue;
    const label = `${floorZh.get(unit.floorId)} ${name}`;
    places.push({
      id: `occupant-${props.occupant_id}`,
      kind: "shop",
      label,
      floorId: unit.floorId,
      nodeId: nodeOf.get(unit.id),
      unitId: unit.id,
      aliases: [name, label, props.occupant_name_en, props.occupant_name_zh].filter(Boolean),
      source: "landsd-occupant",
      note: "名稱來自地政總署室內地圖的佔用點，不是即時商戶狀態。",
    });
  }

  const seen = new Set();
  const unique = [];
  for (const place of places) {
    const key = `${place.label}|${place.nodeId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(place);
  }
  const counts = new Map();
  for (const place of unique) counts.set(place.label, (counts.get(place.label) || 0) + 1);
  const seenCount = new Map();
  for (const place of unique) {
    place.spokenLabel = place.label;
    if ((counts.get(place.label) || 0) < 2) continue;
    seenCount.set(place.label, (seenCount.get(place.label) || 0) + 1);
    const numbered = `${place.label} ${seenCount.get(place.label)}`;
    place.aliases = [...new Set([...(place.aliases || []), place.label, numbered])];
    place.label = numbered;
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const unit of units) {
    minX = Math.min(minX, unit.box.minX);
    minY = Math.min(minY, unit.box.minY);
    maxX = Math.max(maxX, unit.box.maxX);
    maxY = Math.max(maxY, unit.box.maxY);
  }

  return {
    venue: {
      id: venueId,
      nameZh: sample.venue_name_zh || sample.venue_name_en,
      nameEn: sample.venue_name_en,
      addressZh: [sample.address_address, sample.address_locality].filter(Boolean).join(" "),
      source: "地政總署三維室內地圖 / Lands Department 3D Indoor Map",
      sourceUrl: "https://data.gov.hk/tc-data/dataset/hk-landsd-openmap-3d-indoor-map",
      retrieved,
      attribution: "室內地圖資料來自香港特別行政區政府地政總署，經 DATA.GOV.HK 提供。圖資按「現況」使用，不作準確或完整保證。",
      graphNote: "這張圖是在瀏覽器裏用地政總署公開的樓層、單位、門口和佔用點即時建成。公開資料沒有室內路徑網，路線由單位位置和上下對齊的設施推算，並非官方導航網絡。",
    },
    geo: {
      lon0: Math.round(lon0 * 1e7) / 1e7,
      lat0: Math.round(lat0 * 1e7) / 1e7,
      metersPerDegLon: Math.round(metersPerDegLon * 1000) / 1000,
      metersPerDegLat,
      snapRadiusM: 220,
    },
    bounds: { minX, minY, maxX, maxY },
    floors,
    outlines,
    units: units.map((unit) => ({
      id: unit.id,
      floorId: unit.floorId,
      category: unit.category,
      nameZh: unit.nameZh,
      label: unit.label,
      unitNumber: unit.unitNumber,
      walkable: WALK_CATS.has(unit.category) || DEST_CATS.has(unit.category),
      rings: unit.rings,
    })),
    nodes,
    edges,
    connectors,
    places: unique,
  };
}

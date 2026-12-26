const FILL = {
  room: "#ffffff",
  theater: "#f8f9fa",
  foodservice: "#f8f9fa",
  office: "#f8f9fa",
  walkway: "#f1f3f4",
  lobby: "#f1f3f4",
  elevator: "#d2e3fc",
  escalator: "#feefc3",
  stairs: "#e9d2fd",
  ramp: "#e6f4ea",
  parking: "#e8f0fe",
  road: "#e8f0fe",
  steps: "#f1f3f4",
  nonpublic: "#e8eaed",
  opentobelow: "#f8f9fa",
  vegetation: "#e6f4ea",
  unspecified: "#f1f3f4",
};

function yFlip(bounds, y) {
  return bounds.maxY + bounds.minY - y;
}

function ringPath(bounds, ring) {
  const pts = ring.exterior.map(([x, y]) => `${x},${yFlip(bounds, y)}`);
  let d = `M${pts.join("L")}Z`;
  for (const hole of ring.holes || []) {
    const hp = hole.map(([x, y]) => `${x},${yFlip(bounds, y)}`);
    d += `M${hp.join("L")}Z`;
  }
  return d;
}

const GENERIC_NAME = /^(商店|shop|shops|store|零售店|retail|單位|走廊|corridor|通道)$/i;

function plainName(label) {
  const text = String(label || "")
    .trim()
    .replace(/\s*[·•]\s*OSM\s*\d+\b/gi, "")
    .replace(/^(地下|閣樓|低層地下[一二]樓|高層地下|港鐵層|地庫[一二]層|\d+樓)\s+/, "");
  if (!text || /號舖/.test(text) || GENERIC_NAME.test(text)) return "";
  return text;
}

export function realPlaceName(place, unit = null) {
  for (const value of [place?.spokenLabel, place?.label, unit?.label, unit?.nameZh, unit?.nameEn]) {
    const name = plainName(value);
    if (name && name !== unit?.unitNumber && name !== place?.unitNumber) return name;
  }
  return "";
}

export function unitMapLabel(unit, places = []) {
  const named = places.find((place) => place.unitId && place.unitId === unit.id && realPlaceName(place, unit));
  return realPlaceName(named, unit) || realPlaceName(null, unit) || unit.unitNumber || "";
}

export function floorPlaceCaption(place, unit, floorLabel) {
  const caption = realPlaceName(place, unit) || place?.unitNumber || plainName(place?.label) || String(place?.label || "").replace(/^\S+\s/, "");
  const prefix = floorLabel ? `${floorLabel} ` : "";
  if (prefix && caption.startsWith(prefix)) return caption.slice(prefix.length);
  return caption;
}

function pointOf(venue, place) {
  const node = venue.nodes.find((item) => item.id === place.nodeId);
  const x = Number.isFinite(place.x) ? place.x : node?.x;
  const y = Number.isFinite(place.y) ? place.y : node?.y;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

export function nearbyEscalatorName(venue, place, maxM = 8) {
  const label = place?.label || "";
  const lift = /升降機/.test(label);
  if (!lift && !/扶手電梯/.test(label)) return "";
  const origin = pointOf(venue, place);
  if (!origin) return "";
  let best = null;
  for (const other of venue.places || []) {
    if (other.id === place.id || other.floorId !== place.floorId) continue;
    if (/扶手電梯/.test(other.label || "")) continue;
    // A lift should be told apart by a named room, not by the next lift or stair.
    if (lift && (other.kind === "connector" || /升降機|樓梯|斜道/.test(other.label || ""))) continue;
    const unit = other.unitId ? (venue.units || []).find((item) => item.id === other.unitId) : null;
    const name = realPlaceName(other, unit);
    if (!name) continue;
    const floor = (venue.floors || []).find((item) => item.id === other.floorId);
    if (name === floor?.labelZh || name === venue.venue?.nameZh) continue;
    const point = pointOf(venue, other);
    if (!point) continue;
    const dist = Math.hypot(origin.x - point.x, origin.y - point.y);
    if (dist > maxM) continue;
    const rank = other.kind === "connector" ? 1 : 0;
    if (!best || rank < best.rank || (rank === best.rank && dist < best.dist)) best = { rank, dist, name };
  }
  return best?.name || "";
}

function addRingPoints(points, ring) {
  for (const [x, y] of ring?.exterior || []) {
    if (Number.isFinite(x) && Number.isFinite(y)) points.push({ x, y });
  }
}

export function floorViewBox(venue, floorId, extraPoints = []) {
  const bounds = venue.bounds;
  const points = [];
  for (const outline of venue.outlines || []) {
    if (outline.floorId !== floorId) continue;
    for (const ring of outline.rings || []) addRingPoints(points, ring);
  }
  for (const unit of venue.units || []) {
    if (unit.floorId !== floorId) continue;
    for (const ring of unit.rings || []) addRingPoints(points, ring);
  }
  for (const node of venue.nodes || []) {
    if (node.floorId === floorId && Number.isFinite(node.x) && Number.isFinite(node.y)) points.push({ x: node.x, y: node.y });
  }
  for (const point of extraPoints) {
    if (point && Number.isFinite(point.x) && Number.isFinite(point.y)) points.push({ x: point.x, y: point.y });
  }
  if (!points.length) {
    return {
      x: bounds.minX,
      y: bounds.minY,
      width: bounds.maxX - bounds.minX,
      height: bounds.maxY - bounds.minY,
    };
  }
  const pad = 14;
  const minX = Math.min(...points.map((point) => point.x)) - pad;
  const maxX = Math.max(...points.map((point) => point.x)) + pad;
  const minY = Math.min(...points.map((point) => point.y)) - pad;
  const maxY = Math.max(...points.map((point) => point.y)) + pad;
  return {
    x: minX,
    y: bounds.maxY + bounds.minY - maxY,
    width: Math.max(12, maxX - minX),
    height: Math.max(12, maxY - minY),
  };
}

export function focusViewBox(venue, points) {
  const bounds = venue.bounds;
  const usable = (points || []).filter((point) => point && Number.isFinite(point.x) && Number.isFinite(point.y));
  if (!usable.length) return floorViewBox(venue, venue.floors?.[0]?.id);
  const pad = 16;
  let minX = Math.min(...usable.map((point) => point.x)) - pad;
  let maxX = Math.max(...usable.map((point) => point.x)) + pad;
  let minY = Math.min(...usable.map((point) => point.y)) - pad;
  let maxY = Math.max(...usable.map((point) => point.y)) + pad;
  const minSpan = 48;
  if (maxX - minX < minSpan) {
    const mid = (minX + maxX) / 2;
    minX = mid - minSpan / 2;
    maxX = mid + minSpan / 2;
  }
  if (maxY - minY < minSpan) {
    const mid = (minY + maxY) / 2;
    minY = mid - minSpan / 2;
    maxY = mid + minSpan / 2;
  }
  return {
    x: minX,
    y: bounds.maxY + bounds.minY - maxY,
    width: Math.max(12, maxX - minX),
    height: Math.max(12, maxY - minY),
  };
}

export function createMap(svg, venue) {
  const bounds = venue.bounds;
  const width = bounds.maxX - bounds.minX;
  const height = bounds.maxY - bounds.minY;
  svg.setAttribute("viewBox", `${bounds.minX} ${bounds.minY} ${width} ${height}`);
  svg.setAttribute("preserveAspectRatio", "xMidYMid meet");

  const state = {
    floorId: "G",
    route: null,
    startNode: null,
    endNode: null,
    closed: new Set(),
    highlightIds: null,
    startLabel: "",
    endLabel: "",
    focusRoute: true,
    focusNodes: null,
    askChoices: null,
    askPins: null,
    onPick: null,
  };

  function clientToLocal(evt) {
    const pt = svg.createSVGPoint();
    pt.x = evt.clientX;
    pt.y = evt.clientY;
    const ctm = svg.getScreenCTM();
    if (!ctm) return null;
    const local = pt.matrixTransform(ctm.inverse());
    return { x: local.x, y: yFlip(bounds, local.y) };
  }

  function routePoints(floorId) {
    if (!state.route?.ok) return [];
    const ids = new Set(state.route.nodeIds);
    return venue.nodes.filter((n) => ids.has(n.id) && n.floorId === floorId);
  }

  function floorStayBox(floorId) {
    const xs = [];
    const ys = [];
    for (const outline of venue.outlines || []) {
      if (outline.floorId !== floorId) continue;
      for (const ring of outline.rings || []) {
        for (const [x, y] of ring.exterior || []) {
          xs.push(x);
          ys.push(y);
        }
      }
    }
    if (!xs.length) return null;
    return {
      left: Math.min(...xs),
      right: Math.max(...xs),
      top: yFlip(bounds, Math.max(...ys)),
      bottom: yFlip(bounds, Math.min(...ys)),
    };
  }

  function applyView(floorId, labelBoxes = []) {
    const pts = state.focusRoute ? routePoints(floorId) : [];
    if (state.startNode?.floorId === floorId && state.route?.ok && state.focusRoute) pts.push(state.startNode);
    if (state.endNode?.floorId === floorId && state.route?.ok && state.focusRoute) pts.push(state.endNode);
    if (pts.length < 1 && state.focusNodes?.length) {
      for (const node of state.focusNodes) {
        if (node.floorId === floorId) pts.push(node);
      }
    }
    if (pts.length < 1) {
      const extras = [];
      if (state.startNode?.floorId === floorId) extras.push(state.startNode);
      if (state.endNode?.floorId === floorId) extras.push(state.endNode);
      const fit = floorViewBox(venue, floorId, extras);
      let viewX = fit.x;
      let viewY = fit.y;
      let viewW = fit.width;
      let viewH = fit.height;
      for (const box of labelBoxes) {
        const left = Math.min(viewX, box.left - 2);
        const top = Math.min(viewY, box.top - 2);
        const right = Math.max(viewX + viewW, box.right + 2);
        const bottom = Math.max(viewY + viewH, box.bottom + 2);
        viewX = left;
        viewY = top;
        viewW = right - left;
        viewH = bottom - top;
      }
      svg.setAttribute("viewBox", `${viewX} ${viewY} ${Math.max(12, viewW)} ${Math.max(12, viewH)}`);
      return;
    }
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const pad = 16;
    let minX = Math.min(...xs) - pad;
    let maxX = Math.max(...xs) + pad;
    let minY = Math.min(...ys) - pad;
    let maxY = Math.max(...ys) + pad;
    const minSpan = 48;
    if (maxX - minX < minSpan) {
      const mid = (minX + maxX) / 2;
      minX = mid - minSpan / 2;
      maxX = mid + minSpan / 2;
    }
    if (maxY - minY < minSpan) {
      const mid = (minY + maxY) / 2;
      minY = mid - minSpan / 2;
      maxY = mid + minSpan / 2;
    }
    let viewX = minX;
    let viewY = bounds.maxY + bounds.minY - maxY;
    let viewW = Math.max(12, maxX - minX);
    let viewH = Math.max(12, maxY - minY);
    for (const box of labelBoxes) {
      const left = Math.min(viewX, box.left - 2);
      const top = Math.min(viewY, box.top - 2);
      const right = Math.max(viewX + viewW, box.right + 2);
      const bottom = Math.max(viewY + viewH, box.bottom + 2);
      viewX = left;
      viewY = top;
      viewW = right - left;
      viewH = bottom - top;
    }
    // Keep the whole label. Clamping back to the venue edge cuts names that sit near the border.
    svg.setAttribute("viewBox", `${viewX} ${viewY} ${Math.max(12, viewW)} ${Math.max(12, viewH)}`);
  }

  function render() {
    const floorId = state.floorId;
    const parts = [];
    const floorLabelBoxes = [];
    const floorPlaces = [];
    const floorName = venue.floors.find((floor) => floor.id === floorId)?.labelZh || "";
    const routeActive = Boolean(state.route?.ok);
    const askingFocus = !routeActive && Boolean(state.focusNodes?.length);
    const tightFocus = (routeActive && state.focusRoute) || askingFocus;
    const focusIds = new Set();
    if (state.startNode) focusIds.add(state.startNode.unitId);
    if (state.endNode) focusIds.add(state.endNode.unitId);
    if (askingFocus) {
      for (const node of state.focusNodes) focusIds.add(node.unitId);
    }
    const routeUnitIds = new Set();
    if (routeActive) {
      const byId = new Map(venue.nodes.map((n) => [n.id, n]));
      for (const id of state.route.nodeIds) {
        const node = byId.get(id);
        if (node) routeUnitIds.add(node.unitId);
      }
    }
    parts.push(`<rect x="${bounds.minX}" y="${bounds.minY}" width="${width}" height="${height}" fill="#e8eaed"/>`);

    for (const outline of venue.outlines.filter((o) => o.floorId === floorId)) {
      for (const ring of outline.rings) {
        parts.push(`<path d="${ringPath(bounds, ring)}" fill="#f8f9fa" stroke="#dadce0" stroke-width="0.4"/>`);
      }
    }

    const units = venue.units.filter((u) => u.floorId === floorId);
    for (const unit of units) {
      const fill = FILL[unit.category] || "#ece7de";
      const onRoute = routeUnitIds.has(unit.id);
      const opacity = unit.walkable ? (routeActive && !onRoute && !focusIds.has(unit.id) ? 0.72 : 1) : 0.4;
      for (const ring of unit.rings) {
        parts.push(
          `<path d="${ringPath(bounds, ring)}" fill="${fill}" fill-opacity="${opacity}" stroke="#dadce0" stroke-width="0.25" data-unit="${unit.id}"/>`,
        );
      }
    }

    for (const unit of units) {
      if ((!unit.unitNumber && !unit.label) || (unit.category !== "room" && unit.category !== "foodservice")) continue;
      const ring = unit.rings[0];
      if (!ring) continue;
      const xs = ring.exterior.map((p) => p[0]);
      const ys = ring.exterior.map((p) => p[1]);
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
      const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
      const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
      if (!Number.isFinite(cx) || !Number.isFinite(cy) || span < 4.5) continue;
      const focused = focusIds.has(unit.id);
      if (focused && routeActive) continue;
      if (tightFocus && !focused) continue;
      let caption = unitMapLabel(unit, venue.places || []);
      if (floorName && caption.startsWith(`${floorName} `)) caption = caption.slice(floorName.length + 1);
      if (!caption) continue;
      if (!tightFocus) {
        floorPlaces.push({ id: `unit-${unit.id}`, x: cx, y: cy, text: caption, mark: false });
        continue;
      }
      parts.push(
        `<text x="${cx}" y="${yFlip(bounds, cy)}" text-anchor="middle" dominant-baseline="middle" font-size="${focused ? 3.2 : 2.2}" fill="${focused ? "#202124" : "#9aa0a6"}">${escapeXml(caption)}</text>`,
      );
    }

    for (const place of venue.places.filter((p) => p.floorId === floorId && p.kind === "parking-bay")) {
      const focused = state.endNode?.id === place.nodeId || state.startNode?.id === place.nodeId;
      if (tightFocus && !focused) continue;
      if (focused && routeActive) continue;
      parts.push(
        `<g><circle cx="${place.x}" cy="${yFlip(bounds, place.y)}" r="1.6" fill="#1a73e8"/><text x="${place.x + 2.2}" y="${yFlip(bounds, place.y)}" font-size="2.6" fill="#174ea6">示範${escapeXml(place.bay)}</text></g>`,
      );
    }
    for (const place of venue.places.filter((p) => p.floorId === floorId && p.kind === "classroom")) {
      const focused = state.endNode?.id === place.nodeId || state.startNode?.id === place.nodeId;
      if (tightFocus && !focused) continue;
      if (focused && routeActive) continue;
      parts.push(
        `<g><rect x="${place.x - 1.5}" y="${yFlip(bounds, place.y) - 1.5}" width="3" height="3" fill="#0b8043"/><text x="${place.x + 2.2}" y="${yFlip(bounds, place.y)}" font-size="2.6" fill="#0b8043">示範${escapeXml(place.room)}</text></g>`,
      );
    }
    for (const place of venue.places.filter((p) => p.floorId === floorId && (p.kind === "shop" || p.kind === "landmark"))) {
      const focused = state.endNode?.id === place.nodeId || state.startNode?.id === place.nodeId;
      if (tightFocus && !focused) continue;
      if (focused && (routeActive || askingFocus)) continue;
      const x = Number.isFinite(place.x) ? place.x : venue.nodes.find((n) => n.id === place.nodeId)?.x;
      const y = Number.isFinite(place.y) ? place.y : venue.nodes.find((n) => n.id === place.nodeId)?.y;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const unit = place.unitId ? units.find((item) => item.id === place.unitId) : null;
      const caption = floorPlaceCaption(place, unit, floorName);
      if (unit && (unit.category === "room" || unit.category === "foodservice") && unitMapLabel(unit, venue.places || [])) continue;
      if (!caption) continue;
      floorPlaces.push({ id: place.id, x, y, text: caption, mark: true });
    }
    for (const place of venue.places.filter((p) => p.floorId === floorId && p.kind === "pickup")) {
      const node = venue.nodes.find((n) => n.id === place.nodeId);
      const x = Number.isFinite(place.x) ? place.x : node?.x;
      const y = Number.isFinite(place.y) ? place.y : node?.y;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const focused = state.endNode?.id === place.nodeId || state.startNode?.id === place.nodeId;
      if (tightFocus && !focused) continue;
      if (focused && routeActive) continue;
      parts.push(
        `<g><circle cx="${x}" cy="${yFlip(bounds, y)}" r="1.8" fill="#0b8043"/><text x="${x + 2.4}" y="${yFlip(bounds, y)}" font-size="2.5" fill="#0b8043">示範上車點</text></g>`,
      );
    }

    const labelBoxes = [];
    let labelFont = 3.2;
    const occupied = [];
    const connectorNodes = [];
    const highlight = state.highlightIds ? new Set(state.highlightIds) : null;
    if (state.route?.ok) {
      const routeIds = new Set(state.route.nodeIds);
      for (const connector of state.route.connectorsUsed) {
        const node = venue.nodes.find((n) => connector.unitIds.includes(n.unitId) && n.floorId === floorId);
        // A lift can serve a floor the route never enters. Drawing that unused landing
        // pulls the focused map away from the short walk on this floor.
        if (!node || !routeIds.has(node.id)) continue;
        const color = connector.kind === "lift" ? "#1967d2" : connector.kind === "escalator" ? "#e37400" : "#8430ce";
        const active = highlight && state.route.nodeIds.some((id) => highlight.has(id) && venue.nodes.find((n) => n.id === id)?.unitId === node.unitId);
        connectorNodes.push({ connector, node, color, active });
        occupied.push(pinBox(bounds, node, 4.2));
        connectorNodes[connectorNodes.length - 1].active = active;
      }
    }

    const markers = [];
    const samePoint = state.startNode && state.endNode && state.startNode.id === state.endNode.id;
    if (samePoint && state.startNode.floorId === floorId) {
      markers.push({ node: state.startNode, color: "#188038", text: "起／終", label: state.endLabel || state.startLabel });
    } else {
      if (state.startNode && state.startNode.floorId === floorId) {
        markers.push({ node: state.startNode, color: "#188038", text: "起", label: state.startLabel });
      }
      if (state.endNode && state.endNode.floorId === floorId) {
        markers.push({ node: state.endNode, color: "#d93025", text: "終", label: state.endLabel });
      }
    }
    if (askingFocus) {
      for (const choice of state.askChoices || []) {
        const node = venue.nodes.find((item) => item.id === choice.nodeId);
        if (!node || node.floorId !== floorId || markers.some((item) => item.node.id === node.id)) continue;
        markers.push({ node, color: "#9334e6", text: "", label: choice.label });
      }
    }
    for (const item of markers) occupied.push(pinBox(bounds, item.node, 4.6));
    if (state.route?.ok) {
      let run = [];
      const flushRun = () => {
        if (run.length > 1) occupied.push(...routeObstacleBoxes(bounds, run));
        run = [];
      };
      for (const id of state.route.nodeIds) {
        const node = venue.nodes.find((n) => n.id === id);
        if (!node || node.floorId !== floorId) {
          flushRun();
          continue;
        }
        run.push(node);
      }
      flushRun();
    }

    const markerIds = new Set(markers.map((item) => item.node.id));
    const placeRouteLabels = (fontSize) => {
      const boxes = [];
      const chunks = [];
      let used = occupied.slice();
      const markerFont = fontSize;
      const connectorFont = fontSize * 0.92;
      const scale = Math.max(1, fontSize / 3.2);
      const markerScale = Math.min(scale, 1.15);
      for (const item of markers) used.push(pinBox(bounds, item.pin || item.node, 4.6 * markerScale));
      for (const item of connectorNodes) used.push(pinBox(bounds, item.node, 4.2 * markerScale));
      const placedMarkers = [];
      for (const item of markers) {
        const caption = wrapMapLabel(item.text && item.label ? `${item.text} ${item.label}` : item.label || item.text);
        const pin = item.pin || item.node;
        const neighbors = [
          ...connectorNodes.map((c) => c.node),
          ...markers.filter((other) => other.node.id !== item.node.id).map((other) => other.pin || other.node),
        ];
        const spot = askingFocus
          ? placeSeparatedLabel(bounds, pin, caption, markerFont, used, Math.max(1.8, markerFont * 0.42))
          : placeLabel(bounds, pin, caption, markerFont, used, neighbors, routeActive && state.focusRoute ? floorStayBox(floorId) : null);
        used.push(spot.box);
        placedMarkers.push({ item, caption, spot });
      }
      if (routeActive && state.focusRoute && placedMarkers.length > 1) {
        const gap = Math.max(2.8, markerFont * 0.95);
        const stay = floorStayBox(floorId);
        for (let index = 1; index < placedMarkers.length; index += 1) {
          const current = placedMarkers[index];
          const earlier = placedMarkers.slice(0, index).map((entry) => entry.spot.box);
          if (!earlier.some((box) => labelsTooClose(current.spot.box, box, gap))) continue;
          const blocked = used.filter((box) => box !== current.spot.box);
          const spot = separateRouteLabel(bounds, current.item.node, current.caption, markerFont, blocked, earlier, stay);
          used = used.filter((box) => box !== current.spot.box);
          used.push(spot.box);
          current.spot = spot;
        }
      }
      const drawnMarkers = askingFocus && placedMarkers.some((entry) => entry.item.pin)
        ? untangleAskLabels(bounds, placedMarkers.map((entry) => ({
          node: entry.item.node,
          pin: entry.item.pin || entry.item.node,
          spot: entry.spot,
          entry,
        })))
        : placedMarkers.map((entry) => ({ spot: entry.spot, entry }));
      for (const item of drawnMarkers) {
        const entry = item.entry;
        entry.spot = item.spot;
        boxes.push(entry.spot.box);
        chunks.push(marker(bounds, entry.item.node, entry.item.color, entry.caption, entry.spot, markerFont, askingFocus, entry.item.pin || null));
      }
      for (const item of connectorNodes) {
        if (markerIds.has(item.node.id)) continue;
        const spot = placeLabel(bounds, item.node, item.connector.nameZh, connectorFont, used, markers.map((m) => m.node), routeActive && state.focusRoute ? floorStayBox(floorId) : null);
        used.push(spot.box);
        boxes.push(spot.box);
        chunks.push(
          `<text x="${spot.x}" y="${spot.y}" text-anchor="${spot.anchor}" font-size="${connectorFont.toFixed(2)}" font-weight="700" fill="${item.color}" stroke="#ffffff" stroke-width="${Math.max(0.7, connectorFont * 0.22).toFixed(2)}" paint-order="stroke">${escapeXml(item.connector.nameZh)}</text>`,
        );
      }
      return { boxes, chunks };
    };

    let placed = placeRouteLabels(labelFont);
    const viewLabels = () => (tightFocus ? placed.boxes : [...placed.boxes, ...floorLabelBoxes]);
    applyView(floorId, viewLabels());
    if (askingFocus) {
      for (let pass = 0; pass < 4; pass += 1) {
        const nextFont = readableAskFont(svg);
        if (Math.abs(nextFont - labelFont) < 0.15) break;
        labelFont = nextFont;
        placed = placeRouteLabels(labelFont);
        applyView(floorId, viewLabels());
      }
    } else if (tightFocus) {
      for (let pass = 0; pass < 3; pass += 1) {
        const nextFont = readableFont(svg);
        if (Math.abs(nextFont - labelFont) < 0.15) break;
        labelFont = nextFont;
        placed = placeRouteLabels(labelFont);
        applyView(floorId, viewLabels());
      }
    }
    labelBoxes.push(...placed.boxes);
    const markerScale = Math.min(Math.max(1, labelFont / 3.2), 1.15);
    if (askingFocus) {
      const box = svg.viewBox.baseVal;
      const rect = svg.getBoundingClientRect();
      const scale = Math.min((rect.width || 360) / (box.width || 1), (rect.height || 420) / (box.height || 1)) || 1;
      const provisional = visibleAskPinRadius(floorId, 4.2 * markerScale);
      const minGap = provisional * 2 + Math.max(1.8, 12 / scale);
      const spread = spreadAskPins(markers.map((item) => item.node), minGap);
      let moved = false;
      state.askPins = new Map();
      for (const item of markers) {
        const pin = spread.find((point) => point.id === item.node.id);
        if (!pin || (pin.x === item.node.x && pin.y === item.node.y)) continue;
        item.pin = { ...item.node, x: pin.x, y: pin.y };
        state.askPins.set(item.node.id, item.pin);
        moved = true;
      }
      if (moved) {
        placed = placeRouteLabels(labelFont);
        applyView(floorId, viewLabels());
        const view = svg.viewBox.baseVal;
        let viewX = view.x;
        let viewY = view.y;
        let viewW = view.width;
        let viewH = view.height;
        for (const item of markers) {
          const pin = item.pin || item.node;
          const pinY = yFlip(bounds, pin.y);
          viewX = Math.min(viewX, pin.x - 3);
          viewY = Math.min(viewY, pinY - 3);
          viewW = Math.max(viewX + viewW, pin.x + 3) - viewX;
          viewH = Math.max(viewY + viewH, pinY + 3) - viewY;
        }
        svg.setAttribute("viewBox", `${viewX} ${viewY} ${Math.max(12, viewW)} ${Math.max(12, viewH)}`);
        labelBoxes.length = 0;
        labelBoxes.push(...placed.boxes);
      }
    }
    const pinRadius = askingFocus ? visibleAskPinRadius(floorId, 4.2 * markerScale) : fittedMarkerRadius(floorId, 4.2 * markerScale);
    const connectorRadius = fittedMarkerRadius(floorId, 2.6);
    if (state.route?.ok) parts.push(...routeLineMarkup(floorId, pinRadius, connectorRadius));
    for (const item of connectorNodes) {
      parts.push(
        `<circle cx="${item.node.x}" cy="${yFlip(bounds, item.node.y)}" r="${(item.active ? connectorRadius + 0.6 : connectorRadius).toFixed(2)}" fill="${item.color}" stroke="#ffffff" stroke-width="0.6"/>`,
      );
    }
    parts.push(...placed.chunks.map((chunk) => chunk.replaceAll("__PIN__", pinRadius.toFixed(2)).replaceAll("__PIN_CORE__", (pinRadius * 0.74).toFixed(2))));

    if (!tightFocus && floorPlaces.length) {
      applyView(floorId, viewLabels());
      const floorFont = readableFloorFont(svg);
      const laid = untangleAskLabels(bounds, layoutFloorLabels(bounds, floorPlaces, floorFont).map((item) => ({
        node: { x: item.pinX, y: item.pinY },
        pin: { x: item.pinX, y: item.pinY },
        spot: item,
        item,
      }))).map((entry) => ({ ...entry.item, ...entry.spot, pinX: entry.item.pinX, pinY: entry.item.pinY, mark: entry.item.mark, text: entry.item.text }));
      floorLabelBoxes.length = 0;
      for (const item of laid) floorLabelBoxes.push(item.box);
      applyView(floorId, viewLabels());
      for (const item of laid) {
        const y = yFlip(bounds, item.pinY);
        const tx = item.anchor === "end" ? item.box.right : item.anchor === "start" ? item.box.left : (item.box.left + item.box.right) / 2;
        const ty = Math.max(item.box.top, Math.min(y, item.box.bottom));
        const color = item.mark ? "#9334e6" : "#5f6368";
        const lead = item.mark && Math.hypot(tx - item.pinX, ty - y) > Math.max(2.6, floorFont * 0.7)
          ? `<line x1="${item.pinX}" y1="${y}" x2="${tx.toFixed(2)}" y2="${ty.toFixed(2)}" stroke="${color}" stroke-width="${Math.max(0.4, floorFont * 0.08).toFixed(2)}"/>`
          : "";
        const pin = item.mark
          ? `<circle cx="${item.pinX}" cy="${y}" r="${Math.max(1.7, floorFont * 0.34).toFixed(2)}" fill="#9334e6"/>`
          : "";
        parts.push(
          `<g>${lead}${pin}<text x="${item.x}" y="${item.y}" text-anchor="${item.anchor}" font-size="${floorFont.toFixed(2)}" fill="${item.mark ? "#681da8" : "#3c4043"}" stroke="#ffffff" stroke-width="${Math.max(0.45, floorFont * 0.16).toFixed(2)}" paint-order="stroke">${escapeXml(item.text)}</text></g>`,
        );
      }
    }

    svg.innerHTML = parts.join("");
  }

    function nearestMarkerGap(floorId) {
      const points = [];
      if (state.startNode?.floorId === floorId) points.push(state.startNode);
      if (state.endNode?.floorId === floorId && state.endNode.id !== state.startNode?.id) points.push(state.endNode);
      const asking = !state.route?.ok && Boolean(state.focusNodes?.length);
      if (asking) {
        for (const choice of state.askChoices || []) {
          const node = venue.nodes.find((item) => item.id === choice.nodeId);
          if (node?.floorId !== floorId) continue;
          const pin = state.askPins?.get(node.id);
          points.push(pin || node);
        }
      }
      if (state.route?.ok) {
        const routeIds = new Set(state.route.nodeIds);
        for (const connector of state.route.connectorsUsed) {
          const node = venue.nodes.find((n) => connector.unitIds.includes(n.unitId) && n.floorId === floorId);
          if (node && routeIds.has(node.id)) points.push(node);
        }
      }
      let best = Infinity;
      for (let i = 0; i < points.length; i += 1) {
        for (let j = i + 1; j < points.length; j += 1) {
          best = Math.min(best, Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y));
        }
      }
      return best;
    }

    function fittedMarkerRadius(floorId, base) {
      const gap = nearestMarkerGap(floorId);
      if (!Number.isFinite(gap)) return base;
      // Leave a visible gap between close pins so the route line is not swallowed.
      return Math.min(base, Math.max(1.25, (gap - 3.2) / 2));
    }

    function visibleAskPinRadius(floorId, base) {
      const fitted = fittedMarkerRadius(floorId, base);
      const box = svg.viewBox.baseVal;
      const rect = svg.getBoundingClientRect();
      const scale = Math.min((rect.width || 360) / (box.width || 1), (rect.height || 420) / (box.height || 1));
      if (!scale) return fitted;
      const gap = nearestMarkerGap(floorId);
      const room = Number.isFinite(gap) ? Math.max(fitted, (gap - 1.4) / 2) : fitted;
      // The narrow ask map shrinks map units. Keep the choice pins large enough to see.
      return Math.min(room, Math.max(fitted, 3.4 / scale));
    }

    function markerNodeIds(floorId) {
      const ids = new Set();
      if (state.startNode?.floorId === floorId) ids.add(state.startNode.id);
      if (state.endNode?.floorId === floorId) ids.add(state.endNode.id);
      if (state.route?.ok) {
        const routeIds = new Set(state.route.nodeIds);
        for (const connector of state.route.connectorsUsed) {
          const node = venue.nodes.find((n) => connector.unitIds.includes(n.unitId) && n.floorId === floorId);
          if (node && routeIds.has(node.id)) ids.add(node.id);
        }
      }
      return ids;
    }

    function insetPoint(from, toward, distance) {
      const dx = toward.x - from.x;
      const dy = toward.y - from.y;
      const length = Math.hypot(dx, dy) || 1;
      const travel = Math.min(distance, length * 0.42);
      return { x: from.x + (dx / length) * travel, y: from.y + (dy / length) * travel };
    }

    function routeLineMarkup(floorId, pinRadius, connectorRadius) {
    const nodes = state.route.nodeIds
      .map((id) => venue.nodes.find((n) => n.id === id))
      .filter(Boolean);
    const highlight = state.highlightIds ? new Set(state.highlightIds) : null;
    const markers = markerNodeIds(floorId);
    const gap = nearestMarkerGap(floorId);
    const stroke = Number.isFinite(gap) && gap < 14 ? Math.max(2.6, Math.min(3.4, gap * 0.42)) : 3.4;
    const halo = stroke + 1.8;
    const markup = [];
    let segment = [];
    const flush = () => {
      if (segment.length < 2) {
        segment = [];
        return;
      }
      const drawn = segment.map((node) => ({ x: node.x, y: node.y }));
      if (markers.has(segment[0].id)) {
        const start = insetPoint(segment[0], segment[1], markers.has(segment[0].id) && (segment[0].id === state.startNode?.id || segment[0].id === state.endNode?.id) ? pinRadius : connectorRadius);
        drawn[0] = start;
      }
      const last = segment.length - 1;
      if (markers.has(segment[last].id)) {
        const endInset = segment[last].id === state.startNode?.id || segment[last].id === state.endNode?.id ? pinRadius : connectorRadius;
        drawn[last] = insetPoint(segment[last], segment[last - 1], endInset);
      }
      const d = drawn.map((n, i) => `${i ? "L" : "M"}${n.x},${yFlip(bounds, n.y)}`).join(" ");
      const active = !highlight || segment.some((n) => highlight.has(n.id));
      markup.push(`<path d="${d}" fill="none" stroke="#ffffff" stroke-width="${active ? halo : Math.max(1.2, halo - 1.4)}" stroke-linecap="round" stroke-linejoin="round" pointer-events="none"/>`);
      markup.push(`<path d="${d}" fill="none" stroke="${active ? "#174ea6" : "#8ab4f8"}" stroke-width="${active ? stroke : Math.max(1.1, stroke - 1)}" stroke-linecap="round" stroke-linejoin="round" pointer-events="none"/>`);
      segment = [];
    };
    for (const node of nodes) {
      if (node.floorId !== floorId) {
        flush();
        continue;
      }
      segment.push(node);
    }
    flush();
    return markup;
  }

  function readableFloorFont(svgEl) {
    const box = svgEl.viewBox.baseVal;
    const rect = svgEl.getBoundingClientRect();
    const widthPx = rect.width || svgEl.clientWidth || 360;
    const heightPx = rect.height || svgEl.clientHeight || 420;
    if (!box.width || !box.height || !widthPx || !heightPx) return 2.5;
    const scale = Math.min(widthPx / box.width, heightPx / box.height);
    if (!scale) return 2.5;
    return Math.max(2.5, Math.min(8, 12 / scale));
  }

  function readableFont(svgEl) {
    const box = svgEl.viewBox.baseVal;
    const rect = svgEl.getBoundingClientRect();
    const widthPx = rect.width || svgEl.clientWidth || 360;
    const heightPx = rect.height || svgEl.clientHeight || 420;
    if (!box.width || !box.height || !widthPx || !heightPx) return 3.2;
    const scale = Math.min(widthPx / box.width, heightPx / box.height);
    if (!scale) return 3.2;
    return Math.max(3.2, Math.min(9, 14 / scale));
  }

  function readableAskFont(svgEl) {
    const box = svgEl.viewBox.baseVal;
    const rect = svgEl.getBoundingClientRect();
    const widthPx = rect.width || svgEl.clientWidth || 360;
    const heightPx = rect.height || svgEl.clientHeight || 420;
    if (!box.width || !box.height || !widthPx || !heightPx) return 3.2;
    const scale = Math.min(widthPx / box.width, heightPx / box.height);
    if (!scale) return 3.2;
    // Keep the landmark names readable without letting a larger font pull the ask map back out.
    return Math.max(3.2, Math.min(4.6, 12 / scale));
  }

  window.addEventListener("resize", () => render());
  requestAnimationFrame(() => render());

  svg.addEventListener("click", (evt) => {
    const local = clientToLocal(evt);
    if (!local || !state.onPick) return;
    state.onPick(local, state.floorId);
  });

  return {
    state,
    setFloor(floorId) {
      state.floorId = floorId;
      render();
    },
    setRoute(route, startNode, endNode, labels = {}) {
      state.route = route;
      state.startNode = startNode;
      state.endNode = endNode;
      state.startLabel = labels.start || "";
      state.endLabel = labels.end || "";
      state.focusRoute = Boolean(route?.ok);
      state.focusNodes = null;
      state.askChoices = null;
      state.askPins = null;
      if (!route) state.highlightIds = null;
      render();
    },
    setFocusNodes(nodeIds, choices = []) {
      const ids = new Set(nodeIds || []);
      state.focusNodes = venue.nodes.filter((node) => ids.has(node.id));
      state.askChoices = (choices || []).filter((choice) => choice?.nodeId && choice.label);
      state.askPins = null;
      render();
    },
    setFullFloor(full) {
      state.focusRoute = !full;
      render();
    },
    setHighlight(nodeIds) {
      state.highlightIds = nodeIds || null;
      render();
    },
    onPick(fn) {
      state.onPick = fn;
    },
    render,
  };
}

function escapeXml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/"/g, "&quot;");
}

function textWidth(text, fontSize) {
  let width = 0;
  for (const ch of String(text)) {
    if (ch === "\n") continue;
    width += ch.charCodeAt(0) > 255 ? fontSize * 1.05 : fontSize * 0.62;
  }
  return width;
}

export function wrapMapLabel(text) {
  const value = String(text || "");
  const cut = value.indexOf("（");
  if (cut <= 0 || value.length - cut <= 2) return value;
  const head = value.slice(0, cut).trim();
  const tail = value.slice(cut);
  const closed = tail.endsWith("）");
  const inner = tail.slice(1, closed ? -1 : undefined);
  if (inner.length <= 8) return `${head}\n${tail}`;
  const seat = inner.indexOf("座");
  const splitAt = seat >= 2 && seat < inner.length - 2 ? seat + 1 : Math.ceil(inner.length / 2);
  return `${head}\n（${inner.slice(0, splitAt)}\n${inner.slice(splitAt)}${closed ? "）" : ""}`;
}

function labelLines(text) {
  return String(text || "").split("\n");
}

function labelBox(x, y, text, fontSize, anchor) {
  const lines = labelLines(text);
  const width = Math.max(...lines.map((line) => textWidth(line, fontSize)));
  const left = anchor === "middle" ? x - width / 2 : anchor === "end" ? x - width : x;
  const extra = Math.max(0, lines.length - 1) * fontSize * 1.15;
  return { left, right: left + width, top: y - fontSize, bottom: y + fontSize * 0.28 + extra };
}

function boxesOverlap(a, b, gap = 0.8) {
  return !(a.right + gap < b.left || b.right + gap < a.left || a.bottom + gap < b.top || b.bottom + gap < a.top);
}

function routeObstacleBoxes(bounds, nodes) {
  const boxes = [];
  for (let i = 1; i < nodes.length; i += 1) {
    const a = nodes[i - 1];
    const b = nodes[i];
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 2.4));
    for (let s = 0; s <= steps; s += 1) {
      const t = s / steps;
      const x = a.x + (b.x - a.x) * t;
      const y = yFlip(bounds, a.y + (b.y - a.y) * t);
      boxes.push({ left: x - 1.7, right: x + 1.7, top: y - 1.7, bottom: y + 1.7 });
    }
  }
  return boxes;
}

function pinBox(bounds, node, radius) {
  const y = yFlip(bounds, node.y);
  return { left: node.x - radius, right: node.x + radius, top: y - radius, bottom: y + radius };
}

function inflateBox(box, pad) {
  return { left: box.left - pad, right: box.right + pad, top: box.top - pad, bottom: box.bottom + pad };
}

export function spreadAskPins(points, minGap) {
  const placed = (points || [])
    .filter((point) => point && Number.isFinite(point.x) && Number.isFinite(point.y))
    .map((point) => ({ id: point.id, x: point.x, y: point.y, anchorX: point.x, anchorY: point.y }));
  if (placed.length < 2 || !(minGap > 0)) return placed;
  let close = false;
  for (let i = 0; i < placed.length && !close; i += 1) {
    for (let j = i + 1; j < placed.length; j += 1) {
      if (Math.hypot(placed[i].x - placed[j].x, placed[i].y - placed[j].y) < minGap) close = true;
    }
  }
  if (!close) return placed;
  const cx = placed.reduce((sum, point) => sum + point.anchorX, 0) / placed.length;
  const cy = placed.reduce((sum, point) => sum + point.anchorY, 0) / placed.length;
  let ax = 1;
  let ay = 0;
  let farthest = -1;
  for (let i = 0; i < placed.length; i += 1) {
    for (let j = i + 1; j < placed.length; j += 1) {
      const dx = placed[j].anchorX - placed[i].anchorX;
      const dy = placed[j].anchorY - placed[i].anchorY;
      const dist = Math.hypot(dx, dy);
      if (dist > farthest) {
        farthest = dist;
        ax = dx / (dist || 1);
        ay = dy / (dist || 1);
      }
    }
  }
  const px = -ay;
  const py = ax;
  const ordered = placed.slice().sort((a, b) => (
    ((a.anchorX - cx) * ax + (a.anchorY - cy) * ay) - ((b.anchorX - cx) * ax + (b.anchorY - cy) * ay)
  ));
  const start = -((ordered.length - 1) * minGap) / 2;
  const clear = minGap * 0.85;
  for (let step = 1; step <= 4; step += 1) {
    const shift = minGap * step;
    ordered.forEach((point, index) => {
      const offset = start + index * minGap;
      point.x = cx + px * (offset + shift);
      point.y = cy + py * (offset + shift);
    });
    const apart = ordered.every((pin) => ordered.every((other) => (
      Math.hypot(pin.x - other.anchorX, pin.y - other.anchorY) >= clear
    )));
    if (apart) break;
  }
  return placed;
}

function segmentPoint(pin, spot) {
  const y = pin.viewY;
  const tx = spot.anchor === "end" ? spot.box.right : spot.anchor === "start" ? spot.box.left : (spot.box.left + spot.box.right) / 2;
  const ty = Math.max(spot.box.top, Math.min(y, spot.box.bottom));
  return { x1: pin.x, y1: y, x2: tx, y2: ty };
}

function segmentsCross(a, b) {
  const orient = (px, py, qx, qy, rx, ry) => (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const d1 = orient(a.x1, a.y1, a.x2, a.y2, b.x1, b.y1);
  const d2 = orient(a.x1, a.y1, a.x2, a.y2, b.x2, b.y2);
  const d3 = orient(b.x1, b.y1, b.x2, b.y2, a.x1, a.y1);
  const d4 = orient(b.x1, b.y1, b.x2, b.y2, a.x2, a.y2);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

export function untangleAskLabels(bounds, placed) {
  const items = placed.map((entry) => ({
    ...entry,
    pin: {
      x: (entry.pin || entry.node).x,
      viewY: bounds.maxY + bounds.minY - (entry.pin || entry.node).y,
    },
  }));
  for (let pass = 0; pass < 6; pass += 1) {
    let swapped = false;
    for (let i = 0; i < items.length; i += 1) {
      for (let j = i + 1; j < items.length; j += 1) {
        const left = segmentPoint(items[i].pin, items[i].spot);
        const right = segmentPoint(items[j].pin, items[j].spot);
        if (!segmentsCross(left, right)) continue;
        const swap = items[i].spot;
        items[i].spot = items[j].spot;
        items[j].spot = swap;
        swapped = true;
      }
    }
    if (!swapped) break;
  }
  return items;
}

export function layoutFloorLabels(bounds, items, fontSize) {
  const gap = Math.max(0.7, fontSize * 0.22);
  const placed = [];
  const occupied = [];
  const ordered = (items || [])
    .filter((item) => item && Number.isFinite(item.x) && Number.isFinite(item.y) && item.text)
    .slice()
    .sort((a, b) => a.y - b.y || a.x - b.x || String(a.id).localeCompare(String(b.id)));
  for (const item of ordered) occupied.push(pinBox(bounds, item, Math.max(1.8, fontSize * 0.45)));
  for (const item of ordered) {
    const spot = placeSeparatedLabel(bounds, item, item.text, fontSize, occupied, gap);
    occupied.push(inflateBox(spot.box, gap));
    placed.push({ id: item.id, text: item.text, mark: item.mark !== false, pinX: item.x, pinY: item.y, ...spot });
  }
  return placed;
}

export function layoutAskLabels(bounds, items, fontSize, gap = Math.max(1.8, fontSize * 0.42)) {
  const occupied = items.map((item) => pinBox(bounds, item, 4.6));
  return items.map((item) => {
    const spot = placeSeparatedLabel(bounds, item, item.text, fontSize, occupied, gap);
    occupied.push(inflateBox(spot.box, gap));
    return { id: item.id, text: item.text, ...spot };
  });
}

function placeSeparatedLabel(bounds, node, text, fontSize, occupied, gap) {
  const y = yFlip(bounds, node.y);
  const candidates = [];
  const reach = Math.max(3.4, fontSize * 1.05);
  for (let ring = 0; ring < 18; ring += 1) {
    const dist = reach + ring * fontSize * 0.9;
    const lifts = [0, -fontSize * 1.15, fontSize * 1.15, -fontSize * 2.3, fontSize * 2.3, -fontSize * 3.45, fontSize * 3.45, -fontSize * 4.6, fontSize * 4.6];
    for (const lift of lifts) {
      candidates.push({ x: node.x + dist, y: y + lift, anchor: "start" });
      candidates.push({ x: node.x - dist, y: y + lift, anchor: "end" });
    }
    candidates.push({ x: node.x, y: y - dist, anchor: "middle" });
    candidates.push({ x: node.x, y: y + dist + fontSize, anchor: "middle" });
  }
  let best = null;
  let bestScore = Infinity;
  for (const candidate of candidates) {
    const box = labelBox(candidate.x, candidate.y, text, fontSize, candidate.anchor);
    const padded = inflateBox(box, gap);
    const overlap = occupied.reduce((sum, other) => sum + overlapArea(padded, other), 0);
    const away = Math.hypot((box.left + box.right) / 2 - node.x, (box.top + box.bottom) / 2 - y);
    if (overlap === 0) return { ...candidate, box };
    const score = overlap * 1000 + away;
    if (score < bestScore) {
      bestScore = score;
      best = { ...candidate, box };
    }
  }
  return best;
}

function boxInside(box, area) {
  return box.left >= area.left && box.right <= area.right && box.top >= area.top && box.bottom <= area.bottom;
}

export function placeLabel(bounds, node, text, fontSize, occupied, neighbors, stayInside = null) {
  const y = yFlip(bounds, node.y);
  const nearest = neighbors
    .filter((other) => other && other.floorId === node.floorId)
    .sort((a, b) => Math.hypot(a.x - node.x, a.y - node.y) - Math.hypot(b.x - node.x, b.y - node.y))[0];
  const preferLeft = nearest ? node.x <= nearest.x : false;
  const side = preferLeft ? -1 : 1;
  const scale = Math.max(1, fontSize / 3.2);
  const candidates = [];
  for (const dy of [-6.2, -11.4, -16.6, 7.4, 12.6, 17.8, -22, 23, -28, 29]) {
    const shift = dy * scale;
    for (const dx of [5.2, 10.4, 15.6]) {
      candidates.push({ x: node.x + side * dx * scale, y: y + shift, anchor: side < 0 ? "end" : "start" });
      candidates.push({ x: node.x - side * dx * scale, y: y + shift, anchor: side < 0 ? "start" : "end" });
    }
    candidates.push({ x: node.x, y: y + shift, anchor: "middle" });
  }
  const ordered = stayInside
    ? [...candidates.filter((candidate) => boxInside(labelBox(candidate.x, candidate.y, text, fontSize, candidate.anchor), stayInside)), ...candidates]
    : candidates;
  let best = null;
  let bestOverlap = Infinity;
  for (const candidate of ordered) {
    const box = labelBox(candidate.x, candidate.y, text, fontSize, candidate.anchor);
    const overlap = occupied.reduce((sum, other) => sum + overlapArea(box, other), 0);
    if (overlap === 0) return { ...candidate, box };
    if (overlap < bestOverlap) {
      bestOverlap = overlap;
      best = { ...candidate, box };
    }
  }
  return best;
}

function labelsTooClose(a, b, gap) {
  return overlapArea(inflateBox(a, gap), b) > 0;
}

export function separateRouteLabel(bounds, node, text, fontSize, occupied, labelBoxes, stayInside = null) {
  const y = yFlip(bounds, node.y);
  const gap = Math.max(2.8, fontSize * 0.95);
  const scale = Math.max(1, fontSize / 3.2);
  const candidates = [];
  for (let ring = 0; ring < 8; ring += 1) {
    for (const dy of [-6.2, 7.4, -11.4, 12.6, -16.6, 17.8, -22, 23, -28, 29, -34, 35]) {
      const shift = (dy + Math.sign(dy) * ring * 4.6) * scale;
      for (const dx of [5.2, 10.4, 15.6, 20.8, 26]) {
        const reach = (dx + ring * 3.6) * scale;
        candidates.push({ x: node.x - reach, y: y + shift, anchor: "end" });
        candidates.push({ x: node.x + reach, y: y + shift, anchor: "start" });
      }
      candidates.push({ x: node.x, y: y + shift, anchor: "middle" });
    }
  }
  const clear = (box) => occupied.every((other) => overlapArea(box, other) === 0)
    && labelBoxes.every((other) => !labelsTooClose(box, other, gap));
  const ordered = stayInside
    ? [...candidates.filter((candidate) => boxInside(labelBox(candidate.x, candidate.y, text, fontSize, candidate.anchor), stayInside)), ...candidates]
    : candidates;
  let best = null;
  let bestScore = Infinity;
  for (const candidate of ordered) {
    const box = labelBox(candidate.x, candidate.y, text, fontSize, candidate.anchor);
    if (clear(box)) return { ...candidate, box };
    const overlap = occupied.reduce((sum, other) => sum + overlapArea(box, other), 0)
      + labelBoxes.reduce((sum, other) => sum + overlapArea(inflateBox(box, gap), other), 0);
    const away = Math.hypot((box.left + box.right) / 2 - node.x, (box.top + box.bottom) / 2 - y);
    const score = overlap * 1000 + away;
    if (score < bestScore) {
      bestScore = score;
      best = { ...candidate, box };
    }
  }
  return best;
}

function overlapArea(a, b) {
  const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  if (width <= 0 || height <= 0) return 0;
  return width * height;
}

function marker(bounds, node, color, caption, spot, fontSize = 3.2, withLeader = false, pin = null) {
  const drawn = pin || node;
  const y = yFlip(bounds, drawn.y);
  const trueY = yFlip(bounds, node.y);
  const lines = labelLines(caption);
  const body = lines.length === 1
    ? escapeXml(caption)
    : lines.map((line, index) => `<tspan x="${spot.x}" dy="${index === 0 ? 0 : (fontSize * 1.15).toFixed(2)}">${escapeXml(line)}</tspan>`).join("");
  let lead = "";
  if (withLeader && spot.box) {
    const tx = spot.anchor === "end" ? spot.box.right : spot.anchor === "start" ? spot.box.left : (spot.box.left + spot.box.right) / 2;
    const ty = Math.max(spot.box.top, Math.min(y, spot.box.bottom));
    if (Math.hypot(tx - drawn.x, ty - y) > 2.4) {
      lead = `<line x1="${drawn.x}" y1="${y}" x2="${tx.toFixed(2)}" y2="${ty.toFixed(2)}" stroke="${color}" stroke-width="0.55"/>`;
    }
  }
  let tether = "";
  if (pin && Math.hypot(pin.x - node.x, pin.y - node.y) > 0.4) {
    tether = `<line x1="${node.x}" y1="${trueY}" x2="${pin.x}" y2="${y}" stroke="${color}" stroke-width="0.45"/><circle cx="${node.x}" cy="${trueY}" r="0.85" fill="${color}"/>`;
  }
  return `<g>${tether}${lead}<circle cx="${drawn.x}" cy="${y}" r="__PIN__" fill="#ffffff"/><circle cx="${drawn.x}" cy="${y}" r="__PIN_CORE__" fill="${color}"/><text x="${spot.x}" y="${spot.y}" text-anchor="${spot.anchor}" font-size="${fontSize.toFixed(2)}" font-weight="700" fill="${color}" stroke="#ffffff" stroke-width="${Math.max(0.8, fontSize * 0.22).toFixed(2)}" paint-order="stroke">${body}</text></g>`;
}

export function renderStack(el, venue, route) {
  const used = new Set((route?.connectorsUsed || []).map((c) => c.id));
  el.innerHTML = venue.floors
    .slice()
    .reverse()
    .map((floor) => {
      const on = route?.floors?.includes(floor.id);
      const marks = venue.connectors
        .filter((c) => used.has(c.id) && c.floors.includes(floor.id))
        .map((c, idx) => {
          const color = c.kind === "lift" ? "#1d4e89" : c.kind === "escalator" ? "#b86e00" : "#5c4d7a";
          return `<i style="left:${12 + idx * 14}px;background:${color}" title="${c.nameZh}"></i>`;
        })
        .join("");
      return `<div class="stack-row"><span>${floor.labelZh}</span><div class="stack-bar ${on ? "on" : ""}">${marks}</div></div>`;
    })
    .join("");
}

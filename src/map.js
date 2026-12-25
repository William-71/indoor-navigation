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

  function applyView(floorId) {
    const pts = state.focusRoute ? routePoints(floorId) : [];
    if (state.startNode?.floorId === floorId && state.route?.ok && state.focusRoute) pts.push(state.startNode);
    if (state.endNode?.floorId === floorId && state.route?.ok && state.focusRoute) pts.push(state.endNode);
    if (pts.length < 1) {
      svg.setAttribute("viewBox", `${bounds.minX} ${bounds.minY} ${width} ${height}`);
      return;
    }
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const pad = 18;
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
    minX = Math.max(bounds.minX, minX);
    maxX = Math.min(bounds.maxX, maxX);
    minY = Math.max(bounds.minY, minY);
    maxY = Math.min(bounds.maxY, maxY);
    const viewY = bounds.maxY + bounds.minY - maxY;
    svg.setAttribute("viewBox", `${minX} ${viewY} ${Math.max(12, maxX - minX)} ${Math.max(12, maxY - minY)}`);
  }

  function render() {
    const floorId = state.floorId;
    const parts = [];
    const routeActive = Boolean(state.route?.ok);
    const focusIds = new Set();
    if (state.startNode) focusIds.add(state.startNode.unitId);
    if (state.endNode) focusIds.add(state.endNode.unitId);
    const routeUnitIds = new Set();
    if (routeActive) {
      const byId = new Map(venue.nodes.map((n) => [n.id, n]));
      for (const id of state.route.nodeIds) {
        const node = byId.get(id);
        if (node) routeUnitIds.add(node.unitId);
      }
    }
    applyView(floorId);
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
      if (!unit.unitNumber || unit.category !== "room") continue;
      const ring = unit.rings[0];
      if (!ring) continue;
      const xs = ring.exterior.map((p) => p[0]);
      const ys = ring.exterior.map((p) => p[1]);
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
      const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
      const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
      if (span < 4.5) continue;
      const focused = focusIds.has(unit.id);
      if (routeActive && state.focusRoute && !focused) continue;
      parts.push(
        `<text x="${cx}" y="${yFlip(bounds, cy)}" text-anchor="middle" dominant-baseline="middle" font-size="${focused ? 3.2 : 2.2}" fill="${focused ? "#202124" : "#9aa0a6"}">${escapeXml(unit.unitNumber)}</text>`,
      );
    }

    for (const place of venue.places.filter((p) => p.floorId === floorId && p.kind === "parking-bay")) {
      const focused = state.endNode?.id === place.nodeId || state.startNode?.id === place.nodeId;
      if (routeActive && state.focusRoute && !focused) continue;
      parts.push(
        `<g><circle cx="${place.x}" cy="${yFlip(bounds, place.y)}" r="1.6" fill="#1a73e8"/><text x="${place.x + 2.2}" y="${yFlip(bounds, place.y)}" font-size="2.6" fill="#174ea6">示範${escapeXml(place.bay)}</text></g>`,
      );
    }
    for (const place of venue.places.filter((p) => p.floorId === floorId && p.kind === "classroom")) {
      const focused = state.endNode?.id === place.nodeId || state.startNode?.id === place.nodeId;
      if (routeActive && state.focusRoute && !focused) continue;
      parts.push(
        `<g><rect x="${place.x - 1.5}" y="${yFlip(bounds, place.y) - 1.5}" width="3" height="3" fill="#0b8043"/><text x="${place.x + 2.2}" y="${yFlip(bounds, place.y)}" font-size="2.6" fill="#0b8043">示範${escapeXml(place.room)}</text></g>`,
      );
    }
    for (const place of venue.places.filter((p) => p.floorId === floorId && p.kind === "pickup")) {
      const node = venue.nodes.find((n) => n.id === place.nodeId);
      const x = Number.isFinite(place.x) ? place.x : node?.x;
      const y = Number.isFinite(place.y) ? place.y : node?.y;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const focused = state.endNode?.id === place.nodeId || state.startNode?.id === place.nodeId;
      if (routeActive && state.focusRoute && !focused) continue;
      parts.push(
        `<g><circle cx="${x}" cy="${yFlip(bounds, y)}" r="1.8" fill="#0b8043"/><text x="${x + 2.4}" y="${yFlip(bounds, y)}" font-size="2.5" fill="#0b8043">示範上車點</text></g>`,
      );
    }

    if (state.route?.ok) {
      const nodes = state.route.nodeIds
        .map((id) => venue.nodes.find((n) => n.id === id))
        .filter(Boolean);
      const highlight = state.highlightIds ? new Set(state.highlightIds) : null;
      let segment = [];
      const flush = () => {
        if (segment.length < 2) {
          segment = [];
          return;
        }
        const d = segment.map((n, i) => `${i ? "L" : "M"}${n.x},${yFlip(bounds, n.y)}`).join(" ");
        const active = !highlight || segment.some((n) => highlight.has(n.id));
        parts.push(`<path d="${d}" fill="none" stroke="#ffffff" stroke-width="${active ? 5.2 : 3.2}" stroke-linecap="round" stroke-linejoin="round"/>`);
        parts.push(`<path d="${d}" fill="none" stroke="${active ? "#174ea6" : "#8ab4f8"}" stroke-width="${active ? 3.2 : 1.8}" stroke-linecap="round" stroke-linejoin="round"/>`);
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
      for (const connector of state.route.connectorsUsed) {
        const node = venue.nodes.find((n) => connector.unitIds.includes(n.unitId) && n.floorId === floorId);
        if (!node) continue;
        const color = connector.kind === "lift" ? "#1967d2" : connector.kind === "escalator" ? "#e37400" : "#8430ce";
        const active = highlight && state.route.nodeIds.some((id) => highlight.has(id) && venue.nodes.find((n) => n.id === id)?.unitId === node.unitId);
        parts.push(
          `<circle cx="${node.x}" cy="${yFlip(bounds, node.y)}" r="${active ? 3.6 : 2.6}" fill="${color}" stroke="#ffffff" stroke-width="0.6"/><text x="${node.x + 4.2}" y="${yFlip(bounds, node.y) + 4.6}" font-size="2.8" fill="${color}">${escapeXml(connector.nameZh)}</text>`,
        );
      }
    }

    if (state.startNode && state.startNode.floorId === floorId) {
      parts.push(marker(bounds, state.startNode, "#188038", "起", state.startLabel));
    }
    if (state.endNode && state.endNode.floorId === floorId) {
      parts.push(marker(bounds, state.endNode, "#d93025", "終", state.endLabel));
    }

    svg.innerHTML = parts.join("");
  }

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
      if (!route) state.highlightIds = null;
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

function marker(bounds, node, color, text, label = "") {
  const y = yFlip(bounds, node.y);
  const caption = label ? `${text} ${label}` : text;
  return `<g><circle cx="${node.x}" cy="${y}" r="4.2" fill="#ffffff"/><circle cx="${node.x}" cy="${y}" r="3.1" fill="${color}"/><text x="${node.x}" y="${y - 5.2}" text-anchor="middle" font-size="3.2" font-weight="700" fill="${color}">${escapeXml(caption)}</text></g>`;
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

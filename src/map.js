const FILL = {
  room: "#f4d7b0",
  theater: "#f0c9a0",
  foodservice: "#f0c9a0",
  office: "#e7d3b0",
  walkway: "#efe7d8",
  lobby: "#e7dcc8",
  elevator: "#c5d7ee",
  escalator: "#f6e0b5",
  stairs: "#ddd4ea",
  ramp: "#d9e4d2",
  parking: "#d5e3ea",
  road: "#e4eef2",
  steps: "#e7e0d2",
  nonpublic: "#e4e0d8",
  opentobelow: "#f7f4ee",
  vegetation: "#e3ead9",
  unspecified: "#ece7de",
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

  function render() {
    const floorId = state.floorId;
    const parts = [];
    parts.push(`<rect x="${bounds.minX}" y="${bounds.minY}" width="${width}" height="${height}" fill="#fbf8f2"/>`);

    for (const outline of venue.outlines.filter((o) => o.floorId === floorId)) {
      for (const ring of outline.rings) {
        parts.push(`<path d="${ringPath(bounds, ring)}" fill="#f3eee4" stroke="#d9d0c1" stroke-width="0.4"/>`);
      }
    }

    const units = venue.units.filter((u) => u.floorId === floorId);
    for (const unit of units) {
      const fill = FILL[unit.category] || "#ece7de";
      const opacity = unit.walkable ? 1 : 0.55;
      for (const ring of unit.rings) {
        parts.push(
          `<path d="${ringPath(bounds, ring)}" fill="${fill}" fill-opacity="${opacity}" stroke="#cbbfae" stroke-width="0.25" data-unit="${unit.id}"/>`,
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
      parts.push(
        `<text x="${cx}" y="${yFlip(bounds, cy)}" text-anchor="middle" dominant-baseline="middle" font-size="2.4" fill="#5c4a32">${unit.unitNumber}</text>`,
      );
    }

    for (const place of venue.places.filter((p) => p.floorId === floorId && p.kind === "parking-bay")) {
      parts.push(
        `<g><circle cx="${place.x}" cy="${yFlip(bounds, place.y)}" r="1.6" fill="#1d4e89"/><text x="${place.x + 2.2}" y="${yFlip(bounds, place.y)}" font-size="2.6" fill="#1d4e89">示範${place.bay}</text></g>`,
      );
    }
    for (const place of venue.places.filter((p) => p.floorId === floorId && p.kind === "classroom")) {
      parts.push(
        `<g><rect x="${place.x - 1.5}" y="${yFlip(bounds, place.y) - 1.5}" width="3" height="3" fill="#0f6e6b"/><text x="${place.x + 2.2}" y="${yFlip(bounds, place.y)}" font-size="2.6" fill="#0f6e6b">示範${place.room}</text></g>`,
      );
    }
    for (const place of venue.places.filter((p) => p.floorId === floorId && p.kind === "pickup")) {
      const node = venue.nodes.find((n) => n.id === place.nodeId);
      const x = Number.isFinite(place.x) ? place.x : node?.x;
      const y = Number.isFinite(place.y) ? place.y : node?.y;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      parts.push(
        `<g><circle cx="${x}" cy="${yFlip(bounds, y)}" r="1.8" fill="#0f6e6b"/><text x="${x + 2.4}" y="${yFlip(bounds, y)}" font-size="2.5" fill="#0f6e6b">示範上車點</text></g>`,
      );
    }

    if (state.route?.ok) {
      const nodes = state.route.nodeIds
        .map((id) => venue.nodes.find((n) => n.id === id))
        .filter(Boolean);
      let segment = [];
      const flush = () => {
        if (segment.length < 2) {
          segment = [];
          return;
        }
        const d = segment.map((n, i) => `${i ? "L" : "M"}${n.x},${yFlip(bounds, n.y)}`).join(" ");
        parts.push(`<path d="${d}" fill="none" stroke="#c2412d" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>`);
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
        const color = connector.kind === "lift" ? "#1d4e89" : connector.kind === "escalator" ? "#b86e00" : "#5c4d7a";
        parts.push(
          `<circle cx="${node.x}" cy="${yFlip(bounds, node.y)}" r="2.2" fill="${color}"/><text x="${node.x + 2.6}" y="${yFlip(bounds, node.y) - 2.4}" font-size="2.5" fill="${color}">${connector.nameZh}</text>`,
        );
      }
    }

    if (state.startNode && state.startNode.floorId === floorId) {
      parts.push(marker(bounds, state.startNode, "#0f6e6b", "起"));
    }
    if (state.endNode && state.endNode.floorId === floorId) {
      parts.push(marker(bounds, state.endNode, "#c2412d", "終"));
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
    setRoute(route, startNode, endNode) {
      state.route = route;
      state.startNode = startNode;
      state.endNode = endNode;
      render();
    },
    onPick(fn) {
      state.onPick = fn;
    },
    render,
  };
}

function marker(bounds, node, color, text) {
  const y = yFlip(bounds, node.y);
  return `<g><circle cx="${node.x}" cy="${y}" r="2.6" fill="${color}"/><text x="${node.x}" y="${y - 3.4}" text-anchor="middle" font-size="3" fill="${color}">${text}</text></g>`;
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

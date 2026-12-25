/** Floor-graph routing. Paths are computed on venue edges, never guessed from text. */

const WALK_SPEED = 1.25;
const FLOOR_ORDINAL = { G: 0, "1": 1, "2": 2, "3": 3, "4": 4 };

export function buildIndex(venue) {
  const nodes = new Map(venue.nodes.map((n) => [n.id, n]));
  const connectors = new Map(venue.connectors.map((c) => [c.id, c]));
  const adj = new Map();
  for (const node of venue.nodes) adj.set(node.id, []);
  for (const edge of venue.edges) {
    adj.get(edge.from).push({ ...edge, to: edge.to });
    adj.get(edge.to).push({ ...edge, to: edge.from, from: edge.to });
  }
  const floors = new Map(venue.floors.map((f) => [f.id, f]));
  return { nodes, connectors, adj, floors, venue };
}

function edgeCost(edge, mode) {
  const meters = edge.meters || 1;
  if (edge.kind === "walk") return meters;
  if (edge.kind === "driveway") return meters * 1.35;
  if (edge.kind === "ramp") return meters + 6;
  // Lifts and escalators share one cost. Stairs stay unavailable until neither can make the floor change.
  if (edge.kind === "escalator" || edge.kind === "lift") return mode === "stairs-ok" ? 12 + meters * 0.3 : 11 + meters * 0.3;
  if (edge.kind === "stairs") {
    if (mode === "no-stairs") return Infinity;
    if (mode === "stairs-compare") return meters * 1.15;
    return 28 + meters * 2.4;
  }
  return meters;
}

const ROOM_CATS = new Set([
  "room",
  "theater",
  "foodservice",
  "office",
  "restroom.female",
  "restroom.male",
  "restroom.wheelchair",
  "restroom.unisex",
  "mothersroom",
]);

function allowed(edge, closed, mode) {
  if (edge.connectorId && closed.has(edge.connectorId)) return false;
  if (edge.kind === "stairs" && mode === "no-stairs") return false;
  return Number.isFinite(edgeCost(edge, mode));
}

function roomTransitPenalty(index, nodeId, startId, endId) {
  if (nodeId === startId || nodeId === endId) return 0;
  if (String(nodeId).startsWith("n-bay-")) return 400;
  const node = index.nodes.get(nodeId);
  // Prefer the corridor. A shop may still be crossed when it is the only link.
  return node && ROOM_CATS.has(node.category) ? 400 : 0;
}

export function dijkstra(index, startId, endId, closed, mode) {
  if (!index.nodes.has(startId) || !index.nodes.has(endId)) return null;
  const dist = new Map([[startId, 0]]);
  const prev = new Map();
  const used = new Set();
  const heap = [[0, startId]];

  while (heap.length) {
    heap.sort((a, b) => a[0] - b[0]);
    const [cost, id] = heap.shift();
    if (used.has(id)) continue;
    used.add(id);
    if (id === endId) break;
    for (const edge of index.adj.get(id) || []) {
      if (!allowed(edge, closed, mode)) continue;
      const fromNode = index.nodes.get(id);
      const toNode = index.nodes.get(edge.to);
      // Extra floor changes are worse than a longer walk on the destination floor.
      const floorPenalty = fromNode && toNode && fromNode.floorId !== toNode.floorId ? 70 : 0;
      const next = cost + edgeCost(edge, mode) + floorPenalty + roomTransitPenalty(index, edge.to, startId, endId);
      if (next < (dist.get(edge.to) ?? Infinity)) {
        dist.set(edge.to, next);
        prev.set(edge.to, { from: id, edge });
        heap.push([next, edge.to]);
      }
    }
  }
  if (!dist.has(endId)) return null;

  const nodeIds = [endId];
  const edges = [];
  let cursor = endId;
  while (cursor !== startId) {
    const step = prev.get(cursor);
    if (!step) return null;
    edges.push(step.edge);
    cursor = step.from;
    nodeIds.push(cursor);
  }
  nodeIds.reverse();
  edges.reverse();
  return summarizePath(index, nodeIds, edges, dist.get(endId));
}

function summarizePath(index, nodeIds, edges, cost) {
  let walkMeters = 0;
  let vertical = [];
  const floors = [];
  for (const id of nodeIds) {
    const floorId = index.nodes.get(id).floorId;
    if (!floors.length || floors[floors.length - 1] !== floorId) floors.push(floorId);
  }
  for (const edge of edges) {
    if (edge.kind === "walk" || edge.kind === "driveway" || edge.kind === "ramp") {
      walkMeters += edge.meters;
    } else if (edge.kind === "stairs" || edge.kind === "lift" || edge.kind === "escalator") {
      vertical.push(edge);
      walkMeters += Math.min(edge.meters, 4);
    }
  }
  const floorChanges = Math.max(0, floors.length - 1);
  return { nodeIds, edges, cost, walkMeters, vertical, floors, floorChanges };
}

export function planRoute(index, startId, endId, closedIds = [], labels = {}) {
  const closed = new Set(closedIds);
  const preferred = dijkstra(index, startId, endId, closed, "no-stairs");
  const fallback = dijkstra(index, startId, endId, closed, "stairs-ok");

  let chosen = null;
  let reason = "";
  if (preferred) {
    chosen = preferred;
    reason = "優先使用扶手電梯或升降機。樓梯只在沒有可用的升降機或扶手電梯能完成這次樓層轉換時才使用。";
  } else if (fallback) {
    chosen = fallback;
    reason = "目前沒有可用的升降機或扶手電梯連到目的地，改為可走通的樓梯路線。";
  }

  if (!chosen) {
    return {
      ok: false,
      message: "在目前關閉的設施下，平面圖上找不到可走的路線。",
    };
  }

  if (startId === endId) {
    const end = index.nodes.get(endId);
    const endName = labels.end || end.label;
    return {
      ok: true,
      reason: "起點和目的地是同一個位置。",
      steps: [{
        kind: "arrive",
        floorId: end.floorId,
        text: `你已經在${endName}。`,
        nodeIds: [end.id],
      }],
      connectorsUsed: [],
      nodeIds: [endId],
      edges: [],
      floors: [end.floorId],
      walkMeters: 0,
      minutes: 0,
      start: end,
      end,
    };
  }

  chosen = smoothPath(index, chosen);
  const steps = describeSteps(index, chosen, labels);
  const startFloor = index.nodes.get(startId)?.floorId;
  const endFloor = index.nodes.get(endId)?.floorId;
  const span = Math.abs((FLOOR_ORDINAL[endFloor] ?? 0) - (FLOOR_ORDINAL[startFloor] ?? 0));
  if (chosen.floorChanges > span) {
    reason += " 樓層圖上找不到更少樓層轉換的走法，所以步驟裏會出現多過一次上落。";
  }
  const connectorsUsed = [];
  const seen = new Set();
  for (const edge of chosen.edges) {
    if (!edge.connectorId || seen.has(edge.connectorId)) continue;
    seen.add(edge.connectorId);
    const connector = index.connectors.get(edge.connectorId);
    if (connector) connectorsUsed.push(connector);
  }

  return {
    ok: true,
    reason,
    steps,
    connectorsUsed,
    nodeIds: chosen.nodeIds,
    edges: chosen.edges,
    floors: chosen.floors,
    walkMeters: Math.round(chosen.walkMeters),
    minutes: chosen.walkMeters < 1 ? 0 : Math.max(1, Math.round(chosen.walkMeters / WALK_SPEED / 60)),
    start: index.nodes.get(startId),
    end: index.nodes.get(endId),
  };
}

function floorLabel(index, floorId) {
  const floor = index.floors.get(floorId);
  return floor ? `${floor.labelZh} ${floor.labelEn}` : floorId;
}

function describeSteps(index, path, labels = {}) {
  const steps = [];
  const { nodeIds, edges } = path;
  let i = 0;
  while (i < edges.length) {
    const edge = edges[i];
    const from = index.nodes.get(nodeIds[i]);
    if (edge.kind === "lift" || edge.kind === "escalator" || edge.kind === "stairs" || edge.kind === "ramp") {
      const j = i;
      const connectorId = edge.connectorId;
      const to = index.nodes.get(nodeIds[j + 1]);
      const connector = connectorId ? index.connectors.get(connectorId) : null;
      const name = connector ? connector.nameZh : kindName(edge.kind);
      const verb =
        edge.kind === "lift"
          ? "乘"
          : edge.kind === "escalator"
            ? "乘"
            : edge.kind === "stairs"
              ? "行"
              : "沿";
      const direction = to.z > from.z ? "上到" : to.z < from.z ? "落到" : "前往";
      steps.push({
        kind: edge.kind,
        floorId: from.floorId,
        toFloorId: to.floorId,
        connectorId,
        text: `${verb}${name}，由 ${floorLabel(index, from.floorId)} ${direction} ${floorLabel(index, to.floorId)}。這是一次樓層轉換，到步後先確認樓層。`,
        nodeIds: nodeIds.slice(i, j + 2),
      });
      i = j + 1;
      continue;
    }

    let j = i;
    while (j < edges.length && (edges[j].kind === "walk" || edges[j].kind === "driveway")) {
      j += 1;
    }
    const to = index.nodes.get(nodeIds[j]);
    const viaDrive = edges.slice(i, j).some((e) => e.kind === "driveway");
    const next = edges[j];
    const nextConnector = next?.connectorId ? index.connectors.get(next.connectorId) : null;
    const destName =
      j === nodeIds.length - 1 && labels.end
        ? labels.end
        : nextConnector
          ? nextConnector.nameZh
          : to.label;
    const walkNodes = nodeIds.slice(i, j + 1).map((id) => index.nodes.get(id));
    steps.push(...walkTurnSteps(index, walkNodes, edges.slice(i, j), destName, viaDrive));
    i = j;
  }

  const end = index.nodes.get(nodeIds[nodeIds.length - 1]);
  const endName = labels.end || end.label;
  const connectorDest = /升降機|扶手電梯|樓梯|斜道/.test(endName);
  steps.push({
    kind: "arrive",
    floorId: end.floorId,
    text: connectorDest
      ? `到達 ${endName}。請確認你在這一層，不是其他樓層的同一部設施。`
      : `到達 ${endName}。目的地是這一層的這個單位，不是其他樓層的相同編號。`,
    nodeIds: [end.id],
  });
  return steps;
}

function walkTurnSteps(index, nodes, edges, destName, viaDrive) {
  const turns = findTurns(nodes);
  const steps = [];
  let start = 0;
  const driveNote = viaDrive ? "這段經過停車場行車通道，請靠行人位置走。" : "";
  if (!turns.length) {
    const meters = pathMeters(edges, 0, edges.length);
    steps.push({
      kind: "walk",
      floorId: nodes[0].floorId,
      text: `在 ${floorLabel(index, nodes[0].floorId)} 沿通道直行約 ${Math.max(1, Math.round(meters))} 米，前往 ${destName}。${driveNote}`,
      nodeIds: nodes.map((node) => node.id),
      meters: Math.round(meters),
    });
    return steps;
  }
  for (let t = 0; t < turns.length; t += 1) {
    const turn = turns[t];
    const meters = pathMetersBetween(nodes, start, turn.index);
    const place = turnPlace(index, nodes[turn.index]);
    const lead = t === 0 ? `在 ${floorLabel(index, nodes[0].floorId)} ` : "";
    steps.push({
      kind: "walk",
      floorId: nodes[0].floorId,
      text: `${lead}沿通道直行約 ${Math.max(1, Math.round(meters))} 米，到${place}${turn.word}。${t === 0 ? driveNote : ""}`,
      nodeIds: nodes.slice(start, turn.index + 1).map((node) => node.id),
      meters: Math.round(meters),
    });
    start = turn.index;
  }
  const lastMeters = pathMetersBetween(nodes, start, nodes.length - 1);
  const lastTurn = turns[turns.length - 1];
  steps.push({
    kind: "walk",
    floorId: nodes[0].floorId,
    text: `${lastTurn.word}後沿通道步行約 ${Math.max(1, Math.round(lastMeters))} 米，前往 ${destName}。`,
    nodeIds: nodes.slice(start).map((node) => node.id),
    meters: Math.round(lastMeters),
  });
  return steps;
}

function findTurns(nodes) {
  const turns = [];
  for (let i = 1; i < nodes.length - 1; i += 1) {
    const beforeNode = lookAlong(nodes, i, -1, 3.5);
    const afterNode = lookAlong(nodes, i, 1, 3.5);
    if (!beforeNode || !afterNode) continue;
    const before = heading(beforeNode, nodes[i]);
    const after = heading(nodes[i], afterNode);
    if (before == null || after == null) continue;
    let delta = after - before;
    while (delta > Math.PI) delta -= Math.PI * 2;
    while (delta < -Math.PI) delta += Math.PI * 2;
    const degrees = (delta * 180) / Math.PI;
    // A visible corridor corner is often a little under 45 degrees after the path is smoothed.
    if (Math.abs(degrees) < 32) continue;
    const word = Math.abs(degrees) >= 150 ? "向後轉" : degrees > 0 ? "左轉" : "右轉";
    const previous = turns[turns.length - 1];
    if (previous && pathMetersBetween(nodes, previous.index, i) < 6) {
      // A short corridor jog is one turn, not a new instruction every few metres.
      if (Math.abs(degrees) > Math.abs(previous.degrees)) turns[turns.length - 1] = { index: i, word, degrees };
      continue;
    }
    turns.push({ index: i, word, degrees });
  }
  return turns;
}

function lookAlong(nodes, index, direction, minMeters) {
  let walked = 0;
  let cursor = index;
  while (cursor + direction >= 0 && cursor + direction < nodes.length) {
    const next = cursor + direction;
    walked += Math.hypot(nodes[next].x - nodes[cursor].x, nodes[next].y - nodes[cursor].y);
    cursor = next;
    if (walked >= minMeters) return nodes[cursor];
  }
  return walked >= 1.2 ? nodes[cursor] : null;
}

function heading(a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (Math.hypot(dx, dy) < 0.4) return null;
  return Math.atan2(dy, dx);
}

function pathMeters(edges, from, to) {
  let meters = 0;
  for (let i = from; i < to; i += 1) meters += edges[i].meters;
  return meters;
}

function pathMetersBetween(nodes, from, to) {
  let meters = 0;
  for (let i = from; i < to; i += 1) {
    meters += Math.hypot(nodes[i + 1].x - nodes[i].x, nodes[i + 1].y - nodes[i].y);
  }
  return meters;
}

function turnPlace(index, node) {
  let best = null;
  for (const unit of index.venue.units || []) {
    if (unit.floorId !== node.floorId || !unit.unitNumber || unit.category !== "room") continue;
    const dist = distanceToUnit(unit, node.x, node.y);
    // Name the shop beside the corner. A large shop centroid can sit far from its own frontage.
    if (dist > 6) continue;
    if (!best || dist < best.dist) best = { dist, label: `${unit.unitNumber}號舖` };
  }
  if (best) return `${best.label}對出`;
  const corridor = node.label && !/號舖/.test(node.label) ? node.label : `${floorLabel(index, node.floorId)}通道`;
  return `${corridor}轉角`;
}

function distanceToUnit(unit, x, y) {
  let best = Infinity;
  for (const ring of unit.rings || []) {
    const exterior = ring.exterior || [];
    if (pointInRing(exterior, x, y) && !(ring.holes || []).some((hole) => pointInRing(hole, x, y))) return 0;
    for (let i = 0; i < exterior.length; i += 1) {
      const a = exterior[i];
      const b = exterior[(i + 1) % exterior.length];
      best = Math.min(best, distanceToSegment(x, y, a[0], a[1], b[0], b[1]));
    }
  }
  return best;
}

function distanceToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function smoothPath(index, path) {
  const nodes = path.nodeIds.map((id) => index.nodes.get(id));
  const kept = [nodes[0]];
  let anchor = 0;
  for (let i = 2; i < nodes.length; i += 1) {
    const from = nodes[anchor];
    const to = nodes[i];
    if (from.floorId !== to.floorId || !segmentStaysClear(index, from, to, nodes[0], nodes[nodes.length - 1])) {
      kept.push(nodes[i - 1]);
      anchor = i - 1;
    }
  }
  kept.push(nodes[nodes.length - 1]);
  const nodeIds = kept.map((node) => node.id);
  const edges = [];
  for (let i = 0; i < kept.length - 1; i += 1) {
    const from = kept[i];
    const to = kept[i + 1];
    const original = path.edges[i];
    if (from.floorId !== to.floorId) {
      const vertical = path.edges.find((edge, idx) => path.nodeIds[idx] === from.id && path.nodeIds[idx + 1] === to.id);
      edges.push(vertical || original);
      continue;
    }
    edges.push({
      from: from.id,
      to: to.id,
      kind: "walk",
      meters: Math.max(0.5, Math.hypot(to.x - from.x, to.y - from.y)),
    });
  }
  return summarizePath(index, nodeIds, edges, path.cost);
}

function segmentStaysClear(index, from, to, start, end) {
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  const steps = Math.max(2, Math.ceil(dist / 0.7));
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const x = from.x + (to.x - from.x) * t;
    const y = from.y + (to.y - from.y) * t;
    if (!pointWalkable(index, from.floorId, x, y, start, end)) return false;
  }
  return true;
}

function pointWalkable(index, floorId, x, y, start, end) {
  let inCorridor = false;
  let inEndpoint = false;
  for (const unit of index.venue.units || []) {
    if (unit.floorId !== floorId || !unit.rings) continue;
    if (!pointInUnit(unit, x, y)) continue;
    if (unit.walkable && WALK_CATS.has(unit.category)) inCorridor = true;
    if ((unit.id === start.unitId || unit.id === end.unitId) && unit.category === "room") inEndpoint = true;
    if (unit.category === "room" && unit.id !== start.unitId && unit.id !== end.unitId) return false;
  }
  return inCorridor || inEndpoint;
}

function pointInUnit(unit, x, y) {
  return (unit.rings || []).some((ring) => pointInRing(ring.exterior, x, y) && !(ring.holes || []).some((hole) => pointInRing(hole, x, y)));
}

function pointInRing(ring, x, y) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersects = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 0.0) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

const WALK_CATS = new Set(["walkway", "lobby", "elevator", "stairs", "escalator", "ramp", "parking", "road", "steps"]);

function kindName(kind) {
  return { lift: "升降機", escalator: "扶手電梯", stairs: "樓梯", ramp: "斜道" }[kind] || kind;
}

export function nearestNode(index, floorId, x, y) {
  let best = null;
  let bestD = Infinity;
  for (const node of index.nodes.values()) {
    if (node.floorId !== floorId) continue;
    const d = Math.hypot(node.x - x, node.y - y);
    if (d < bestD) {
      bestD = d;
      best = node;
    }
  }
  return best;
}

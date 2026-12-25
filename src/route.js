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
  if (edge.kind === "escalator") return mode === "stairs-ok" ? 10 + meters * 0.4 : 9 + meters * 0.35;
  if (edge.kind === "lift") return mode === "stairs-ok" ? 16 + meters * 0.3 : 14 + meters * 0.25;
  if (edge.kind === "stairs") {
    if (mode === "no-stairs") return Infinity;
    if (mode === "stairs-compare") return meters * 1.15;
    return 28 + meters * 2.4;
  }
  return meters;
}

function allowed(edge, closed, mode) {
  if (edge.connectorId && closed.has(edge.connectorId)) return false;
  if (edge.kind === "stairs" && mode === "no-stairs") return false;
  return Number.isFinite(edgeCost(edge, mode));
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
      const next = cost + edgeCost(edge, mode) + floorPenalty;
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

function clearlyShorterOneFloor(stairsPath, preferred) {
  if (!stairsPath || !preferred) return false;
  if (stairsPath.floorChanges !== 1) return false;
  const saved = preferred.walkMeters - stairsPath.walkMeters;
  return saved >= 25 && stairsPath.walkMeters <= preferred.walkMeters * 0.7;
}

export function planRoute(index, startId, endId, closedIds = [], labels = {}) {
  const closed = new Set(closedIds);
  const preferred = dijkstra(index, startId, endId, closed, "no-stairs");
  const stairsCompare = dijkstra(index, startId, endId, closed, "stairs-compare");
  const fallback = dijkstra(index, startId, endId, closed, "stairs-ok");

  let chosen = null;
  let reason = "";
  if (preferred && clearlyShorterOneFloor(stairsCompare, preferred)) {
    chosen = stairsCompare;
    reason = "只上一層，而且樓梯明顯較近，所以這段改行樓梯。";
  } else if (preferred) {
    chosen = preferred;
    reason = "優先使用扶手電梯或升降機。樓梯只在它們不可用，或只上一層且明顯較近時才使用。";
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
    let meters = 0;
    while (j < edges.length && (edges[j].kind === "walk" || edges[j].kind === "driveway")) {
      meters += edges[j].meters;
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
    steps.push({
      kind: "walk",
      floorId: from.floorId,
      text: `在 ${floorLabel(index, from.floorId)} 沿通道步行約 ${Math.max(1, Math.round(meters))} 米，前往 ${destName}。${viaDrive ? "這段經過停車場行車通道，請靠行人位置走。" : ""}`,
      nodeIds: nodeIds.slice(i, j + 1),
      meters: Math.round(meters),
    });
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

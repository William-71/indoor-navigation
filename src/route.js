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
  attachDoorways(index, startId, endId);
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
  if (chosen) {
    const mode = preferred ? "no-stairs" : "stairs-ok";
    chosen = preferShorterArrival(index, startId, endId, closed, chosen, mode);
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
  chosen = repairClips(index, chosen, startId, endId);
  // Detour points can leave a short hook past the doorway. Smooth again only along clear corridor lines.
  chosen = smoothPath(index, chosen);
  const steps = describeSteps(index, chosen, labels);
  const startFloor = index.nodes.get(startId)?.floorId;
  const endFloor = index.nodes.get(endId)?.floorId;
  const ordinal = (floorId) => index.floors.get(floorId)?.ordinal ?? FLOOR_ORDINAL[floorId] ?? 0;
  const span = Math.abs(ordinal(endFloor) - ordinal(startFloor));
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
  return floor ? floor.labelZh || floorId : floorId;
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
    const startHint = i === 0 ? { nodeId: nodeIds[0], label: labels.start } : null;
    steps.push(...walkTurnSteps(index, walkNodes, edges.slice(i, j), destName, viaDrive, startHint));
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
      : /號舖/.test(endName)
        ? `到達 ${endName}。目的地是這一層的這個單位，不是其他樓層的相同編號。`
        : `到達 ${endName}。目的地是這一層的這個位置。`,
    nodeIds: [end.id],
  });
  return steps;
}

function walkTurnSteps(index, nodes, edges, destName, viaDrive, startHint = null) {
  const turns = findTurns(index, nodes);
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
    const place = openingTurnPlace(index, nodes, turn.index, startHint, t === 0);
    const lead = t === 0 ? `在 ${floorLabel(index, nodes[0].floorId)} ` : "";
    const previous = t > 0 ? turns[t - 1] : null;
    const repeated = previous && previous.place === place && previous.word === turn.word;
    steps.push({
      kind: "walk",
      floorId: nodes[0].floorId,
      text: `${lead}沿通道直行約 ${Math.max(1, Math.round(meters))} 米，${repeated ? "再到" : "在"}${place}${turn.word}。${t === 0 ? driveNote : ""}`,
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

function findTurns(index, nodes) {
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
    let degrees = (delta * 180) / Math.PI;
    // A visible corridor corner is often well under 45 degrees after the path is smoothed.
    // 28 degrees catches a short corner. A gentler bend still counts when the corridor
    // keeps the new direction for several metres, such as the bend toward 扶手電梯 E13.
    const beforeMeters = pathMetersBetween(nodes, 0, i);
    const afterMeters = pathMetersBetween(nodes, i, nodes.length - 1);
    const corridorBend = Math.abs(degrees) >= 15 && beforeMeters >= 8 && afterMeters >= 8;
    const incoming = Math.hypot(nodes[i].x - nodes[i - 1].x, nodes[i].y - nodes[i - 1].y);
    const outgoing = Math.hypot(nodes[i + 1].x - nodes[i].x, nodes[i + 1].y - nodes[i].y);
    const immediateBefore = heading(nodes[i - 1], nodes[i]);
    const immediateAfter = heading(nodes[i], nodes[i + 1]);
    let immediate = 0;
    if (immediateBefore != null && immediateAfter != null && incoming >= 1.2 && outgoing >= 1.2) {
      immediate = immediateAfter - immediateBefore;
      while (immediate > Math.PI) immediate -= Math.PI * 2;
      while (immediate < -Math.PI) immediate += Math.PI * 2;
      immediate = (immediate * 180) / Math.PI;
    }
    // A short hook, such as leaving 升降機 L45 or turning into 升降機 L7, can look
    // gentle when the heading is measured 3.5 m away and the next corner is already close.
    const shortCorner = Math.abs(immediate) >= 35;
    const signsDiffer = Math.sign(immediate) !== 0 && Math.sign(degrees) !== 0 && Math.sign(immediate) !== Math.sign(degrees);
    if (signsDiffer && Math.abs(immediate) >= 35) degrees = immediate;
    if (Math.abs(degrees) < 28 && !corridorBend && !shortCorner) continue;
    if (shortCorner && Math.abs(immediate) > Math.abs(degrees)) degrees = immediate;
    const word = Math.abs(degrees) >= 150 ? "向後轉" : degrees > 0 ? "左轉" : "右轉";
    const place = turnPlace(index, nodes[i]);
    const previous = turns[turns.length - 1];
    const gap = previous ? pathMetersBetween(nodes, previous.index, i) : Infinity;
    if (previous && gap < 8) {
      const reversed = Math.sign(degrees) !== 0 && Math.sign(previous.degrees) !== 0 && Math.sign(degrees) !== Math.sign(previous.degrees);
      // A doorway hook can reverse within a couple of metres, as at 地下 洗手間(男性) 2.
      if (reversed && gap >= 1.2 && Math.abs(degrees) >= 40) {
        turns.push({ index: i, word, degrees, place });
        continue;
      }
      // Several gentle samples along one curve are a single turn, even when the shop beside them changes.
      // A later corner after a straight stretch stays separate, such as 26號舖 before the restroom.
      if (!reversed && Math.abs(previous.degrees) < 40 && curveContinues(nodes, previous.index, i)) {
        if (Math.abs(degrees) >= Math.abs(previous.degrees)) turns[turns.length - 1] = { index: i, word, degrees, place };
        continue;
      }
      if (gap < 6) {
        const separated = gap >= 2.4;
        const landmarkChanged = place !== previous.place;
        const bothSharp = Math.abs(degrees) >= 40 && Math.abs(previous.degrees) >= 40;
        // Keep a later sharp corner only when the shop beside it changes.
        if (separated && landmarkChanged && bothSharp) {
          turns.push({ index: i, word, degrees, place });
          continue;
        }
        if (Math.abs(degrees) > Math.abs(previous.degrees)) turns[turns.length - 1] = { index: i, word, degrees, place };
        continue;
      }
    }
    turns.push({ index: i, word, degrees, place });
  }
  return collapseJogTurns(index, nodes, collapseCurveTurns(nodes, turns));
}

function collapseJogTurns(index, nodes, turns) {
  const kept = [];
  let i = 0;
  while (i < turns.length) {
    let j = i;
    while (j + 1 < turns.length && pathMetersBetween(nodes, turns[j].index, turns[j + 1].index) <= 8) j += 1;
    if (j === i) {
      kept.push(turns[i]);
      i += 1;
      continue;
    }
    const cluster = turns.slice(i, j + 1);
    const reversed = cluster.some((turn, idx) => idx > 0 && Math.sign(turn.degrees) !== 0 && Math.sign(cluster[idx - 1].degrees) !== 0 && Math.sign(turn.degrees) !== Math.sign(cluster[idx - 1].degrees));
    const samePlace = cluster.every((turn) => turn.place === cluster[0].place);
    const span = pathMetersBetween(nodes, cluster[0].index, cluster[cluster.length - 1].index);
    const sharpTurns = cluster.filter((turn) => Math.abs(turn.degrees) >= 40).length;
    // A short cluster at different shops can still be two real corners. Collapse it
    // when the route reverses within a few metres, or when the same shop is named twice.
    if (!reversed && !samePlace) {
      kept.push(...cluster);
      i = j + 1;
      continue;
    }
    // Leaving a lift can turn onto a short link and then turn again onto the corridor.
    // Those corners are several metres apart, so the walker still needs both turns.
    // A left-then-right jog beside the same shops stays within a few metres and still collapses.
    if (reversed && span > 6 && sharpTurns >= 2) {
      kept.push(...cluster);
      i = j + 1;
      continue;
    }
    const first = cluster[0];
    const last = cluster[cluster.length - 1];
    const beforeNode = lookAlong(nodes, first.index, -1, 8) || nodes[0];
    const afterNode = lookAlong(nodes, last.index, 1, 8) || nodes[nodes.length - 1];
    const before = heading(beforeNode, nodes[first.index]);
    const after = heading(nodes[last.index], afterNode);
    let net = 0;
    if (before != null && after != null) {
      net = after - before;
      while (net > Math.PI) net -= Math.PI * 2;
      while (net < -Math.PI) net += Math.PI * 2;
      net = (net * 180) / Math.PI;
    }
    // Turning back the way you came is a real double-back. A left then a right that
    // leaves the walker on nearly the same corridor is a jog, not two turns.
    if (Math.abs(net) >= 135) {
      kept.push(...cluster);
      i = j + 1;
      continue;
    }
    const beforeMeters = pathMetersBetween(nodes, 0, first.index);
    const afterMeters = pathMetersBetween(nodes, last.index, nodes.length - 1);
    // A lift a few metres past the jog still needs the turn that leaves the corridor.
    const corridorBend = Math.abs(net) >= 18 && beforeMeters >= 8 && afterMeters >= 4;
    if (Math.abs(net) >= 28 || corridorBend) {
      const word = Math.abs(net) >= 150 ? "向後轉" : net > 0 ? "左轉" : "右轉";
      kept.push({ index: last.index, word, degrees: net, place: turnPlace(index, nodes[last.index]) });
    }
    i = j + 1;
  }
  return kept;
}

function collapseCurveTurns(nodes, turns) {
  const kept = [];
  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i];
    const next = turns[i + 1];
    if (
      next &&
      Math.abs(turn.degrees) < 32 &&
      Math.sign(turn.degrees) === Math.sign(next.degrees) &&
      pathMetersBetween(nodes, turn.index, next.index) <= 16 &&
      curveContinues(nodes, turn.index, next.index)
    ) {
      // A gentle sample is the start of the same curve, not a second corner.
      continue;
    }
    kept.push(turn);
  }
  return kept;
}

function curveContinues(nodes, from, to) {
  if (to <= from) return false;
  const start = heading(nodes[from], nodes[from + 1] || nodes[to]);
  const end = heading(nodes[to - 1] || nodes[from], nodes[to]);
  if (start == null || end == null) return false;
  let delta = end - start;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;
  // A straight stretch between two corners keeps its heading. A curve keeps turning.
  return Math.abs((delta * 180) / Math.PI) >= 18;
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

function usableLandmark(label) {
  const text = String(label || "").trim();
  if (!text || /號舖/.test(text)) return "";
  if (/^(?:room|unit)\b/i.test(text) || /(?:^|\s)Room\s*\d/i.test(text)) return "";
  if (/^(中空|Stair|單位|corridor|shop|store)$/i.test(text)) return "";
  return text;
}

function openingTurnPlace(index, nodes, turnIndex, startHint, firstTurn) {
  // The first corner after leaving the start can sit nearer a neighbouring escalator.
  // If the walker is still beside the start they named, the step should say that start.
  if (firstTurn && startHint?.nodeId && nodes[0]?.id === startHint.nodeId) {
    const besideStart = startTurnPlace(index, nodes[turnIndex], startHint);
    if (besideStart) return besideStart;
  }
  return turnPlace(index, nodes[turnIndex]);
}

function startTurnPlace(index, node, startHint) {
  const name = usableLandmark(startHint.label);
  if (!name) return "";
  const startNode = index.nodes.get(startHint.nodeId);
  if (!startNode || startNode.floorId !== node.floorId) return "";
  let dist = Math.hypot(node.x - startNode.x, node.y - startNode.y);
  const place = (index.venue.places || []).find((item) => item.nodeId === startHint.nodeId || item.label === startHint.label);
  if (place && place.floorId === node.floorId) {
    const unit = place.unitId ? (index.venue.units || []).find((item) => item.id === place.unitId) : null;
    if (unit) dist = Math.min(dist, distanceToUnit(unit, node.x, node.y));
    else {
      const x = Number.isFinite(place.x) ? place.x : startNode.x;
      const y = Number.isFinite(place.y) ? place.y : startNode.y;
      if (Number.isFinite(x) && Number.isFinite(y)) dist = Math.min(dist, Math.hypot(node.x - x, node.y - y));
    }
  }
  return dist <= 6 ? `${name}對出` : "";
}

function turnPlace(index, node) {
  let best = null;
  const consider = (dist, label) => {
    const name = usableLandmark(label);
    if (!name || dist > 6) return;
    if (!best || dist < best.dist) best = { dist, label: name };
  };
  for (const place of index.venue.places || []) {
    if (place.floorId !== node.floorId) continue;
    if (!["amenity", "connector", "shop", "office", "classroom", "parking-bay", "landmark", "pickup"].includes(place.kind)) continue;
    if (place.kind === "shop" && (place.unitNumber || /號舖/.test(place.label || ""))) continue;
    const unit = place.unitId ? (index.venue.units || []).find((item) => item.id === place.unitId) : null;
    let dist = Infinity;
    if (unit) dist = distanceToUnit(unit, node.x, node.y);
    else {
      const placeNode = index.nodes.get(place.nodeId);
      const x = Number.isFinite(place.x) ? place.x : placeNode?.x;
      const y = Number.isFinite(place.y) ? place.y : placeNode?.y;
      if (Number.isFinite(x) && Number.isFinite(y)) dist = Math.hypot(node.x - x, node.y - y);
    }
    consider(dist, place.spokenLabel || place.label);
  }
  if (best) return `${best.label}對出`;
  const corridor = node.label && !/號舖/.test(node.label) ? node.label : `${floorLabel(index, node.floorId)}通道`;
  return `${corridor}轉角`;
}

function attachDoorways(index, startId, endId) {
  const start = index.nodes.get(startId);
  const end = index.nodes.get(endId);
  if (!start || !end) return;
  linkRoomDoor(index, start, start, end);
  if (endId !== startId) linkRoomDoor(index, end, start, end);
}

function linkRoomDoor(index, room, start, end) {
  if (!room || !ROOM_CATS.has(room.category)) return;
  if (!index.adj.has(room.id)) index.adj.set(room.id, []);
  const linked = new Set((index.adj.get(room.id) || []).map((edge) => edge.to));
  let nearest = Infinity;
  for (const edge of index.adj.get(room.id) || []) {
    const other = index.nodes.get(edge.to);
    if (!other || other.floorId !== room.floorId || ROOM_CATS.has(other.category)) continue;
    nearest = Math.min(nearest, Math.hypot(other.x - room.x, other.y - room.y));
  }
  const doorCats = new Set(["walkway", "lobby", "parking"]);
  for (const node of index.nodes.values()) {
    if (node.id === room.id || node.floorId !== room.floorId) continue;
    if (!doorCats.has(node.category) || String(node.id).startsWith("n-bay-")) continue;
    const meters = Math.hypot(node.x - room.x, node.y - room.y);
    // Only open a closer doorway. A long link would skip the corridor the shop already uses.
    if (meters < 0.8 || meters > 6 || meters + 0.4 >= nearest) continue;
    if (linked.has(node.id)) continue;
    if (!segmentStaysClear(index, node, room, start, end)) continue;
    const forward = { from: room.id, to: node.id, kind: "walk", meters: Math.max(0.5, meters) };
    index.adj.get(room.id).push(forward);
    if (!index.adj.has(node.id)) index.adj.set(node.id, []);
    index.adj.get(node.id).push({ from: node.id, to: room.id, kind: "walk", meters: forward.meters });
    linked.add(node.id);
  }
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

function preferShorterArrival(index, startId, endId, closed, chosen, mode) {
  const end = index.nodes.get(endId);
  const lastChange = lastFloorChange(index, chosen);
  if (!end || !lastChange || lastChange.toFloorId !== end.floorId) return chosen;
  if (floorWalkMeters(index, chosen, lastChange.index + 1) <= 22) return chosen;

  const currentLanding = index.nodes.get(chosen.nodeIds[lastChange.index + 1]);
  const currentGap = currentLanding ? Math.hypot(currentLanding.x - end.x, currentLanding.y - end.y) : Infinity;
  const allowStairs = mode === "stairs-ok";
  const candidates = [];
  for (const connector of index.connectors.values()) {
    if (closed.has(connector.id)) continue;
    if (connector.kind === "stairs" ? !allowStairs : connector.kind !== "lift" && connector.kind !== "escalator") continue;
    if (!connector.floors?.includes(lastChange.fromFloorId) || !connector.floors?.includes(lastChange.toFloorId)) continue;
    const landing = nearestConnectorNode(index, connector, lastChange.toFloorId);
    if (!landing) continue;
    const gap = Math.hypot(landing.x - end.x, landing.y - end.y);
    if (gap + 1 >= currentGap) continue;
    candidates.push({ connector, gap });
  }
  candidates.sort((a, b) => a.gap - b.gap);

  let best = chosen;
  let bestMeters = smoothPath(index, chosen).walkMeters;
  for (const candidate of candidates.slice(0, 6)) {
    const alt = routeViaConnector(index, startId, endId, closed, mode, candidate.connector, lastChange.fromFloorId, lastChange.toFloorId);
    if (!alt || alt.floorChanges > chosen.floorChanges) continue;
    const meters = smoothPath(index, alt).walkMeters;
    if (meters + 0.5 < bestMeters) {
      best = alt;
      bestMeters = meters;
    }
  }
  return best;
}

function lastFloorChange(index, path) {
  let found = null;
  for (let i = 0; i < path.edges.length; i += 1) {
    const from = index.nodes.get(path.nodeIds[i]);
    const to = index.nodes.get(path.nodeIds[i + 1]);
    if (from && to && from.floorId !== to.floorId) {
      found = { index: i, fromFloorId: from.floorId, toFloorId: to.floorId };
    }
  }
  return found;
}

function floorWalkMeters(index, path, fromIndex) {
  let meters = 0;
  for (let i = fromIndex; i < path.edges.length; i += 1) {
    const edge = path.edges[i];
    const from = index.nodes.get(path.nodeIds[i]);
    const to = index.nodes.get(path.nodeIds[i + 1]);
    if (!from || !to || from.floorId !== to.floorId) break;
    if (edge.kind === "walk" || edge.kind === "driveway" || edge.kind === "ramp") meters += edge.meters;
  }
  return meters;
}

function nearestConnectorNode(index, connector, floorId) {
  let best = null;
  for (const node of index.nodes.values()) {
    if (node.floorId !== floorId || !connector.unitIds?.includes(node.unitId)) continue;
    best = node;
    break;
  }
  return best;
}

function routeViaConnector(index, startId, endId, closed, mode, connector, fromFloorId, toFloorId) {
  let best = null;
  for (const from of connectorNodes(index, connector, fromFloorId)) {
    for (const to of connectorNodes(index, connector, toFloorId)) {
      const ride = (index.adj.get(from.id) || []).find((edge) => edge.to === to.id && edge.connectorId === connector.id);
      if (!ride) continue;
      const head = startId === from.id ? emptyPath(from) : dijkstra(index, startId, from.id, closed, mode);
      const tail = to.id === endId ? emptyPath(to) : dijkstra(index, to.id, endId, closed, mode);
      if (!head || !tail) continue;
      if (head.floors[head.floors.length - 1] !== fromFloorId) continue;
      if (tail.floors.some((floorId) => floorId !== toFloorId)) continue;
      const nodeIds = [...head.nodeIds, ...tail.nodeIds];
      const edges = [...head.edges, ride, ...tail.edges];
      const joined = summarizePath(index, nodeIds, edges, (head.cost || 0) + (tail.cost || 0));
      if (!best || joined.cost < best.cost) best = joined;
    }
  }
  return best;
}

function connectorNodes(index, connector, floorId) {
  const found = [];
  for (const node of index.nodes.values()) {
    if (node.floorId === floorId && connector.unitIds?.includes(node.unitId)) found.push(node);
  }
  return found;
}

function emptyPath(node) {
  return { nodeIds: [node.id], edges: [], cost: 0, walkMeters: 0, vertical: [], floors: [node.floorId], floorChanges: 0 };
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

function repairClips(index, path, startId, endId) {
  const start = index.nodes.get(startId);
  const end = index.nodes.get(endId);
  if (!start || !end) return path;
  const rawNodes = path.nodeIds.map((id) => index.nodes.get(id));
  let nodes = [rawNodes[0]];
  for (let i = 1; i < rawNodes.length - 1; i += 1) {
    const node = rawNodes[i];
    if (!node) continue;
    if (pointWalkable(index, node.floorId, node.x, node.y, start, end)) {
      nodes.push(node);
      continue;
    }
    const snapped = snapToWalkable(index, node, start, end);
    const prev = nodes[nodes.length - 1];
    const next = rawNodes[i + 1];
    const sameFloor = prev && next && prev.floorId === node.floorId && next.floorId === node.floorId;
    if (
      snapped &&
      sameFloor &&
      segmentStaysClear(index, prev, snapped, start, end) &&
      segmentStaysClear(index, snapped, next, start, end)
    ) {
      nodes.push(snapped);
    }
    // A graph point inside a shop is dropped when moving it would leave the corridor.
  }
  nodes.push(rawNodes[rawNodes.length - 1]);
  for (let pass = 0; pass < 6; pass += 1) {
    const next = [nodes[0]];
    let changed = false;
    for (let i = 0; i < nodes.length - 1; i += 1) {
      const from = nodes[i];
      const to = nodes[i + 1];
      if (!from || !to || from.floorId !== to.floorId || segmentStaysClear(index, from, to, start, end)) {
        next.push(to);
        continue;
      }
      const detour = clearDetour(index, from, to, start, end);
      const around = detour.length ? detour : gridDetour(index, from, to, start, end);
      if (!around.length) {
        next.push(to);
        continue;
      }
      next.push(...around, to);
      changed = true;
      continue;
    }
    nodes = next;
    if (!changed) break;
  }
  const nodeIds = nodes.map((node) => node.id);
  const edges = [];
  for (let i = 0; i < nodes.length - 1; i += 1) {
    const from = nodes[i];
    const to = nodes[i + 1];
    if (from.floorId !== to.floorId) {
      const vertical = path.edges.find((edge) => edge.connectorId && index.nodes.get(edge.from)?.floorId === from.floorId && index.nodes.get(edge.to)?.floorId === to.floorId)
        || path.edges.find((edge, idx) => path.nodeIds[idx] === from.id && path.nodeIds[idx + 1] === to.id);
      edges.push(vertical || { from: from.id, to: to.id, kind: "lift", meters: 4 });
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

function gridDetour(index, from, to, start, end) {
  if (!pointWalkable(index, from.floorId, from.x, from.y, start, end)) return [];
  if (!pointWalkable(index, from.floorId, to.x, to.y, start, end)) return [];
  const step = 0.5;
  const pad = 12;
  const minX = Math.min(from.x, to.x) - pad;
  const minY = Math.min(from.y, to.y) - pad;
  const maxX = Math.max(from.x, to.x) + pad;
  const maxY = Math.max(from.y, to.y) + pad;
  const cols = Math.ceil((maxX - minX) / step) + 1;
  const rows = Math.ceil((maxY - minY) / step) + 1;
  const cellKey = (col, row) => row * cols + col;
  const cellPos = (col, row) => ({ x: minX + col * step, y: minY + row * step, floorId: from.floorId });
  const nearestCell = (point) => {
    let best = null;
    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < cols; col += 1) {
        const pos = cellPos(col, row);
        if (!pointWalkable(index, from.floorId, pos.x, pos.y, start, end)) continue;
        const dist = Math.hypot(pos.x - point.x, pos.y - point.y);
        if (!best || dist < best.dist) best = { col, row, dist };
      }
    }
    return best && best.dist <= 1.2 ? best : null;
  };
  const origin = nearestCell(from);
  const goal = nearestCell(to);
  if (!origin || !goal) return [];
  const prev = new Map([[cellKey(origin.col, origin.row), null]]);
  const queue = [[origin.col, origin.row]];
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  let reached = false;
  while (queue.length) {
    const [col, row] = queue.shift();
    if (col === goal.col && row === goal.row) {
      reached = true;
      break;
    }
    const current = cellPos(col, row);
    for (const [dCol, dRow] of dirs) {
      const nextCol = col + dCol;
      const nextRow = row + dRow;
      if (nextCol < 0 || nextRow < 0 || nextCol >= cols || nextRow >= rows) continue;
      const key = cellKey(nextCol, nextRow);
      if (prev.has(key)) continue;
      const next = cellPos(nextCol, nextRow);
      if (!pointWalkable(index, from.floorId, next.x, next.y, start, end)) continue;
      if (!segmentStaysClear(index, current, next, start, end)) continue;
      prev.set(key, cellKey(col, row));
      queue.push([nextCol, nextRow]);
    }
  }
  if (!reached) return [];
  const grid = [];
  let cursor = cellKey(goal.col, goal.row);
  while (cursor != null) {
    const row = Math.floor(cursor / cols);
    const col = cursor % cols;
    grid.push(cellPos(col, row));
    cursor = prev.get(cursor);
  }
  grid.reverse();
  const raw = [from, ...grid, to];
  const kept = [raw[0]];
  let anchor = 0;
  for (let i = 2; i < raw.length; i += 1) {
    if (!segmentStaysClear(index, raw[anchor], raw[i], start, end)) {
      kept.push(raw[i - 1]);
      anchor = i - 1;
    }
  }
  kept.push(raw[raw.length - 1]);
  return kept.slice(1, -1).map((point) => cornerNode(index, from, point.x, point.y));
}

function clearDetour(index, from, to, start, end) {
  const points = [{ id: from.id, node: from }, { id: to.id, node: to }];
  const seen = new Set([from.id, to.id]);
  const add = (node) => {
    if (!node || seen.has(node.id)) return;
    if (!pointWalkable(index, from.floorId, node.x, node.y, start, end)) return;
    seen.add(node.id);
    points.push({ id: node.id, node });
  };
  for (const node of index.nodes.values()) {
    if (node.floorId !== from.floorId || ROOM_CATS.has(node.category)) continue;
    if (distanceToSegment(node.x, node.y, from.x, from.y, to.x, to.y) > 8) continue;
    add(node);
  }
  for (const unit of clippedRooms(index, from, to, start, end)) {
    for (const ring of unit.rings || []) {
      const exterior = ring.exterior || [];
      if (exterior.length < 3) continue;
      const cx = exterior.reduce((sum, point) => sum + point[0], 0) / exterior.length;
      const cy = exterior.reduce((sum, point) => sum + point[1], 0) / exterior.length;
      for (let i = 0; i < exterior.length; i += 1) {
        const a = exterior[i];
        const b = exterior[(i + 1) % exterior.length];
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const steps = Math.max(1, Math.ceil(length / 0.8));
        for (let step = 0; step <= steps; step += 1) {
          const t = step / steps;
          const x = a[0] + (b[0] - a[0]) * t;
          const y = a[1] + (b[1] - a[1]) * t;
          const dx = x - cx;
          const dy = y - cy;
          const span = Math.hypot(dx, dy) || 1;
          for (const dist of [0.75, 1.25]) {
            const px = x + (dx / span) * dist;
            const py = y + (dy / span) * dist;
            if (distanceToSegment(px, py, from.x, from.y, to.x, to.y) > 6) continue;
            add(cornerNode(index, from, px, py));
          }
        }
      }
    }
  }
  const found = shortestClear(index, points, from, to, start, end);
  return found.slice(1, -1);
}

function clippedRooms(index, from, to, start, end) {
  const hits = [];
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  const steps = Math.max(2, Math.ceil(dist / 0.25));
  for (const unit of index.venue.units || []) {
    if (unit.floorId !== from.floorId || !ROOM_CATS.has(unit.category)) continue;
    if (unit.id === start.unitId || unit.id === end.unitId) continue;
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const x = from.x + (to.x - from.x) * t;
      const y = from.y + (to.y - from.y) * t;
      if (pointInUnit(unit, x, y)) {
        hits.push(unit);
        break;
      }
    }
  }
  return hits;
}

function cornerNode(index, sample, x, y) {
  const id = `n-clear-${sample.floorId}-${x.toFixed(2)}-${y.toFixed(2)}`;
  const existing = index.nodes.get(id);
  if (existing) return existing;
  const node = {
    id,
    floorId: sample.floorId,
    x,
    y,
    z: sample.z,
    label: sample.label && !/號舖/.test(sample.label) ? sample.label : "通道",
    category: "walkway",
    unitId: "",
  };
  index.nodes.set(id, node);
  index.venue.nodes.push(node);
  return node;
}

function shortestClear(index, points, from, to, start, end) {
  const dist = new Map([[from.id, 0]]);
  const prev = new Map();
  const left = new Set(points.map((point) => point.id));
  while (left.size) {
    let best = null;
    for (const id of left) {
      if (!dist.has(id)) continue;
      if (!best || dist.get(id) < dist.get(best)) best = id;
    }
    if (!best) break;
    left.delete(best);
    if (best === to.id) break;
    const current = points.find((point) => point.id === best).node;
    for (const point of points) {
      if (point.id === best || (!left.has(point.id) && point.id !== to.id)) continue;
      if (!segmentStaysClear(index, current, point.node, start, end)) continue;
      const next = dist.get(best) + Math.hypot(point.node.x - current.x, point.node.y - current.y);
      if (next < (dist.get(point.id) ?? Infinity)) {
        dist.set(point.id, next);
        prev.set(point.id, best);
      }
    }
  }
  if (!dist.has(to.id)) return [];
  const ids = [to.id];
  let cursor = to.id;
  while (cursor !== from.id) {
    cursor = prev.get(cursor);
    if (!cursor) return [];
    ids.push(cursor);
  }
  ids.reverse();
  return ids.map((id) => index.nodes.get(id));
}

function snapToWalkable(index, node, start, end) {
  let fallback = null;
  for (let radius = 0.2; radius <= 6; radius += 0.2) {
    for (let step = 0; step < 36; step += 1) {
      const angle = (step * Math.PI) / 18;
      const x = node.x + Math.cos(angle) * radius;
      const y = node.y + Math.sin(angle) * radius;
      if (!pointWalkable(index, node.floorId, x, y, start, end)) continue;
      if (inOpenCorridor(index, node.floorId, x, y)) return cornerNode(index, node, x, y);
      if (!fallback) fallback = { x, y };
    }
  }
  return fallback ? cornerNode(index, node, fallback.x, fallback.y) : null;
}

function inOpenCorridor(index, floorId, x, y) {
  for (const item of floorUnits(index, floorId)) {
    const unit = item.unit;
    if (x < item.minX || x > item.maxX || y < item.minY || y > item.maxY) continue;
    if (!pointInUnit(unit, x, y)) continue;
    if (unit.walkable && (unit.category === "walkway" || unit.category === "lobby" || unit.category === "parking")) return true;
  }
  return false;
}

function segmentStaysClear(index, from, to, start, end) {
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  // A 0.7 m sample can miss a shop corner that the drawn line still clips.
  const steps = Math.max(2, Math.ceil(dist / 0.25));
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
  for (const item of floorUnits(index, floorId)) {
    const unit = item.unit;
    if (x < item.minX || x > item.maxX || y < item.minY || y > item.maxY) continue;
    if (!pointInUnit(unit, x, y)) continue;
    if (unit.walkable && WALK_CATS.has(unit.category)) inCorridor = true;
    const endpoint = unit.id === start.unitId || unit.id === end.unitId;
    if (endpoint && ROOM_CATS.has(unit.category)) inEndpoint = true;
    if (ROOM_CATS.has(unit.category) && !endpoint) return false;
  }
  return inCorridor || inEndpoint;
}

function floorUnits(index, floorId) {
  if (!index.unitsByFloor) index.unitsByFloor = new Map();
  if (!index.unitsByFloor.has(floorId)) {
    const items = [];
    for (const unit of index.venue.units || []) {
      if (unit.floorId !== floorId || !unit.rings) continue;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const ring of unit.rings) {
        for (const point of ring.exterior || []) {
          minX = Math.min(minX, point[0]);
          minY = Math.min(minY, point[1]);
          maxX = Math.max(maxX, point[0]);
          maxY = Math.max(maxY, point[1]);
        }
      }
      items.push({ unit, minX, minY, maxX, maxY });
    }
    index.unitsByFloor.set(floorId, items);
  }
  return index.unitsByFloor.get(floorId);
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

const WALK_CATS = new Set(["walkway", "lobby", "elevator", "lift", "stairs", "escalator", "ramp", "parking", "road", "steps"]);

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

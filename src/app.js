import { foldName, groupRestroomChoices, prepareVenueLabels, publicPlaceNote, readablePlaceLabel, understand } from "./parse.js";
import { snapToVenue, venueCenter } from "./locate.js";
import { buildIndex, nearestNode, planRoute } from "./route.js";
import { createMap, nearbyEscalatorName, renderStack } from "./map.js";
import { buildVenueFromFeatures, fetchIndoorFeatures } from "./live-venue.js";
import { usesCompactFloorBar } from "./floors.js";

function focusAskNodes(result) {
  if (!map) return;
  const ids = [];
  if (state.start?.nodeId) ids.push(state.start.nodeId);
  if (state.dest?.nodeId) ids.push(state.dest.nodeId);
  for (const place of result?.clarify?.candidates || []) {
    if (place.nodeId) ids.push(place.nodeId);
  }
  const choices = (result?.clarify?.candidates || [])
    .filter((place) => place.nodeId)
    .map((place) => ({ nodeId: place.nodeId, label: shownName(place) }));
  map.setFocusNodes(ids, choices);
}

const EXAMPLES = [
  "我在1樓嬰兒護理室附近，去1樓 升降機 L1",
  "我在地下上落客貨處附近，去1樓 嬰兒護理室",
  "去洗手間",
  "去升降機",
];

const state = {
  venue: null,
  catalog: null,
  index: null,
  floorId: "G",
  outdoor: null,
  start: null,
  dest: null,
  closed: new Set(),
  route: null,
  clickMode: null,
  pending: null,
  pendingSnap: null,
  loadedName: "",
};

const els = {
  banner: document.getElementById("data-banner"),
  input: document.getElementById("trip-input"),
  plan: document.getElementById("plan-btn"),
  locate: document.getElementById("locate-btn"),
  geo: document.getElementById("geo-btn"),
  demoGeo: document.getElementById("demo-geo-btn"),
  geoStatus: document.getElementById("geo-status"),
  floorAsk: document.getElementById("floor-ask"),
  examples: document.getElementById("examples"),
  startFloor: document.getElementById("start-floor"),
  positionStatus: document.getElementById("position-status"),
  clickStart: document.getElementById("click-start"),
  clickDest: document.getElementById("click-dest"),
  understand: document.getElementById("understand"),
  choices: document.getElementById("choices"),
  closures: document.getElementById("closures"),
  closureFilter: document.getElementById("closure-filter"),
  floorChange: document.getElementById("floor-change"),
  floors: document.getElementById("floors"),
  floorCompact: document.getElementById("floor-compact"),
  floorPick: document.getElementById("floor-pick"),
  floorPrev: document.getElementById("floor-prev"),
  floorNext: document.getElementById("floor-next"),
  mapMode: document.getElementById("map-mode"),
  summary: document.getElementById("route-summary"),
  steps: document.getElementById("steps"),
  stack: document.getElementById("stack"),
  credit: document.getElementById("credit"),
  map: document.getElementById("map"),
  fullFloor: document.getElementById("full-floor-btn"),
  venueInput: document.getElementById("venue-input"),
  venueBtn: document.getElementById("venue-btn"),
  brandVenue: document.getElementById("brand-venue"),
  outdoorNote: document.getElementById("outdoor-note"),
};

function nodeById(id) {
  return state.venue.nodes.find((n) => n.id === id);
}

function floorLabel(id) {
  const floor = state.venue.floors.find((f) => f.id === id);
  return floor ? floor.labelZh || id : id;
}

function setUnderstand(text) {
  els.understand.hidden = !text;
  els.understand.textContent = text || "";
}

function restroomChoiceLabel(place) {
  const label = String(place.label || "");
  const numbered = label.match(/洗手間\([^)]+\)\s*(\d+)\s*$/);
  if (numbered) return numbered[1];
  return label.replace(/^\S+\s+/, "");
}

function shownName(place) {
  if (!place) return "";
  return readablePlaceLabel(state.venue, place) || place.label || "";
}

function choiceButton(place, role, shortLabel = "") {
  const btn = document.createElement("button");
  btn.type = "button";
  const base = place.source === "demo-overlay" ? `${shownName(place)}（示範）` : shownName(place);
  const near = nearbyEscalatorName(state.venue, place);
  const full = near ? `${base}，近${near}` : base;
  btn.textContent = shortLabel || full;
  if (shortLabel) {
    btn.setAttribute("aria-label", full);
    btn.title = full;
  }
  btn.addEventListener("click", () => {
    if (role === "start") state.start = place;
    else state.dest = place;
    els.choices.hidden = true;
    const pendingDest = state.pending?.destText || "";
    const pendingStart = state.pending?.startText || "";
    // The sentence already named the other end. Keep asking for it instead of dropping it.
    if (role === "start" && pendingDest && state.dest?.label !== pendingDest) {
      els.input.value = `我在${shownName(place)}，去${pendingDest}`;
      applyUnderstanding(understand(state.venue, els.input.value));
      // A finished route already shows the destination floor. Do not pull the map back to the start.
      if (!state.route?.ok) showChosenPlace(place);
      return;
    }
    if (role === "dest" && pendingStart && state.start?.label !== pendingStart) {
      els.input.value = `我在${pendingStart}，去${shownName(place)}`;
      applyUnderstanding(understand(state.venue, els.input.value));
      if (!state.route?.ok) showChosenPlace(place);
      return;
    }
    updatePositionStatus();
    if (state.start && state.dest) {
      els.input.value = `我在${shownName(state.start)}，去${shownName(state.dest)}`;
      compute();
      return;
    }
    if (!state.start) {
      els.input.value = `去${shownName(place)}`;
      setUnderstand(`已選擇${shownName(place)}。還需要起點才能計算路線。`);
    } else {
      state.dest = null;
      els.input.value = `我在${shownName(place)}`;
      setUnderstand(`已選擇${shownName(place)}。還需要目的地才能計算路線。`);
    }
    // Put the chosen start or destination on the map. Floor alone does not draw the pin.
    state.route = null;
    renderRoute();
    showChosenPlace(place);
  });
  return btn;
}

function showChoices(resolution, role) {
  if (!resolution || resolution.status !== "ambiguous") {
    els.choices.hidden = true;
    els.choices.innerHTML = "";
    els.choices.classList.remove("grouped");
    return;
  }
  els.choices.hidden = false;
  els.choices.innerHTML = "";
  const candidates = resolution.candidates || [];
  const restrooms = candidates.length > 0 && candidates.every((place) => place.kind === "amenity" && /洗手間/.test(place.label || ""));
  const escalators = candidates.length > 1 && candidates.every((place) => place.kind === "connector" && /^E\d+$/i.test(place.connectorCode || ""));
  const lifts = candidates.length > 1 && candidates.every((place) => place.kind === "connector" && /^L\d+$/i.test(place.connectorCode || ""));
  els.choices.classList.toggle("grouped", restrooms || escalators || lifts);
  if (escalators || lifts) {
    const buttons = document.createElement("div");
    buttons.className = "choice-buttons";
    for (const place of candidates) {
      // The ask map labels each choice with this same name, including a mapped landmark such as 柏景灣扶手電梯.
      buttons.appendChild(choiceButton(place, role, shownName(place)));
    }
    els.choices.appendChild(buttons);
    return;
  }
  if (restrooms) {
    for (const group of groupRestroomChoices(candidates)) {
      const section = document.createElement("section");
      section.className = "choice-group";
      const heading = document.createElement("h3");
      heading.textContent = group.title;
      const buttons = document.createElement("div");
      buttons.className = "choice-buttons";
      for (const place of group.places) buttons.appendChild(choiceButton(place, role, restroomChoiceLabel(place)));
      section.append(heading, buttons);
      els.choices.appendChild(section);
    }
    return;
  }
  for (const place of candidates) els.choices.appendChild(choiceButton(place, role));
}

function floorChoiceNote(floorId) {
  return state.pendingSnap
    ? "定位後請再選樓層確認你在哪一層。地圖樓層只改變畫面。"
    : `正在看${floorLabel(floorId)}。`;
}

function renderCompactFloors() {
  const floors = state.venue.floors;
  const index = Math.max(0, floors.findIndex((floor) => floor.id === state.floorId));
  els.floors.hidden = true;
  els.floors.innerHTML = "";
  if (!els.floorCompact || !els.floorPick) return;
  els.floorCompact.hidden = false;
  if (els.floorPick.options.length !== floors.length || els.floorPick.dataset.venue !== state.venue.venue?.id) {
    els.floorPick.innerHTML = "";
    for (const floor of floors) {
      const opt = document.createElement("option");
      opt.value = floor.id;
      opt.textContent = floor.labelZh;
      els.floorPick.appendChild(opt);
    }
    els.floorPick.dataset.venue = state.venue.venue?.id || "";
  }
  els.floorPick.value = state.floorId;
  if (els.floorPrev) els.floorPrev.disabled = index <= 0;
  if (els.floorNext) els.floorNext.disabled = index >= floors.length - 1;
}

function renderFloors() {
  if (!state.venue) {
    els.floors.innerHTML = "";
    if (els.floorCompact) els.floorCompact.hidden = true;
    return;
  }
  if (usesCompactFloorBar(state.venue.floors.length)) {
    renderCompactFloors();
    return;
  }
  if (els.floorCompact) els.floorCompact.hidden = true;
  els.floors.hidden = false;
  els.floors.innerHTML = "";
  for (const floor of state.venue.floors) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = `${floor.labelZh}`;
    btn.className = floor.id === state.floorId ? "active" : "";
    btn.addEventListener("click", () => showMapFloor(floor.id));
    els.floors.appendChild(btn);
  }
}

function renderClosures() {
  if (!state.venue) {
    els.closures.innerHTML = "";
    return;
  }
  const relevant = state.venue.connectors
    .filter((c) => c.kind === "lift" || c.kind === "escalator" || c.kind === "stairs")
    .filter((c) => c.floors.length >= 2)
    .sort((a, b) => a.nameZh.localeCompare(b.nameZh, "zh"));
  const used = new Set((state.route?.connectorsUsed || []).map((c) => c.id));
  const query = (els.closureFilter?.value || "").trim().toLowerCase();
  const ordered = [
    ...relevant.filter((c) => state.closed.has(c.id)),
    ...relevant.filter((c) => used.has(c.id) && !state.closed.has(c.id)),
    ...relevant.filter((c) => !used.has(c.id) && !state.closed.has(c.id) && (c.kind === "lift" || c.kind === "escalator")),
  ].filter((c) => !query || `${c.nameZh} ${c.floors.join(" ")}`.toLowerCase().includes(query) || c.nameZh.toLowerCase().includes(query));

  els.closures.innerHTML = "";
  for (const connector of ordered) {
    const label = document.createElement("label");
    if (state.closed.has(connector.id)) label.className = "closed";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = state.closed.has(connector.id);
    input.addEventListener("change", () => {
      if (input.checked) state.closed.add(connector.id);
      else state.closed.delete(connector.id);
      compute();
    });
    const span = document.createElement("span");
    span.textContent = `${connector.nameZh} · ${connector.floors.map(floorLabel).join("、")}`;
    label.append(input, span);
    els.closures.appendChild(label);
  }
}

function placeNote(place) {
  if (!place) return "";
  if (place.source === "demo-overlay") return place.note || "這是示範紀錄，不是現場真實資料。";
  if (place.note) return publicPlaceNote(place.note);
  return "";
}

function renderRoute() {
  const route = state.route;
  els.steps.innerHTML = "";
  if (!route) {
    els.summary.textContent = "輸入起點和目的地後，這裏會列出每一步，並對應到平面圖。";
    setFloorChange(null);
    if (state.venue) renderStack(els.stack, state.venue, null);
    else els.stack.innerHTML = "";
    if (!map || !state.venue) return;
    map.setRoute(null, state.start ? nodeById(state.start.nodeId) : null, state.dest ? nodeById(state.dest.nodeId) : null, {
      start: shownName(state.start),
      end: shownName(state.dest),
    });
    if (els.fullFloor) els.fullFloor.hidden = true;
    return;
  }
  if (!route.ok) {
    els.summary.textContent = state.venue?.nodes?.length && !state.venue.edges.length
      ? "公開可走單位沒有連在一起，圖上沒有通道可以從起點走到目的地。"
      : route.message;
    setFloorChange(null);
    renderStack(els.stack, state.venue, null);
    return;
  }
  const vertical = route.connectorsUsed.map((c) => c.nameZh).join("、") || "沒有上下樓";
  const notes = [...new Set([placeNote(state.start), placeNote(state.dest)].filter(Boolean))].join(" ");
  const closureNote = closureSummary();
  els.summary.innerHTML = `<strong>${escapeHtml(shownName(state.start))}</strong> → <strong>${escapeHtml(shownName(state.dest))}</strong><br>約 ${route.minutes} 分鐘 · ${route.walkMeters} 米<br>經過：${escapeHtml(vertical)}。<br>${closureNote ? `${escapeHtml(closureNote)}<br>` : ""}${escapeHtml(route.reason)}<br>設施狀態未經現場核實，請跟隨現場指示。${notes ? `<br>${escapeHtml(notes)}` : ""}`;
  route.steps.forEach((step, idx) => {
    const li = document.createElement("li");
    const kind = document.createElement("span");
    kind.className = "step-kind";
    kind.textContent = stepKindLabel(step);
    const text = document.createElement("span");
    text.textContent = step.text;
    li.append(kind, text);
    if (step.kind !== "walk") li.classList.add("vertical", step.kind);
    if (step.toFloorId && step.toFloorId !== step.floorId) li.classList.add("floor-change");
    li.addEventListener("click", () => {
      state.floorId = step.floorId;
      els.startFloor.value = state.floorId;
      map.setFloor(state.floorId);
      map.setHighlight(step.nodeIds || []);
      renderFloors();
      showStepFloorChange(step);
      els.mapMode.textContent = `正在看${floorLabel(state.floorId)}。點選步驟可在平面圖上查看該段。`;
      if (els.floorChange && !els.floorChange.hidden) els.floorChange.scrollIntoView({ block: "start" });
      else els.map.scrollIntoView({ block: "nearest" });
      [...els.steps.children].forEach((child) => child.classList.remove("active"));
      li.classList.add("active");
    });
    els.steps.appendChild(li);
  });
  renderStack(els.stack, state.venue, route);
  map.setRoute(route, nodeById(state.start.nodeId), nodeById(state.dest.nodeId), {
    start: shownName(state.start),
    end: shownName(state.dest),
  });
  if (els.fullFloor) {
    els.fullFloor.hidden = false;
    els.fullFloor.textContent = "顯示全層";
  }
  if (route.floors.length) {
    // Show the floor where the route ends, so the end pin is the named destination.
    const endFloor = state.dest?.floorId || route.end?.floorId || route.floors[route.floors.length - 1];
    const arrive = route.steps.find((step) => step.kind === "arrive") || route.steps[route.steps.length - 1];
    const arriveIndex = route.steps.indexOf(arrive);
    state.floorId = endFloor;
    els.startFloor.value = state.floorId;
    map.setFloor(state.floorId);
    map.setHighlight(arrive?.nodeIds || null);
    renderFloors();
    if (arriveIndex >= 0 && els.steps.children[arriveIndex]) els.steps.children[arriveIndex].classList.add("active");
    showStepFloorChange(null);
    els.mapMode.textContent = `正在看${floorLabel(state.floorId)}。${shownName(state.dest)}`.trim();
    revealRouteMap();
  }
}

function revealRouteMap() {
  if (!state.route?.ok || !els.map) return;
  const header = document.querySelector(".topbar");
  const headerBottom = header ? header.getBoundingClientRect().bottom : 0;
  const topLimit = headerBottom + 8;
  const bottomLimit = window.innerHeight - 8;
  const banner = els.floorChange && !els.floorChange.hidden ? els.floorChange : null;
  const mapRect = els.map.getBoundingClientRect();
  if (mapRect.top >= topLimit && mapRect.bottom <= bottomLimit) return;
  if (banner) {
    const bannerRect = banner.getBoundingClientRect();
    if (bannerRect.top < topLimit) banner.scrollIntoView({ block: "start", behavior: "instant" });
    const nextMap = els.map.getBoundingClientRect();
    const nextBanner = banner.getBoundingClientRect();
    if (nextMap.bottom > bottomLimit) {
      const room = Math.max(0, nextBanner.top - topLimit);
      const overflow = nextMap.bottom - bottomLimit;
      if (room > 0) window.scrollBy({ top: Math.min(overflow, room), behavior: "instant" });
    }
    return;
  }
  if (mapRect.bottom > bottomLimit || mapRect.top < topLimit) els.map.scrollIntoView({ block: "nearest", behavior: "instant" });
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function stepKindLabel(step) {
  if (step.kind === "arrive") return "到達";
  if (step.kind === "walk") return "步行";
  if (step.kind === "lift") return "升降機";
  if (step.kind === "escalator") return "扶手電梯";
  if (step.kind === "stairs") return "樓梯";
  if (step.kind === "ramp") return "斜道";
  return "路線";
}

function setFloorChange(text) {
  if (!els.floorChange) return;
  els.floorChange.hidden = !text;
  els.floorChange.textContent = text || "";
}

function showStepFloorChange(step) {
  if (!step || !step.toFloorId || step.toFloorId === step.floorId) {
    const upcoming = state.route?.steps?.find((item) => item.floorId === state.floorId && item.toFloorId && item.toFloorId !== item.floorId);
    setFloorChange(upcoming ? upcoming.text : null);
    return;
  }
  setFloorChange(step.text);
}

function closureSummary() {
  if (!state.start || !state.dest || !state.closed.size || !state.route?.ok) return "";
  const openRoute = planRoute(state.index, state.start.nodeId, state.dest.nodeId, [], {
    start: shownName(state.start),
    end: shownName(state.dest),
  });
  const closedNow = [...state.closed]
    .map((id) => state.index.connectors.get(id))
    .filter(Boolean);
  const closedNames = closedNow.map((connector) => connector.nameZh);
  const blocked = openRoute.ok
    ? openRoute.connectorsUsed.filter((connector) => state.closed.has(connector.id))
    : [];
  if (!blocked.length) {
    return `已關閉${closedNames.join("、")}。這條路線沒有經過這些設施，所以走法不變。`;
  }
  const openIds = new Set(openRoute.connectorsUsed.map((connector) => connector.id));
  const replacement = state.route.connectorsUsed.filter((connector) => !openIds.has(connector.id));
  const closedText = blocked.map((connector) => connector.nameZh).join("、");
  if (!replacement.length) {
    return `已關閉${closedText}。重算後仍前往${shownName(state.dest)}。`;
  }
  return `已關閉${closedText}，改用${replacement.map((connector) => connector.nameZh).join("、")}。`;
}

function compute() {
  if (!state.start || !state.dest) {
    state.route = null;
    renderRoute();
    renderClosures();
    return;
  }
  state.route = planRoute(state.index, state.start.nodeId, state.dest.nodeId, [...state.closed], {
    start: shownName(state.start),
    end: shownName(state.dest),
  });
  setUnderstand(`起點落在${shownName(state.start)}，目的地落在${shownName(state.dest)}。路線按樓層圖計算。`);
  updatePositionStatus();
  renderRoute();
  renderClosures();
}

function applyUnderstanding(result) {
  state.pending = result;
  const notes = [result.message, ...(result.notes || [])].filter(Boolean).join(" ");
  setUnderstand(notes);
  els.floorAsk.hidden = true;

  if (result.clarify) {
    state.route = null;
    if (result.clarify.role === "dest") state.dest = null;
    if (result.clarify.role === "start") state.start = null;
    if (!result.destText) state.dest = null;
    if (result.start?.status === "ok") state.start = result.start.place;
    if (result.dest?.status === "ok") state.dest = result.dest.place;
    updatePositionStatus();
    renderRoute();
    if (result.clarify.needMap && result.clarify.floorId) {
      state.floorId = result.clarify.floorId;
      els.startFloor.value = state.floorId;
      state.clickMode = result.clarify.role === "dest" ? "dest" : "start";
      map.setFloor(state.floorId);
      renderFloors();
      els.mapMode.textContent = result.clarify.question;
      els.clickStart.classList.toggle("active", state.clickMode === "start");
      els.clickDest.classList.toggle("active", state.clickMode === "dest");
      showChoices(null);
      return;
    }
    if (result.clarify.needFloor) {
      showFloorChoices(result.clarify);
      const focused = focusFloorAsk(result.clarify);
      const shown = state.start || state.dest;
      if (!focused && shown) showChosenPlace(shown);
      revealQueryMessage();
      return;
    }
    showChoices(result.clarify, result.clarify.role);
    const shown = state.start || state.dest;
    const choiceFloors = [...new Set((result.clarify.candidates || []).map((place) => place.floorId).filter(Boolean))];
    // A floor named in the question, such as 去平台 扶手電梯, should open that floor so the choice labels are visible.
    if (shown) showChosenPlace(shown);
    else if (choiceFloors.length === 1) showMapFloor(choiceFloors[0]);
    focusAskNodes(result);
    revealQueryMessage();
    return;
  }

  showChoices(null);
  if (result.start?.status === "ok") state.start = result.start.place;
  else if (result.start?.status && result.start.status !== "missing") state.start = null;
  else if (state.pending?.startText) state.start = null;
  if (result.dest?.status === "ok") state.dest = result.dest.place;
  else state.dest = null;
  updatePositionStatus();
  // A sentence that named a start we could not place must not reuse the previous start.
  if (result.ok && state.start && state.dest) compute();
  else {
    state.route = null;
    renderRoute();
    renderClosures();
    const shown = state.start || state.dest;
    if (shown) showChosenPlace(shown);
    revealQueryMessage();
  }
}

function showChosenPlace(place) {
  if (!place?.floorId) return;
  showMapFloor(place.floorId);
  if (place.nodeId) map.setHighlight([place.nodeId]);
  els.mapMode.textContent = `正在看${floorLabel(place.floorId)}。${shownName(place)}`;
}

function revealQueryMessage() {
  const target = !els.floorAsk.hidden ? els.floorAsk : !els.choices.hidden ? els.choices : els.understand;
  if (!target || target.hidden) return;
  const header = document.querySelector(".topbar");
  const headerBottom = header ? header.getBoundingClientRect().bottom : 0;
  const rect = target.getBoundingClientRect();
  if (rect.top >= headerBottom + 4 && rect.bottom <= window.innerHeight - 8) return;
  target.scrollIntoView({ block: "start" });
}

function showMapFloor(floorId) {
  if (!floorId || !state.venue || !map) return;
  state.floorId = floorId;
  els.startFloor.value = floorId;
  if (els.floorPick) els.floorPick.value = floorId;
  map.setFloor(floorId);
  renderFloors();
  showStepFloorChange(null);
  els.mapMode.textContent = floorChoiceNote(floorId);
}

function focusFloorAsk(clarify) {
  if (!map || !state.venue || !clarify?.needFloor) return false;
  const side = clarify.role === "start" ? state.pending?.startText : state.pending?.destText;
  if (!/扶手電[梯]|扶手电[梯]/.test(String(side || ""))) return false;
  const floors = clarify.floors || [];
  const places = (state.venue.places || []).filter((place) => (
    place.kind === "connector"
    && /^E\d+$/i.test(place.connectorCode || "")
    && floors.includes(place.floorId)
    && place.nodeId
  ));
  const floorId = floors.find((id) => places.some((place) => place.floorId === id));
  if (!floorId) return false;
  const onFloor = places.filter((place) => place.floorId === floorId);
  showMapFloor(floorId);
  map.setFocusNodes(
    onFloor.map((place) => place.nodeId),
    onFloor.map((place) => ({ nodeId: place.nodeId, label: place.connectorCode })),
  );
  els.mapMode.textContent = `正在看${floorLabel(floorId)}。圖上是這一層的扶手電梯。`;
  return true;
}

function showFloorChoices(clarify) {
  els.choices.hidden = false;
  els.choices.innerHTML = "";
  els.choices.classList.remove("grouped");
  for (const floorId of clarify.floors || []) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = floorLabel(floorId);
    btn.addEventListener("click", () => {
      const floor = state.venue.floors.find((f) => f.id === floorId);
      const side = clarify.role === "start" ? state.pending.startText : state.pending.destText;
      const rewritten = String(side || "").includes(floor.labelZh) ? String(side || "").trim() : `${floor.labelZh} ${side}`.trim();
      els.input.value = clarify.role === "start"
        ? (state.pending.destText ? `我在${rewritten}，去${state.pending.destText}` : `我在${rewritten}`)
        : `${state.pending.startText ? `我在${state.pending.startText}，` : ""}去${rewritten}`;
      els.choices.hidden = true;
      showMapFloor(floorId);
      applyUnderstanding(understand(state.venue, els.input.value));
      showMapFloor(floorId);
    });
    els.choices.appendChild(btn);
  }
}

function placeFromNode(node, floorId, source = "map") {
  const named = state.venue.places.find((p) => p.nodeId === node.id);
  if (named) return named;
  return {
    id: `node-${node.id}`,
    kind: "map-point",
    label: `${floorLabel(floorId)}地圖位置`,
    floorId,
    nodeId: node.id,
    source,
  };
}

function askFloorAfterSnap(snap, sourceLabel) {
  state.pendingSnap = { ...snap, sourceLabel };
  els.floorAsk.hidden = false;
  els.floorAsk.innerHTML = "";
  const question = document.createElement("p");
  question.textContent = `${sourceLabel}已對到${state.venue?.venue?.nameZh || "這個場館"}平面位置。定位不能判斷樓層，你現在在哪一層？`;
  els.floorAsk.appendChild(question);
  for (const floor of state.venue.floors) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = floor.labelZh;
    btn.addEventListener("click", () => applySnapFloor(floor.id));
    els.floorAsk.appendChild(btn);
  }
  els.geoStatus.textContent = question.textContent;
  revealQueryMessage();
}

function applySnapFloor(floorId) {
  if (!state.pendingSnap) return;
  const point = state.pendingSnap.clamped;
  const node = nearestNode(state.index, floorId, point.x, point.y);
  if (!node) return;
  state.start = placeFromNode(node, floorId, state.pendingSnap.sourceLabel);
  state.start = {
    ...state.start,
    label: `${floorLabel(floorId)}定位位置`,
    source: state.pendingSnap.sourceLabel,
    note: state.pendingSnap.sourceLabel === "示範定位" ? "示範定位是模擬座標，不是瀏覽器真實定位。" : "瀏覽器定位已對到商場，樓層是你選的，不是定位算出來的。",
  };
  state.floorId = floorId;
  state.pendingSnap = null;
  els.floorAsk.hidden = true;
  map.setFloor(floorId);
  renderFloors();
  els.geoStatus.textContent = `起點：${shownName(state.start)}。樓層由你選擇。`;
  updatePositionStatus();
  if (state.dest) compute();
  else map.setRoute(null, node, null, { start: shownName(state.start), end: shownName(state.dest) });
}

function updatePositionStatus() {
  if (!els.positionStatus) return;
  const start = state.start ? shownName(state.start) : "未設定";
  const dest = state.dest ? shownName(state.dest) : "未設定";
  els.positionStatus.textContent = `目前起點：${start}。目前目的地：${dest}。`;
}

function handleGeoFix(lon, lat, sourceLabel, accuracyM = null) {
  if (!state.venue) {
    els.geoStatus.textContent = "現在沒有室內平面圖，定位不能對到室內位置。";
    return;
  }
  const snap = snapToVenue(state.venue, lon, lat, accuracyM);
  if (!snap.accurateEnough) {
    state.pendingSnap = null;
    els.floorAsk.hidden = true;
    els.geoStatus.textContent = `定位誤差約 ${Math.round(snap.accuracyM)} 米，太大，不能用來決定室內位置。請改用平面圖點選，並選擇樓層。`;
    return;
  }
  if (!snap.near) {
    state.pendingSnap = null;
    els.floorAsk.hidden = true;
    els.geoStatus.textContent = `定位距離${state.venue?.venue?.nameZh || "這個場館"}約 ${Math.round(snap.outsideM)} 米，沒有對到這個場館。請改用平面圖點選，並選擇樓層。`;
    return;
  }
  askFloorAfterSnap(snap, sourceLabel);
}

let map;
let controlsBound = false;

function normalizeName(value) {
  return foldName(value).replace(/[\s·・]/g, "");
}

function prebuiltPath(name) {
  const key = normalizeName(name);
  if (["淘大商場", "淘大", "amoyplaza", "amoy"].includes(key)) return "./public/data/amoy-plaza.json";
  if (["海趣坊", "oceanwalk"].includes(key)) return "./public/data/ocean-walk.json";
  if (["海港城", "harbourcity", "harborcity"].includes(key)) return "./public/data/harbour-city.json";
  if (["太古城中心", "cityplaza"].includes(key)) return "./public/data/cityplaza.json";
  if (["時代廣場", "timessquare"].includes(key)) return "./public/data/times-square.json";
  if (["新城市廣場", "新城市廣場第三期", "newtownplaza"].includes(key)) return "./public/data/new-town-plaza.json";
  if (["又一城", "festivalwalk"].includes(key)) return "./public/data/festival-walk.json";
  if (["圓方", "elements"].includes(key)) return "./public/data/elements.json";
  if (["奧海城", "olympiancity"].includes(key)) return "./public/data/olympian-city.json";
  if (["黃埔", "黃埔天地", "黃埔廣場", "whampoa"].includes(key)) return "./public/data/whampoa.json";
  return null;
}

function venueKeys(venue) {
  return [venue.nameZh, venue.nameEn].map(normalizeName).filter(Boolean);
}

function findCatalogVenues(name) {
  const key = normalizeName(name);
  if (!key || !state.catalog) return [];
  const venues = state.catalog.indoorVenues || [];
  const exact = venues.filter((venue) => venueKeys(venue).includes(key));
  if (exact.length) return exact;
  return venues.filter((venue) => venueKeys(venue).some((label) => label.startsWith(key) || key.startsWith(label)));
}

function findCatalogVenue(name) {
  const matches = findCatalogVenues(name);
  return matches.length === 1 ? matches[0] : null;
}

function findOutdoorPlace(name) {
  const key = normalizeName(name);
  return (state.catalog?.outdoorPlaces || []).find((place) => (place.aliases || []).some((alias) => normalizeName(alias) === key || key.includes(normalizeName(alias))));
}

function examplesFor(venue) {
  if (venue?.venue?.nameZh === "海趣坊") {
    return ["我在1樓萬寧附近，去1樓7-11便利店", "我在地下入口門廳，去1樓麥當勞", "去萬寧", "我在出口附近，去1樓萬寧"];
  }
  if (venue?.venue?.nameZh === "海港城") {
    return ["我在地下 Hermès 附近，去地下 Van Cleef & Arpels", "我在3樓北京樓附近，去3樓 星光行扶手電梯 E22", "去 Gucci", "去洗手間"];
  }
  if (venue?.venue?.nameZh === "太古城中心") return ["我在地下 誠品書店附近，去地下 扶手電梯 E1"];
  if (venue?.venue?.nameZh === "時代廣場") return ["我在地庫一層 扶手電梯 E1附近，去地庫一層 樓梯 S1"];
  if (venue?.venue?.nameZh === "新城市廣場") {
    return [
      "我在3樓 一期路徑 1 這端附近，去3樓 一期路徑 1 那端",
      "我在2樓 扶手電梯 E1附近，去2樓 扶手電梯 E2",
      "我在2樓 一期樓梯 S1附近，去3樓 一期樓梯 S4",
    ];
  }
  if (venue?.venue?.nameZh === "又一城") return ["我在低層地下一樓 Apple Store附近，去低層地下一樓 麥當勞 McDonald's"];
  if (venue?.venue?.nameZh === "圓方") return ["我在圓方地下附近，去九龍站總站"];
  if (venue?.venue?.nameZh === "奧海城") return ["我在高層地下 Moshi Ron附近，去高層地下 The Korner"];
  if (venue?.venue?.nameZh === "黃埔") return ["我在1樓 茶木 TeaWood附近，去1樓 升降機 L1"];
  if (venue?.venue?.nameZh === "淘大商場") return EXAMPLES;
  return ["去洗手間", "我在入口附近", "去升降機"];
}

function updateTripHint(venue) {
  const example = examplesFor(venue)[0] || "我在洗手間附近";
  els.input.placeholder = `例如：${example}`;
}

function renderExamples() {
  els.examples.innerHTML = "";
  updateTripHint(state.venue);
  for (const example of examplesFor(state.venue)) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = example;
    btn.addEventListener("click", () => {
      els.input.value = example;
      if (state.venue) applyUnderstanding(understand(state.venue, example));
    });
    els.examples.appendChild(btn);
  }
}

function fillFloors(venue) {
  els.startFloor.innerHTML = "";
  if (els.floorPick) {
    els.floorPick.innerHTML = "";
    els.floorPick.dataset.venue = "";
  }
  for (const floor of venue.floors) {
    const opt = document.createElement("option");
    opt.value = floor.id;
    opt.textContent = floor.labelZh;
    els.startFloor.appendChild(opt);
  }
  state.floorId = venue.floors[0].id;
  els.startFloor.value = state.floorId;
}

function mountMap(venue) {
  const next = els.map.cloneNode(false);
  els.map.replaceWith(next);
  els.map = next;
  map = createMap(next, venue);
  map.onPick((local, floorId) => {
    if (!state.index) return;
    const node = nearestNode(state.index, floorId, local.x, local.y);
    if (!node) return;
    const place = placeFromNode(node, floorId);
    if (state.clickMode !== "start" && state.clickMode !== "dest") {
      els.mapMode.textContent = `你點到${shownName(place)}。要設成起點或目的地，先按「點圖設起點」或「點圖設目的地」。`;
      return;
    }
    if (state.clickMode === "dest") state.dest = place;
    else state.start = place;
    els.mapMode.textContent = `${state.clickMode === "dest" ? "目的地" : "起點"}：${shownName(place)}。樓層：${floorLabel(floorId)}。`;
    state.clickMode = null;
    els.clickStart.classList.remove("active");
    els.clickDest.classList.remove("active");
    updatePositionStatus();
    if (state.start && state.dest) compute();
    else {
      map.setRoute(state.route, state.start ? nodeById(state.start.nodeId) : null, state.dest ? nodeById(state.dest.nodeId) : null, {
        start: shownName(state.start),
        end: shownName(state.dest),
      });
    }
  });
}

function clearTripIfPlaceChanged(nextName) {
  const next = String(nextName || "");
  if (state.loadedName && state.loadedName !== next) {
    els.input.value = "";
    setUnderstand("");
  }
  state.loadedName = next;
}

function showIndoor(venue, banner) {
  prepareVenueLabels(venue);
  clearTripIfPlaceChanged(venue.venue.nameZh);
  state.outdoor = null;
  state.venue = venue;
  state.index = buildIndex(venue);
  state.start = null;
  state.dest = null;
  state.route = null;
  state.closed = new Set();
  state.pending = null;
  state.pendingSnap = null;
  els.outdoorNote.hidden = true;
  els.brandVenue.textContent = `${venue.venue.nameZh} · ${venue.venue.nameEn || ""}`.trim();
  document.title = `分層室內導航 · ${venue.venue.nameZh}`;
  els.banner.textContent = banner;
  els.credit.textContent = `${venue.venue.attribution} ${venue.venue.graphNote}`;
  fillFloors(venue);
  mountMap(venue);
  renderFloors();
  map.setFloor(state.floorId);
  renderClosures();
  renderExamples();
  setFloorChange(null);
  els.mapMode.textContent = `正在看${floorLabel(state.floorId)}。`;
  updatePositionStatus();
  els.summary.textContent = "輸入起點和目的地後，這裏會列出每一步，並對應到平面圖。";
  els.steps.innerHTML = "";
  setUnderstand("");
}

function showOutdoor(place, message) {
  clearTripIfPlaceChanged(place?.nameZh || message);
  state.outdoor = place;
  state.venue = null;
  state.index = null;
  state.start = null;
  state.dest = null;
  state.route = null;
  map = null;
  els.brandVenue.textContent = place ? `${place.nameZh} · 只有室外位置` : "未能載入室內圖";
  els.banner.textContent = message;
  els.outdoorNote.hidden = false;
  els.outdoorNote.textContent = message;
  els.credit.textContent = place
    ? `室外位置來自 ${place.source}，${place.sourceUrl}。擷取日期 ${place.retrieved}。`
    : "";
  els.floors.innerHTML = "";
  if (els.floorCompact) els.floorCompact.hidden = true;
  els.startFloor.innerHTML = "";
  els.stack.innerHTML = "";
  els.steps.innerHTML = "";
  els.summary.textContent = "這個地點沒有可計算的室內路線。";
  els.map.replaceChildren();
  setFloorChange(null);
  els.mapMode.textContent = "這個地點沒有可顯示的室內平面圖。";
  els.closures.innerHTML = "";
  els.examples.innerHTML = "";
  els.input.placeholder = "例如：我在洗手間附近";
  setUnderstand(message);
  updatePositionStatus();
}

async function lookupOutdoor(name) {
  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=3&addressdetails=1&q=${encodeURIComponent(name + " 香港")}`;
  const response = await fetch(url, { headers: { Accept: "application/json" } });
  if (!response.ok) return null;
  const rows = await response.json();
  return rows[0] || null;
}

async function loadNamedPlace(name) {
  const query = String(name || "").trim();
  if (!query) {
    showOutdoor(null, "請先寫商場或地點名稱，例如淘大商場、海趣坊或海港城。");
    return;
  }
  els.banner.textContent = `正在查找「${query}」…`;
  const built = prebuiltPath(query);
  if (built) {
    const venue = await fetch(built).then((response) => response.json());
    const name = venue.venue.nameZh;
    const banner =
      name === "淘大商場"
        ? "淘大商場用地政總署三維室內地圖。公開資料沒有商戶名稱、真實車位編號、課室、教師目錄或即時維修。示範車位、示範上車點和示範課室都已標明。可以說附近的育嬰室、洗手間或升降機。路線預設升降機和扶手電梯可用，請以現場指示為準。"
        : name === "海港城"
          ? "海港城用地政總署三維行人道路網。圖上畫的是已測路徑，不是商舖輪廓。室內路徑目前只有地下至3樓。地下也畫了商場附近的廣東道和海防道。OpenStreetMap 點只有在標了一個樓層、而且距離路徑 12 米內，才會放到圖上，例如地下 Van Cleef & Arpels、地下 Piaget 和3樓北京樓。路徑別名裏的星光行、港威商場和奧麗香港酒店行人道也可以用來定位。Gucci、Chanel 等 OpenStreetMap 點離路徑太遠，所以沒有放上圖。沒有樓層的商戶點也不能定位。商場內的地下路徑並未全部相連。如果來源資料裏的室外行人道比較短，路線會走那段街，不會改走沒有畫出來的室內通道。沒有即時狀態。"
          : name === "海趣坊"
            ? "海趣坊用地政總署三維室內地圖。公開圖沒有舖號，但有單位名稱和佔用點，例如萬寧、麥當勞。這些名稱不是即時商戶狀態。圖上沒有出口。路線由單位位置推算，不是官方路徑網。"
            : name === "新城市廣場"
              ? `新城市廣場不在地政總署三維室內地圖的場地名單裏。${venue.venue.graphNote}`
              : name === "時代廣場"
                ? `時代廣場不在地政總署三維室內地圖的場地名單裏。頁面改用地政總署三維行人道路網。${venue.venue.graphNote}`
                : `${name} 不在地政總署三維室內地圖的場地名單裏。頁面改用地政總署三維行人道路網。${venue.venue.graphNote} OpenStreetMap 點只有在標了一個樓層、而且距離路徑 12 米內，才會放到圖上。`;
    showIndoor(venue, banner);
    return;
  }
  const outdoor = findOutdoorPlace(query);
  if (outdoor) {
    showOutdoor(
      outdoor,
      `${outdoor.nameZh} ${outdoor.nameEn} 的室外位置在${outdoor.locality}${outdoor.address}，座標 ${outdoor.lon}, ${outdoor.lat}。來源：${outdoor.source}。${outdoor.indoorMissing}`,
    );
    return;
  }
  const listedMatches = findCatalogVenues(query);
  const exactMatches = listedMatches.filter((venue) => venueKeys(venue).includes(normalizeName(query)));
  if (exactMatches.length > 1) {
    showOutdoor(
      null,
      `地政總署室內地圖有多於一個「${query}」：${exactMatches.map((venue) => `${venue.nameEn || venue.nameZh}（${venue.address || "來源沒有寫地址"}）`).join("；")}。請改用其中一個英文名稱。`,
    );
    return;
  }
  const listed = exactMatches[0] || (listedMatches.length === 1 ? listedMatches[0] : null);
  if (listed) {
    els.banner.textContent = `地政總署室內地圖有「${listed.nameZh || listed.nameEn}」。正在下載樓層和單位…`;
    try {
      const fetched = await fetchIndoorFeatures(listed.venueId);
      const venue = buildVenueFromFeatures(listed.venueId, fetched);
      if (!venue.units.length) {
        showOutdoor(null, `地政總署室內地圖列出了${listed.nameZh || listed.nameEn}，但沒有可畫的單位，所以不能建立路線。`);
        return;
      }
      if (!venue.nodes.length) {
        showOutdoor(null, `地政總署室內地圖有${listed.nameZh || listed.nameEn}的樓層和單位，但公開單位都不是可行走或可到達的範圍，所以不能建立路線。`);
        return;
      }
      const walkNote = venue.edges.length
        ? "路線由單位位置推算，不是官方路徑網。"
        : `公開可走單位只有 ${venue.nodes.length} 個，而且圖上沒有把它們連起來的通道，所以不能建立路線。`;
      const osmNote =
        (listed.nameZh || listed.nameEn) === "一號九龍"
          ? "OpenStreetMap 的一號九龍建築物沒有帶樓層的室內路徑。附近的室內樓梯和升降機點都沒有樓層，也不在這幢建築物輪廓內，所以不能把1樓斜道和22樓升降機接起來。"
          : "";
      showIndoor(
        venue,
        `${venue.venue.nameZh} 的室內圖剛從地政總署三維室內地圖下載。地址資料：${venue.venue.addressZh || "來源沒有寫地址"}。公開資料沒有即時商戶狀態。${walkNote}${osmNote}`,
      );
    } catch (err) {
      showOutdoor(null, `地政總署室內地圖列出了${listed.nameZh || listed.nameEn}，但室內樓層資料沒有下載成功：${err.message}`);
    }
    return;
  }
  try {
    const hit = await lookupOutdoor(query);
    if (hit) {
      showOutdoor(
        {
          nameZh: query,
          nameEn: hit.display_name,
          source: "OpenStreetMap Nominatim",
          sourceUrl: `https://www.openstreetmap.org/${hit.osm_type}/${hit.osm_id}`,
          retrieved: "2026-12-26",
        },
        `OpenStreetMap 找到室外位置：${hit.display_name}（${hit.lon}, ${hit.lat}）。地政總署三維室內地圖的場地名單沒有「${query}」，所以沒有室內樓層、單位或通道，不能畫室內平面圖，也不能計算室內路線。`,
      );
      return;
    }
  } catch (err) {
    showOutdoor(null, `地政總署室內地圖沒有「${query}」。室外位置也沒有查到：${err.message}`);
    return;
  }
  showOutdoor(null, `找不到「${query}」。地政總署三維室內地圖的場地名單沒有這個名稱，OpenStreetMap 也沒有傳回室外位置。沒有樓層圖，也沒有即時狀態。`);
}

async function main() {
  state.catalog = await fetch("./public/data/venues.json").then((response) => response.json());
  els.closureFilter?.addEventListener("input", () => renderClosures());
  els.fullFloor?.addEventListener("click", () => {
    if (!map) return;
    const showingFull = els.fullFloor.textContent === "對準路線";
    map.setFullFloor(!showingFull);
    els.fullFloor.textContent = showingFull ? "顯示全層" : "對準路線";
  });
  els.startFloor.addEventListener("change", () => {
    showMapFloor(els.startFloor.value);
  });
  els.floorPick?.addEventListener("change", () => {
    showMapFloor(els.floorPick.value);
  });
  els.floorPrev?.addEventListener("click", () => {
    if (!state.venue) return;
    const index = state.venue.floors.findIndex((floor) => floor.id === state.floorId);
    if (index > 0) showMapFloor(state.venue.floors[index - 1].id);
  });
  els.floorNext?.addEventListener("click", () => {
    if (!state.venue) return;
    const index = state.venue.floors.findIndex((floor) => floor.id === state.floorId);
    if (index >= 0 && index < state.venue.floors.length - 1) showMapFloor(state.venue.floors[index + 1].id);
  });

  els.venueBtn.addEventListener("click", () => loadNamedPlace(els.venueInput.value));
  els.venueInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      loadNamedPlace(els.venueInput.value);
    }
  });
  els.plan.addEventListener("click", async () => {
    const typed = els.venueInput.value.trim();
    const loaded = state.venue?.venue?.nameZh || state.outdoor?.nameZh || "";
    if (typed && normalizeName(typed) !== normalizeName(loaded) && !normalizeName(loaded).includes(normalizeName(typed))) {
      await loadNamedPlace(typed);
    }
    if (!state.venue) {
      setUnderstand(els.banner.textContent);
      return;
    }
    applyUnderstanding(understand(state.venue, els.input.value));
  });
  els.locate.addEventListener("click", () => {
    state.clickMode = "start";
    els.mapMode.textContent = "先選樓層，再在平面圖點一下作為起點。";
    els.clickStart.classList.add("active");
    els.clickDest.classList.remove("active");
  });
  els.clickStart.addEventListener("click", () => {
    state.clickMode = "start";
    els.clickStart.classList.add("active");
    els.clickDest.classList.remove("active");
    els.mapMode.textContent = "點平面圖設定起點。樓層以目前選擇為準。";
  });
  els.clickDest.addEventListener("click", () => {
    state.clickMode = "dest";
    els.clickDest.classList.add("active");
    els.clickStart.classList.remove("active");
    els.mapMode.textContent = "點平面圖設定目的地。樓層以目前選擇為準。";
  });

  els.geo.addEventListener("click", () => {
    if (!navigator.geolocation) {
      els.geoStatus.textContent = "這個瀏覽器沒有定位。請改用地圖點選，並選擇樓層。";
      return;
    }
    els.geoStatus.textContent = "正在讀取瀏覽器定位…";
    navigator.geolocation.getCurrentPosition(
      (pos) => handleGeoFix(pos.coords.longitude, pos.coords.latitude, "瀏覽器定位", pos.coords.accuracy),
      () => {
        els.geoStatus.textContent = "未能取得定位。請改用平面圖點選，並選擇樓層。";
      },
      { enableHighAccuracy: true, timeout: 8000 },
    );
  });

  els.demoGeo.addEventListener("click", () => {
    if (!state.venue) {
      els.geoStatus.textContent = "現在沒有室內平面圖，定位不能對到室內位置。";
      return;
    }
    const center = venueCenter(state.venue);
    const lon = state.venue.geo.lon0 + center.x / state.venue.geo.metersPerDegLon;
    const lat = state.venue.geo.lat0 + center.y / state.venue.geo.metersPerDegLat;
    handleGeoFix(lon, lat, "示範定位");
  });

  await loadNamedPlace(els.venueInput.value || "淘大商場");
  if (state.venue) applyUnderstanding(understand(state.venue, els.input.value));
}

main().catch((err) => {
  els.banner.textContent = "場館圖載入失敗：" + err.message;
});

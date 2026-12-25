import { understand } from "./parse.js";
import { snapToVenue, venueCenter } from "./locate.js";
import { buildIndex, nearestNode, planRoute } from "./route.js";
import { createMap, renderStack } from "./map.js";

const EXAMPLES = [
  "我在地下128號舖，去2樓140號舖",
  "去140號舖",
  "我在地下上落客貨處，去3樓 P301",
  "我在地下128號舖，去2樓示範課室 R201",
  "我在地下128號舖，去2樓辦公室A",
  "去課室",
  "找陳老師",
];

const state = {
  venue: null,
  index: null,
  floorId: "G",
  start: null,
  dest: null,
  closed: new Set(),
  route: null,
  clickMode: null,
  pending: null,
  pendingSnap: null,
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
  mapMode: document.getElementById("map-mode"),
  summary: document.getElementById("route-summary"),
  steps: document.getElementById("steps"),
  stack: document.getElementById("stack"),
  credit: document.getElementById("credit"),
  map: document.getElementById("map"),
  fullFloor: document.getElementById("full-floor-btn"),
};

function nodeById(id) {
  return state.venue.nodes.find((n) => n.id === id);
}

function floorLabel(id) {
  const floor = state.venue.floors.find((f) => f.id === id);
  return floor ? `${floor.labelZh} ${floor.labelEn}` : id;
}

function setUnderstand(text) {
  els.understand.hidden = !text;
  els.understand.textContent = text || "";
}

function showChoices(resolution, role) {
  if (!resolution || resolution.status !== "ambiguous") {
    els.choices.hidden = true;
    els.choices.innerHTML = "";
    return;
  }
  els.choices.hidden = false;
  els.choices.innerHTML = "";
  for (const place of resolution.candidates || []) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = place.source === "demo-overlay" ? `${place.label}（示範）` : place.label;
    btn.addEventListener("click", () => {
      if (role === "start") state.start = place;
      else state.dest = place;
      els.choices.hidden = true;
      if (state.start && state.dest) {
        els.input.value = `我在${state.start.label}，去${state.dest.label}`;
        compute();
      }
      else setUnderstand(`已選擇${place.label}。還需要起點才能計算路線。`);
    });
    els.choices.appendChild(btn);
  }
}

function renderFloors() {
  els.floors.innerHTML = "";
  for (const floor of state.venue.floors) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = `${floor.labelZh}`;
    btn.className = floor.id === state.floorId ? "active" : "";
    btn.addEventListener("click", () => {
      state.floorId = floor.id;
      els.startFloor.value = floor.id;
      map.setFloor(floor.id);
      renderFloors();
      showStepFloorChange(null);
      els.mapMode.textContent = state.pendingSnap
        ? "定位後請用下面的樓層按鈕確認你在哪一層。地圖樓層只改變畫面。"
        : `正在看${floorLabel(floor.id)}。`;
    });
    els.floors.appendChild(btn);
  }
}

function renderClosures() {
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
  if (place.note) return place.note;
  return "";
}

function renderRoute() {
  const route = state.route;
  els.steps.innerHTML = "";
  if (!route) {
    els.summary.textContent = "輸入起點和目的地後，這裏會列出每一步，並對應到平面圖。";
    setFloorChange(null);
    renderStack(els.stack, state.venue, null);
    map.setRoute(null, state.start ? nodeById(state.start.nodeId) : null, state.dest ? nodeById(state.dest.nodeId) : null, {
      start: state.start?.label || "",
      end: state.dest?.label || "",
    });
    if (els.fullFloor) els.fullFloor.hidden = true;
    return;
  }
  if (!route.ok) {
    els.summary.textContent = route.message;
    setFloorChange(null);
    renderStack(els.stack, state.venue, null);
    return;
  }
  const vertical = route.connectorsUsed.map((c) => c.nameZh).join("、") || "沒有上下樓";
  const notes = [...new Set([placeNote(state.start), placeNote(state.dest)].filter(Boolean))].join(" ");
  const closureNote = closureSummary();
  els.summary.innerHTML = `<strong>${escapeHtml(state.start.label)}</strong> → <strong>${escapeHtml(state.dest.label)}</strong><br>約 ${route.minutes} 分鐘 · ${route.walkMeters} 米<br>經過：${escapeHtml(vertical)}。<br>${closureNote ? `${escapeHtml(closureNote)}<br>` : ""}${escapeHtml(route.reason)}<br>設施狀態未經現場核實，請跟隨現場指示。${notes ? `<br>${escapeHtml(notes)}` : ""}`;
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
    if (idx === 0) li.classList.add("active");
    els.steps.appendChild(li);
  });
  renderStack(els.stack, state.venue, route);
  map.setRoute(route, nodeById(state.start.nodeId), nodeById(state.dest.nodeId), {
    start: state.start.label,
    end: state.dest.label,
  });
  if (els.fullFloor) {
    els.fullFloor.hidden = false;
    els.fullFloor.textContent = "顯示全層";
  }
  if (route.floors.length) {
    state.floorId = route.floors[0];
    map.setFloor(state.floorId);
    map.setHighlight(null);
    renderFloors();
    showStepFloorChange(route.steps.find((step) => step.floorId === state.floorId && step.toFloorId && step.toFloorId !== step.floorId) || null);
    els.mapMode.textContent = `正在看${floorLabel(state.floorId)}。點選步驟可在平面圖上查看該段。`;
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
    start: state.start.label,
    end: state.dest.label,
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
    return `已關閉${closedText}。重算後仍前往${state.dest.label}。`;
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
    start: state.start.label,
    end: state.dest.label,
  });
  setUnderstand(`起點落在${state.start.label}，目的地落在${state.dest.label}。路線按樓層圖計算。`);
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
    if (result.start?.status === "ok") state.start = result.start.place;
    updatePositionStatus();
    renderRoute();
    if (result.clarify.needMap && result.clarify.floorId) {
      state.floorId = result.clarify.floorId;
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
      revealQueryMessage();
      return;
    }
    showChoices(result.clarify, result.clarify.role);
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
    revealQueryMessage();
  }
}

function revealQueryMessage() {
  // The default route scrolls the map up on a phone. A later question must come
  // back under the header, including when the choice list is long.
  const target = !els.understand.hidden ? els.understand : !els.floorAsk.hidden ? els.floorAsk : els.choices;
  if (!target || target.hidden) return;
  const header = document.querySelector(".topbar");
  const headerBottom = header ? header.getBoundingClientRect().bottom : 0;
  const rect = target.getBoundingClientRect();
  if (rect.top >= headerBottom + 4 && rect.bottom <= window.innerHeight - 8) return;
  const top = Math.max(0, window.scrollY + rect.top - headerBottom - 8);
  window.scrollTo({ top, behavior: "instant" });
}

function showFloorChoices(clarify) {
  els.choices.hidden = false;
  els.choices.innerHTML = "";
  for (const floorId of clarify.floors || []) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = floorLabel(floorId);
    btn.addEventListener("click", () => {
      const floor = state.venue.floors.find((f) => f.id === floorId);
      const side = clarify.role === "start" ? state.pending.startText : state.pending.destText;
      const rewritten = `${floor.labelZh} ${side}`.trim();
      els.input.value = clarify.role === "start"
        ? `我在${rewritten}，去${state.pending.destText}`
        : `${state.pending.startText ? `我在${state.pending.startText}，` : ""}去${rewritten}`;
      els.choices.hidden = true;
      applyUnderstanding(understand(state.venue, els.input.value));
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
  question.textContent = `${sourceLabel}已對到淘大商場平面位置。定位不能判斷樓層，你現在在哪一層？`;
  els.floorAsk.appendChild(question);
  for (const floor of state.venue.floors) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = `${floor.labelZh} ${floor.labelEn}`;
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
  els.geoStatus.textContent = `起點：${state.start.label}。樓層由你選擇。`;
  updatePositionStatus();
  if (state.dest) compute();
  else map.setRoute(null, node, null, { start: state.start?.label || "", end: state.dest?.label || "" });
}

function updatePositionStatus() {
  if (!els.positionStatus) return;
  const start = state.start ? `${state.start.label}` : "未設定";
  const dest = state.dest ? `${state.dest.label}` : "未設定";
  els.positionStatus.textContent = `目前起點：${start}。目前目的地：${dest}。`;
}

function handleGeoFix(lon, lat, sourceLabel, accuracyM = null) {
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
    els.geoStatus.textContent = `定位距離淘大商場約 ${Math.round(snap.outsideM)} 米，沒有對到這個示範場館。請改用平面圖點選，並選擇樓層。`;
    return;
  }
  askFloorAfterSnap(snap, sourceLabel);
}

let map;

async function main() {
  const venue = await fetch("./public/data/amoy-plaza.json").then((r) => r.json());
  state.venue = venue;
  state.index = buildIndex(venue);
  map = createMap(els.map, venue);

  els.banner.textContent =
    "示範場館用地政總署淘大商場三維室內地圖。公開資料沒有商戶名稱、真實車位編號、課室、教師目錄或即時維修。示範車位、示範上車點和示範課室都已標明，不是真實資料。路線預設升降機和扶手電梯可用，請以現場指示為準。";
  els.credit.textContent = `${venue.venue.attribution} ${venue.venue.graphNote}`;

  for (const floor of venue.floors) {
    const opt = document.createElement("option");
    opt.value = floor.id;
    opt.textContent = `${floor.labelZh} ${floor.labelEn}`;
    els.startFloor.appendChild(opt);
  }
  els.startFloor.value = "G";
  els.closureFilter?.addEventListener("input", () => renderClosures());
  els.fullFloor?.addEventListener("click", () => {
    const showingFull = els.fullFloor.textContent === "對準路線";
    map.setFullFloor(!showingFull);
    els.fullFloor.textContent = showingFull ? "顯示全層" : "對準路線";
  });
  els.startFloor.addEventListener("change", () => {
    state.floorId = els.startFloor.value;
    map.setFloor(state.floorId);
    renderFloors();
    els.mapMode.textContent = state.pendingSnap
      ? "定位後請用下面的樓層按鈕確認你在哪一層。地圖樓層只改變畫面。"
      : `正在看${floorLabel(state.floorId)}。`;
  });

  for (const example of EXAMPLES) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = example;
    btn.addEventListener("click", () => {
      els.input.value = example;
      applyUnderstanding(understand(venue, example));
    });
    els.examples.appendChild(btn);
  }

  els.plan.addEventListener("click", () => applyUnderstanding(understand(venue, els.input.value)));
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
    const center = venueCenter(venue);
    const lon = venue.geo.lon0 + center.x / venue.geo.metersPerDegLon;
    const lat = venue.geo.lat0 + center.y / venue.geo.metersPerDegLat;
    handleGeoFix(lon, lat, "示範定位");
  });

  map.onPick((local, floorId) => {
    const node = nearestNode(state.index, floorId, local.x, local.y);
    if (!node) return;
    const place = placeFromNode(node, floorId);
    if (state.clickMode !== "start" && state.clickMode !== "dest") {
      els.mapMode.textContent = `你點到${place.label}。要設成起點或目的地，先按「點圖設起點」或「點圖設目的地」。`;
      return;
    }
    if (state.clickMode === "dest") state.dest = place;
    else state.start = place;
    els.mapMode.textContent = `${state.clickMode === "dest" ? "目的地" : "起點"}：${place.label}。樓層：${floorLabel(floorId)}。`;
    state.clickMode = null;
    els.clickStart.classList.remove("active");
    els.clickDest.classList.remove("active");
    updatePositionStatus();
    if (state.start && state.dest) compute();
    else {
      map.setRoute(state.route, state.start ? nodeById(state.start.nodeId) : null, state.dest ? nodeById(state.dest.nodeId) : null, {
        start: state.start?.label || "",
        end: state.dest?.label || "",
      });
    }
  });

  renderFloors();
  map.setFloor("G");
  renderClosures();
  applyUnderstanding(understand(venue, els.input.value));
}

main().catch((err) => {
  els.banner.textContent = "場館圖載入失敗：" + err.message;
});

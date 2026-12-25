/** Local language step: turn a sentence into floor-graph places. Routing stays separate. */

const FLOOR_PATTERNS = [
  { id: "G", re: /(地下|地面|g\s*\/?\s*f|gf|0\s*樓)/i },
  { id: "1", re: /(1\s*樓|一樓|1\s*\/\s*f|1f)/i },
  { id: "2", re: /(2\s*樓|二樓|兩樓|2\s*\/\s*f|2f)/i },
  { id: "3", re: /(3\s*樓|三樓|3\s*\/\s*f|3f)/i },
  { id: "4", re: /(4\s*樓|四樓|4\s*\/\s*f|4f)/i },
];

export function detectFloor(text) {
  const hits = [];
  for (const floor of FLOOR_PATTERNS) {
    if (floor.re.test(text)) hits.push(floor.id);
  }
  return hits;
}

function normalize(text) {
  return (text || "")
    .trim()
    .replace(/[，。！？、]/g, " ")
    .replace(/\s+/g, " ");
}

function stripFloorWords(text) {
  return text
    .replace(/地下|地面|g\s*\/?\s*f|[0-4]\s*樓|[一二兩三四]\s*樓|[0-4]\s*\/\s*f/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractUnitNumber(text) {
  const cleaned = stripFloorWords(text);
  const labeled = cleaned.match(/([0-9]{1,4}[a-z]?(?:\s*[-&]\s*[0-9]{1,4}[a-z]?)?)\s*(?:號\s*)?(?:舖|店)/i);
  if (labeled) return labeled[1].replace(/\s+/g, "").toUpperCase();
  const shop = cleaned.match(/(?:舖位|商店|shop|unit)\s*([0-9]{1,4}[a-z]?(?:\s*[-&]\s*[0-9]{1,4}[a-z]?)?)/i);
  if (shop) return shop[1].replace(/\s+/g, "").toUpperCase();
  const bare = cleaned.match(/^([0-9]{1,4}[a-z]?(?:\s*[-&]\s*[0-9]{1,4}[a-z]?)?)$/i);
  if (bare) return bare[1].replace(/\s+/g, "").toUpperCase();
  return null;
}

function extractBay(text) {
  const m = text.match(/\b(P[0-4]\d{2})\b/i) || text.match(/車位\s*([A-Z]?[0-9]{2,4})/i);
  return m ? m[1].toUpperCase() : null;
}

export function findPlaces(venue, query, floorId = null) {
  const q = normalize(query).toLowerCase();
  if (!q) return [];
  const bay = extractBay(query);
  const unit = extractUnitNumber(query);
  const scored = [];

  for (const place of venue.places) {
    if (floorId && place.floorId !== floorId) continue;
    let score = 0;
    const aliases = [place.label, ...(place.aliases || [])].map((a) => String(a).toLowerCase());
    if (aliases.some((a) => a === q)) score = 100;
    else if (aliases.some((a) => a.length >= 3 && q.includes(a))) score = 80;
    if (bay && place.bay && place.bay.toUpperCase() === bay) score = Math.max(score, 96);
    if (unit && place.unitNumber && place.unitNumber.toUpperCase() === unit) score = Math.max(score, 90);
    if (score) scored.push({ place, score });
  }

  const floorOrder = { G: 0, "1": 1, "2": 2, "3": 3, "4": 4 };
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      (floorOrder[a.place.floorId] ?? 9) - (floorOrder[b.place.floorId] ?? 9) ||
      a.place.label.localeCompare(b.place.label, "zh"),
  );
  const best = scored.length ? scored[0].score : 0;
  return scored.filter((s) => s.score >= best - 5).map((s) => s.place);
}

function splitTrip(text) {
  const raw = normalize(text);
  const patterns = [
    /^(?:我(?:而家|現在)?(?:在|喺|位于|位於)|從|由)\s*(.+?)\s*(?:去|到|前往|去到)\s*(.+)$/i,
    /^(.+?)\s*(?:去|到|前往)\s*(.+)$/,
  ];
  for (const re of patterns) {
    const m = raw.match(re);
    if (m) return { startText: m[1].trim(), destText: m[2].trim() };
  }
  const destOnly = raw.match(/^(?:去|到|前往)\s*(.+)$/);
  if (destOnly) return { startText: "", destText: destOnly[1].trim() };
  return { startText: "", destText: raw };
}

function resolveSide(venue, text, role) {
  const floors = detectFloor(text);
  const floorId = floors.length === 1 ? floors[0] : null;
  let matches = findPlaces(venue, text, floorId);

  if (!matches.length && floorId) {
    // Floor only: land on a corridor node of that floor, not a random shop.
    const floorNodes = venue.nodes.filter((n) => n.floorId === floorId && (n.category === "lobby" || n.category === "walkway"));
    const node = floorNodes[0] || venue.nodes.find((n) => n.floorId === floorId);
    if (node) {
      return {
        status: "ok",
        place: {
          id: `floor-${floorId}`,
          kind: "floor",
          label: `${venue.floors.find((f) => f.id === floorId).labelZh}通道`,
          floorId,
          nodeId: node.id,
          source: "floor-anchor",
          note: "只說了樓層，先帶到該層通道。可再在地圖上點選更準確的位置。",
        },
      };
    }
  }

  if (!matches.length) {
    return {
      status: "none",
      message:
        role === "dest"
          ? `未能在圖上找到「${text}」。淘大商場公開資料沒有商戶名、課室編號和教師辦公室目錄。請改用舖號、樓層，或直接輸入辦公室位置，例如「2樓辦公室」。`
          : `未能確定起點「${text}」。可以說樓層加舖號，或在地圖上點選位置並選擇樓層。`,
    };
  }

  const floorsFound = [...new Set(matches.map((p) => p.floorId))];
  if (!floorId && floorsFound.length > 1) {
    return {
      status: "ambiguous",
      role,
      query: text,
      candidates: matches,
      message: `「${text}」在多於一層出現。平面導航會停錯樓層，請選擇正確樓層。`,
    };
  }

  if (matches.length > 1 && matches.every((p) => p.kind === matches[0].kind && p.floorId === matches[0].floorId && p.label === matches[0].label)) {
    // identical labels, still one destination choice is enough if same unit number
  }

  if (matches.length > 1 && new Set(matches.map((p) => p.nodeId)).size > 1 && matches[0].kind !== "shop") {
    return {
      status: "ambiguous",
      role,
      query: text,
      candidates: matches.slice(0, 8),
      message: `「${text}」對應多個位置，請選一個。`,
    };
  }

  return { status: "ok", place: matches[0], alternatives: matches.slice(1, 6) };
}

export function understand(venue, text) {
  const trip = splitTrip(text);
  const result = {
    input: text,
    startText: trip.startText,
    destText: trip.destText,
    notes: [
      "語言步驟只負責把句子對到樓層和單位。真正路線在樓層圖上計算，每一步都可以在平面圖核對。",
    ],
  };

  if (!trip.destText) {
    result.ok = false;
    result.message = "請說出目的地，例如「我在地下128號舖，去2樓140號舖」。";
    return result;
  }

  if (trip.startText) {
    result.start = resolveSide(venue, trip.startText, "start");
  } else {
    result.start = { status: "missing", message: "未說明起點。可以補一句你在哪，或在地圖上點選位置和樓層。" };
  }
  result.dest = resolveSide(venue, trip.destText, "dest");

  const teacherAsk = /老師|教师|教師|先生|教授/.test(text);
  const classroomAsk = /課室|课室|教室|classroom/i.test(text);
  if (teacherAsk) {
    result.notes.push("這個場館沒有教師對辦公室的目錄。請直接輸入辦公室位置，例如「2樓辦公室」。");
  }
  if (classroomAsk) {
    result.notes.push("淘大商場不是學校，公開室內圖沒有課室。若你要找的是舖位或辦公室，請改用樓層和單位。");
  }

  result.ok = result.dest.status === "ok" && (!trip.startText || result.start.status === "ok");
  if (result.dest.status === "ambiguous" || result.start?.status === "ambiguous") {
    result.ok = false;
    result.message = (result.dest.status === "ambiguous" ? result.dest.message : result.start.message);
  } else if (!result.ok) {
    result.message = result.dest.message || result.start.message;
  } else {
    result.message = `起點：${result.start.place.label}。目的地：${result.dest.place.label}。`;
  }
  return result;
}

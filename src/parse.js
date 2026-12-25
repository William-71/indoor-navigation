/** Local language step: turn a sentence into floor-graph places. Routing stays separate. */

const FLOOR_PATTERNS = [
  { id: "G", re: /(地下|地面|g\s*\/?\s*f|gf|0\s*樓)/i },
  { id: "1", re: /(1\s*樓|一樓|1\s*\/\s*f|1f)/i },
  { id: "2", re: /(2\s*樓|二樓|兩樓|2\s*\/\s*f|2f)/i },
  { id: "3", re: /(3\s*樓|三樓|3\s*\/\s*f|3f)/i },
  { id: "4", re: /(4\s*樓|四樓|4\s*\/\s*f|4f)/i },
];

const FLOOR_ORDER = { G: 0, "1": 1, "2": 2, "3": 3, "4": 4 };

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
  const m = text.match(/\b(P[0-4]\d{2})\b/i) || text.match(/車位\s*(P?[0-9]{2,4})/i);
  return m ? m[1].toUpperCase() : null;
}

function bayMatches(placeBay, queryBay) {
  if (!placeBay || !queryBay) return false;
  const place = placeBay.toUpperCase();
  const query = queryBay.toUpperCase();
  if (place === query) return true;
  if (/^[0-9]{2,4}$/.test(query) && place.endsWith(query)) return true;
  return false;
}

function unitTokens(unitNumber) {
  return String(unitNumber || "")
    .toUpperCase()
    .split(/[-&/]/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function unitScore(placeUnit, queryUnit) {
  if (!placeUnit || !queryUnit) return 0;
  const place = String(placeUnit).toUpperCase();
  const query = String(queryUnit).toUpperCase();
  if (place === query) return 90;
  if (unitTokens(place).includes(query) || unitTokens(query).includes(place)) return 86;
  return 0;
}

function aliasContained(query, alias) {
  if (!alias || alias.length < 3 || !query.includes(alias)) return false;
  // 「1樓111」 must not match the shorter alias 「1樓11」.
  const shopAlias = alias.match(/^(.*?)(\d+[a-z]?(?:[-&]\d+[a-z]?)*)$/i);
  if (shopAlias) {
    const prefix = shopAlias[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const number = shopAlias[2].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`${prefix}${number}(?![0-9a-z])`, "i").test(query);
  }
  return true;
}

function extractRoom(text) {
  const m = text.match(/\b(R[0-9]{3})\b/i) || text.match(/(?:示範)?課室\s*([A-Z]?[0-9]{2,3})/i);
  if (!m) return null;
  const raw = m[1].toUpperCase();
  return raw.startsWith("R") ? raw : `R${raw}`;
}

function wantsClassroom(text) {
  return /課室|课室|教室|classroom/i.test(text) || Boolean(extractRoom(text));
}

function wantsTeacher(text) {
  return /老師|教师|教師|先生|教授/.test(text);
}

function wantsOffice(text) {
  return /辦公室|办公室|office/i.test(text);
}

function wantsPickup(text) {
  return /上車點|上车点|網約車|网约车|打車|的士|上落客|pickup|pick-up/i.test(text);
}

function wantsParking(text) {
  return /車位|车位|停車場|停车场|parking|car park/i.test(text) || Boolean(extractBay(text));
}

function wantsRestroom(text) {
  return /洗手間|洗手间|廁所|厕所|男廁|女廁|lavatory|toilet|restroom/i.test(text);
}

function extractConnectorCode(text) {
  const named = text.match(/(?:升降機|升降机|扶手電梯|扶手电梯|樓梯|楼梯|斜道|斜坡|lift|escalator|ramp)\s*([LESR]\s*\d{1,3})/i);
  if (named) return named[1].replace(/\s+/g, "").toUpperCase();
  const code = text.match(/\b([LES]\d{1,3})\b/i);
  return code ? code[1].toUpperCase() : null;
}

function wantsRamp(text) {
  return /斜道|斜坡|ramp/i.test(text);
}

function wantsUnnamedConnector(text) {
  return !extractConnectorCode(text) && /升降機|升降机|扶手電梯|扶手电梯|樓梯|楼梯|lift|escalator|\bstairs?\b/i.test(text);
}

function restroomGender(text) {
  if (/男廁|男洗手間|男性|\bmale\b/i.test(text)) return "male";
  if (/女廁|女洗手間|女性|\bfemale\b/i.test(text)) return "female";
  return null;
}

export function findPlaces(venue, query, floorId = null) {
  const q = normalize(query).toLowerCase();
  if (!q) return [];
  const bay = extractBay(query);
  const connectorCode = extractConnectorCode(query);
  const unit = wantsClassroom(query) || connectorCode ? null : extractUnitNumber(query);
  const room = extractRoom(query);
  const scored = [];

  for (const place of venue.places) {
    if (floorId && place.floorId !== floorId) continue;
    if (wantsClassroom(query) && place.kind !== "classroom") continue;
    if (wantsPickup(query) && place.kind !== "pickup" && !bay && !unit) continue;
    if (wantsRestroom(query) && place.kind !== "amenity") continue;
    if (wantsRamp(query) && (place.kind !== "connector" || !/^R\d+$/i.test(place.connectorCode || ""))) continue;
    const gender = restroomGender(query);
    if (gender === "male" && place.kind === "amenity" && !/男|男性|\bmale\b/i.test(`${place.label} ${(place.aliases || []).join(" ")}`)) continue;
    if (gender === "female" && place.kind === "amenity" && !/女|女性|\bfemale\b/i.test(`${place.label} ${(place.aliases || []).join(" ")}`)) continue;
    let score = 0;
    const aliases = [place.label, ...(place.aliases || [])].map((a) => String(a).toLowerCase());
    if (unit) {
      // A typed shop number is exact. Do not let a shorter alias steal 「111」 as 「11」 or 「1」.
      score = Math.max(score, unitScore(place.unitNumber, unit));
    } else {
      if (aliases.some((a) => a === q)) score = 100;
      else if (aliases.some((a) => aliasContained(q, a))) score = 80;
    }
    if (bay && place.bay && bayMatches(place.bay, bay)) score = Math.max(score, 96);
    if (room && place.room && place.room.toUpperCase() === room) score = Math.max(score, 96);
    if (connectorCode && place.connectorCode && place.connectorCode === connectorCode) score = Math.max(score, 98);
    if (wantsRamp(query) && !connectorCode && place.kind === "connector" && /^R\d+$/i.test(place.connectorCode || "")) score = Math.max(score, 70);
    if (wantsOffice(query) && place.kind === "office") score = Math.max(score, 70);
    if (wantsPickup(query) && place.kind === "pickup") score = Math.max(score, 88);
    if (wantsParking(query) && !bay && place.kind === "parking-bay") score = Math.max(score, 60);
    if (wantsClassroom(query) && !room && place.kind === "classroom") score = Math.max(score, 60);
    if (wantsRestroom(query) && place.kind === "amenity") score = Math.max(score, gender ? 90 : 72);
    if (score) scored.push({ place, score });
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      (FLOOR_ORDER[a.place.floorId] ?? 9) - (FLOOR_ORDER[b.place.floorId] ?? 9) ||
      a.place.label.localeCompare(b.place.label, "zh"),
  );
  const best = scored.length ? scored[0].score : 0;
  return scored.filter((s) => s.score >= Math.max(60, best - 5) || s.score === best).map((s) => s.place);
}

function splitTrip(text) {
  const raw = normalize(text);
  const patterns = [
    /^(?:我(?:而家|現在)?(?:在|喺|位于|位於)|從|由)\s*(.+?)\s*(?:去|到|前往|去到)\s*(.+)$/i,
    /^(.+?)\s*(?:去|到|前往)\s*(.+)$/,
    /^(.+?)\s+to\s+(.+)$/i,
  ];
  for (const re of patterns) {
    const m = raw.match(re);
    if (m) return { startText: m[1].trim(), destText: m[2].trim() };
  }
  const destOnly = raw.match(/^(?:去|到|前往)\s*(.+)$/);
  if (destOnly) return { startText: "", destText: destOnly[1].trim() };
  return { startText: "", destText: raw };
}

function clarify(role, question, candidates = [], extra = {}) {
  return {
    status: "ambiguous",
    role,
    question,
    message: question,
    candidates,
    ...extra,
  };
}

function resolveSide(venue, text, role) {
  const floors = detectFloor(text);
  if (floors.length > 1) {
    return clarify(role, `「${text}」提到多於一層。你指的是哪一層？`, [], { needFloor: true, floors });
  }
  const floorId = floors.length === 1 ? floors[0] : null;

  if (wantsTeacher(text) && !wantsOffice(text)) {
    return clarify(
      role,
      "這個場館沒有教師對辦公室的目錄，不能猜老師在哪一間。請直接輸入辦公室位置，例如「2樓辦公室A」。",
      venue.places.filter((p) => p.kind === "office"),
      { needTypedOffice: true },
    );
  }

  if (wantsUnnamedConnector(text)) {
    return {
      status: "none",
      message: "請寫明升降機、扶手電梯或樓梯編號，例如「地下 升降機 L45」或「地下 樓梯 S2」。圖上的編號是按位置編的，不是現場指示牌，也沒有即時狀態。",
    };
  }

  const matches = findPlaces(venue, text, floorId);
  const floorOnly = floorId && !extractUnitNumber(text) && !extractBay(text) && !extractRoom(text)
    && !wantsOffice(text) && !wantsPickup(text) && !wantsParking(text) && !wantsClassroom(text)
    && stripFloorWords(text).replace(/我|在|喺|而家|現在|通道|位置/g, "").trim() === "";

  if (floorOnly) {
    const floor = venue.floors.find((f) => f.id === floorId);
    return clarify(
      role,
      `你只說了${floor.labelZh}。請在${floor.labelZh}平面圖上點選位置，不要用猜的。`,
      [],
      { needMap: true, floorId },
    );
  }

  if (!matches.length) {
    if (wantsClassroom(text)) {
      return {
        status: "none",
        message: `未能找到「${text}」。淘大商場公開資料沒有課室。可改用示範課室編號，例如「2樓示範課室 R201」。`,
      };
    }
    return {
      status: "none",
      message:
        role === "dest"
          ? `未能在圖上找到「${text}」。淘大商場公開資料沒有商戶名、真實車位編號、課室和教師辦公室目錄。請改用舖號、示範車位、示範課室，或直接輸入辦公室位置。`
          : `未能確定起點「${text}」。可以說樓層加舖號，或先選樓層再在地圖上點選。`,
    };
  }

  const floorsFound = [...new Set(matches.map((p) => p.floorId))];
  const rampMatches = matches.length > 0 && matches.every((p) => p.kind === "connector" && /^R\d+$/i.test(p.connectorCode || ""));
  if (rampMatches && matches.length > 1) {
    const ordered = [...matches].sort(
      (a, b) =>
        (FLOOR_ORDER[a.floorId] ?? 9) - (FLOOR_ORDER[b.floorId] ?? 9) ||
        Number(String(a.connectorCode).slice(1)) - Number(String(b.connectorCode).slice(1)),
    );
    return clarify(
      role,
      "圖上有多於一條斜道。編號是按樓層圖位置編的，不是現場指示牌，也沒有即時狀態。你指的是哪一條？",
      ordered,
    );
  }
  if (!floorId && !extractBay(text) && wantsParking(text) && floorsFound.length > 1) {
    return clarify(role, "示範車位在多於一層。這些編號不是真實車位。你要去哪一層的停車場？", [], {
      needFloor: true,
      floors: floorsFound,
    });
  }
  if (!floorId && floorsFound.length > 1 && matches[0].kind === "amenity") {
    return clarify(role, `「${text}」在多於一層都有。你要去哪一層的洗手間或育嬰室？`, [], {
      needFloor: true,
      floors: floorsFound,
    });
  }
  if (!floorId && floorsFound.length > 1) {
    const kind = matches[0].kind;
    const question =
      kind === "classroom"
        ? "公開資料沒有課室。請選擇一間示範課室；這些不是淘大商場的真實課室。"
        : kind === "parking-bay"
          ? "請選擇示範車位。這些編號不是真實車位。"
          : `「${text}」在多於一層出現。平面導航會停錯樓層，你要去哪一層？`;
    return clarify(role, question, matches);
  }

  const nodeCount = new Set(matches.map((p) => p.nodeId)).size;
  if (matches.length > 1 && nodeCount > 1) {
    const kind = matches[0].kind;
    const question =
      kind === "office"
        ? "2樓有多於一間辦公室，而且沒有機構名稱。你指的是哪一間？"
        : kind === "parking-bay"
          ? "請選擇示範車位編號。這些編號不是真實車位。"
          : kind === "classroom"
            ? "公開資料沒有課室。請選擇一間示範課室，這些不是淘大商場的真實課室。"
            : kind === "parking-area"
              ? "這一層有多於一個停車場範圍。你指的是哪一個？"
              : kind === "amenity"
                ? "這一層有多於一間洗手間或育嬰室。你指的是哪一間？"
                : kind === "connector" && matches.every((p) => /^R\d+$/i.test(p.connectorCode || ""))
                  ? "圖上有多於一條斜道。編號是按樓層圖位置編的，不是現場指示牌，也沒有即時狀態。你指的是哪一條？"
                  : `「${text}」對應多個位置，請選一個。`;
    return clarify(role, question, matches.slice(0, 24));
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

  if (trip.startText) result.start = resolveSide(venue, trip.startText, "start");
  else result.start = { status: "missing", message: "未說明起點。可以補一句你在哪，或先選樓層再在地圖上點選，也可以用定位後再選樓層。" };

  result.dest = resolveSide(venue, trip.destText, "dest");

  // A teacher name is not a start location. If the user already typed an office, keep that destination.
  if (trip.startText && wantsTeacher(trip.startText) && !wantsOffice(trip.startText) && result.dest?.status === "ok") {
    result.start = {
      status: "missing",
      message: "已找到你輸入的辦公室。老師姓名不能當作起點，也不能對到某一間辦公室。請再說你現在在哪，或先選樓層再點地圖。",
    };
  }

  if (result.dest.place?.source === "demo-overlay" || result.start?.place?.source === "demo-overlay") {
    result.notes.push("目的地或起點裏有示範紀錄，不是淘大商場的真實商戶、車位或課室。");
  }
  if (result.dest.place?.note) result.notes.push(result.dest.place.note);

  // Ask only one clarifying question, start first.
  if (result.start?.status === "ambiguous") {
    result.ok = false;
    result.clarify = result.start;
    result.message = result.start.question;
    return result;
  }
  if (result.dest?.status === "ambiguous") {
    result.ok = false;
    result.clarify = result.dest;
    result.message = result.dest.question;
    return result;
  }

  result.ok = result.dest.status === "ok" && (!trip.startText || result.start.status === "ok");
  if (!result.ok) result.message = result.dest.message || result.start.message;
  else if (result.start?.place) result.message = `起點：${result.start.place.label}。目的地：${result.dest.place.label}。`;
  else result.message = `目的地：${result.dest.place.label}。${result.start.message}`;
  return result;
}

/** Local language step: turn a sentence into floor-graph places. Routing stays separate. */

const AMOY_FLOORS = [
  { id: "G", labelZh: "地下", labelEn: "G/F", ordinal: 0 },
  { id: "1", labelZh: "1樓", labelEn: "1/F", ordinal: 1 },
  { id: "2", labelZh: "2樓", labelEn: "2/F", ordinal: 2 },
  { id: "3", labelZh: "3樓", labelEn: "3/F", ordinal: 3 },
  { id: "4", labelZh: "4樓", labelEn: "4/F", ordinal: 4 },
];

const FLOOR_ORDER = { G: 0, "1": 1, "2": 2, "3": 3, "4": 4 };

function floorList(venue) {
  return venue?.floors?.length ? venue.floors : AMOY_FLOORS;
}

function floorMentioned(text, floor, floors) {
  const label = foldName(floor.labelZh || "");
  const spoken = foldName(text);
  if (label && spoken.includes(label)) {
    const longer = floors.some((other) => other.id !== floor.id && other.labelZh && foldName(other.labelZh).includes(label) && spoken.includes(foldName(other.labelZh)));
    if (longer) return false;
    return true;
  }
  if (label === "地下" && /(地面|g\s*\/?\s*f|\bgf\b|0\s*樓)/i.test(spoken)) return true;
  if (label === "閣樓" && /mezzanine|\bm\/?f\b/i.test(spoken)) return true;
  const numbered = label.match(/^(\d+)樓$/);
  if (numbered) {
    const n = numbered[1];
    const zh = { 1: "一", 2: "二", 3: "三", 4: "四", 5: "五", 6: "六", 7: "七", 8: "八", 9: "九" }[n];
    const upper = floors.some((other) => foldName(other.labelZh || "") === `${n}樓上層` && spoken.includes(foldName(other.labelZh)));
    if (upper) return false;
    if (new RegExp(`(?<!\\d)${n}\\s*樓`).test(spoken)) return true;
    if (zh && new RegExp(`${zh}\\s*樓`).test(spoken)) return true;
    if (n === "2" && /兩\s*樓/.test(spoken)) return true;
    if (new RegExp(`${n}\\s*\\/\\s*f|\\b${n}f\\b`, "i").test(spoken)) return true;
  }
  if (floor.labelEn) {
    const raw = String(floor.labelEn).trim();
    const escaped = raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // A bare number is a place index, such as 女洗手間 1. It is a floor only with F.
    if (/^\d+$/.test(raw)) {
      if (escaped && new RegExp(`(^|[^a-z0-9])${escaped}\\s*(?:/\\s*f|f)(?![a-z0-9])`, "i").test(spoken)) return true;
    } else if (escaped && new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, "i").test(spoken)) {
      return true;
    }
  }
  return false;
}

export function detectFloor(text, venue = null) {
  const floors = floorList(venue);
  const hits = [];
  for (const floor of floors) {
    if (floorMentioned(text, floor, floors)) hits.push(floor.id);
  }
  return hits;
}

function floorOrder(venue, floorId) {
  const floor = floorList(venue).find((item) => item.id === floorId);
  if (floor && Number.isFinite(floor.ordinal)) return floor.ordinal;
  return FLOOR_ORDER[floorId] ?? 9;
}

function normalize(text) {
  return (text || "")
    .trim()
    .replace(/[，。！？、]/g, " ")
    .replace(/\s+/g, " ");
}

const SCRIPT_FOLD = {
  诚: "誠",
  书: "書",
  电: "電",
  楼: "樓",
  层: "層",
  间: "間",
  卫: "衛",
  厕: "廁",
  厅: "廳",
  场: "場",
  门: "門",
  号: "號",
  线: "線",
  铁: "鐵",
  车: "車",
  广: "廣",
  东: "東",
  湾: "灣",
  麦: "麥",
  当: "當",
  劳: "勞",
  儿: "兒",
  婴: "嬰",
  护: "護",
  圆: "圓",
  龙: "龍",
  总: "總",
};

const SCRIPT_FOLD_RE = new RegExp(`[${Object.keys(SCRIPT_FOLD).join("")}]`, "g");

export function foldName(text) {
  return String(text || "")
    .toLowerCase()
    .replace(SCRIPT_FOLD_RE, (ch) => SCRIPT_FOLD[ch] || ch);
}

function nameCore(text, venue = null) {
  const stripped = stripFloorWords(text, venue) || text;
  return foldName(stripped).replace(/\s+/g, " ").trim();
}

function aliasPrefix(query, alias, venue) {
  const q = nameCore(query, venue);
  const a = nameCore(alias, venue);
  if (!q || !a || q === a || !a.startsWith(q)) return false;
  const compact = q.replace(/\s+/g, "");
  if (/[\u4e00-\u9fff]/.test(q)) return compact.length >= 2;
  return compact.length >= 4;
}

function chineseCore(label, floorName) {
  const plain = floorName && String(label || "").startsWith(floorName) ? String(label).slice(floorName.length).trim() : String(label || "");
  if (!/[\u4e00-\u9fff]/.test(plain) || !/[A-Za-z]/.test(plain)) return "";
  const chinese = plain.replace(/\s+[A-Za-z].*$/, "").trim();
  return chinese && chinese !== plain ? chinese : "";
}

const OSM_MARK = /\s*[·•]\s*OSM\s*\d+\b/gi;

export function stripOsmMark(text) {
  return String(text || "")
    .replace(OSM_MARK, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function publicPlaceNote(note) {
  return String(note || "")
    .replace(/OpenStreetMap\s*節點\s*\d+/g, "OpenStreetMap")
    .replace(/節點\s*\d+/g, "OpenStreetMap")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function osmIdOf(place) {
  const fromLabel = String(place?.label || "").match(/OSM\s*(\d+)/i);
  if (fromLabel) return fromLabel[1];
  const fromId = String(place?.id || "").match(/^osm-(\d+)$/i);
  return fromId ? fromId[1] : "";
}

function floorNameOf(venue, place) {
  return (venue?.floors || []).find((item) => item.id === place?.floorId)?.labelZh || "";
}

function basePlaceName(venue, place) {
  const label = stripOsmMark(place?.label || "");
  if (!label) return "";
  const floorName = floorNameOf(venue, place);
  const chinese = chineseCore(label, floorName);
  if (chinese) return floorName ? `${floorName} ${chinese}` : chinese;
  return label;
}

function shortLandmarkName(venue, place) {
  const base = basePlaceName(venue, place);
  const floorName = floorNameOf(venue, place);
  if (floorName && base.startsWith(`${floorName} `)) return base.slice(floorName.length + 1);
  return base;
}

function placePoint(venue, place) {
  if (Number.isFinite(place?.x) && Number.isFinite(place?.y)) return { x: place.x, y: place.y };
  const node = (venue?.nodes || []).find((item) => item.id === place?.nodeId);
  if (node && Number.isFinite(node.x) && Number.isFinite(node.y)) return { x: node.x, y: node.y };
  return null;
}

function compassSide(dx, dy) {
  const angle = (Math.atan2(dx, dy) * 180) / Math.PI;
  const dirs = ["北", "東北", "東", "東南", "南", "西南", "西", "西北"];
  return `${dirs[Math.round(((angle + 360) % 360) / 45) % 8]}側`;
}

function nearbyLandmarks(venue, place, peerIds) {
  const origin = placePoint(venue, place);
  if (!origin) return [];
  const byName = new Map();
  for (const other of venue?.places || []) {
    if (!other || other.id === place.id || peerIds.has(other.id) || other.floorId !== place.floorId) continue;
    const name = shortLandmarkName(venue, other);
    if (!name) continue;
    const point = placePoint(venue, other);
    if (!point) continue;
    const dist = Math.hypot(point.x - origin.x, point.y - origin.y);
    const prev = byName.get(name);
    if (prev && prev.dist <= dist) continue;
    byName.set(name, {
      name,
      dist,
      side: compassSide(origin.x - point.x, origin.y - point.y),
      point,
    });
  }
  return [...byName.values()].sort((a, b) => a.dist - b.dist || a.name.localeCompare(b.name, "zh"));
}

function landmarkPhrase(venue, place, peers, depth) {
  const peerIds = new Set(peers.map((item) => item.id));
  const nearby = nearbyLandmarks(venue, place, peerIds);
  if (!nearby.length) return "";
  const parts = nearby.slice(0, depth).map((item) => `${item.name}${item.side}`);
  if (depth === 1) {
    const nearest = nearby[0];
    const ranked = peers
      .map((peer) => {
        const point = placePoint(venue, peer);
        return point ? { id: peer.id, dist: Math.hypot(point.x - nearest.point.x, point.y - nearest.point.y) } : null;
      })
      .filter(Boolean)
      .sort((a, b) => a.dist - b.dist);
    if (ranked[0]?.id === place.id && ranked[1] && ranked[1].dist - ranked[0].dist > 0.5) {
      return `${nearest.name}${nearest.side}，最近`;
    }
  }
  return parts.join("，");
}

function distinguishedPlaceName(venue, place, base, peers) {
  for (const depth of [1, 2, 3]) {
    const labels = peers.map((peer) => {
      const phrase = landmarkPhrase(venue, peer, peers, depth);
      return phrase ? `${base}（${phrase}）` : "";
    });
    if (labels.every(Boolean) && new Set(labels).size === labels.length) {
      const phrase = landmarkPhrase(venue, place, peers, depth);
      return `${base}（${phrase}）`;
    }
  }
  const osm = osmIdOf(place);
  return osm ? `${base}（OSM ${osm}）` : base;
}

function preferredPlaceName(venue, place) {
  const label = stripOsmMark(place?.label || "");
  if (!label) return "";
  const floorName = floorNameOf(venue, place);
  const chinese = chineseCore(label, floorName);
  if (!chinese) return label;
  const short = floorName ? `${floorName} ${chinese}` : chinese;
  const clash = (venue?.places || []).some((other) => {
    if (!other || other.id === place.id) return false;
    const otherLabel = stripOsmMark(other.label || "");
    const otherFloor = floorNameOf(venue, other);
    return chineseCore(otherLabel, otherFloor) === chinese || otherLabel === short;
  });
  return clash ? label : short;
}

export function readablePlaceLabel(venue, place) {
  if (place?.spokenLabel && venue?.labelsPrepared) return place.spokenLabel;
  const preferred = preferredPlaceName(venue, place);
  if (!preferred) return "";
  const peers = (venue?.places || []).filter((other) => other && preferredPlaceName(venue, other) === preferred);
  if (peers.length < 2) return preferred;
  return distinguishedPlaceName(venue, place, basePlaceName(venue, place) || preferred, peers);
}

export function prepareVenueLabels(venue) {
  if (!venue?.places) return venue;
  if (venue.labelsPrepared) return venue;
  for (const place of venue.places) {
    const osm = osmIdOf(place);
    const original = place.label;
    place.label = stripOsmMark(place.label);
    place.aliases = [...new Set((place.aliases || []).map((alias) => stripOsmMark(alias)).filter(Boolean))];
    if (original && original !== place.label && !place.aliases.includes(original)) place.aliases.push(original);
    if (osm && !place.aliases.includes(osm)) place.aliases.push(osm);
    if (place.note) place.note = publicPlaceNote(place.note);
  }
  const preferred = new Map();
  const groups = new Map();
  for (const place of venue.places) {
    const name = preferredPlaceName(venue, place);
    preferred.set(place.id, name);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(place);
  }
  for (const place of venue.places) {
    const name = preferred.get(place.id) || "";
    const peers = groups.get(name) || [];
    const shown = peers.length > 1 ? distinguishedPlaceName(venue, place, basePlaceName(venue, place) || name, peers) : name;
    place.spokenLabel = shown;
    if (shown && !place.aliases.includes(shown)) place.aliases.push(shown);
    if (name && !place.aliases.includes(name)) place.aliases.push(name);
  }
  venue.labelsPrepared = true;
  return venue;
}

function stripFloorWords(text, venue = null) {
  let cleaned = foldName(text);
  const labels = floorList(venue)
    .map((floor) => floor.labelZh)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  for (const label of labels) cleaned = cleaned.split(label).join(" ");
  return cleaned
    .replace(/地下|地面|閣樓|g\s*\/?\s*f|[0-9]\s*樓|[一二兩三四]\s*樓|[0-9]\s*\/\s*f/gi, " ")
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
  if (!alias || alias.length < 2 || !query.includes(alias)) return false;
  if (alias.length === 2 && query !== alias && !query.endsWith(alias) && !query.startsWith(alias)) return false;
  // 「九龍站總站」 must not match the shorter alias 「九龍站」.
  const at = query.indexOf(alias);
  const after = query.slice(at + alias.length);
  if (/[\u4e00-\u9fff]$/.test(alias) && /^[\u4e00-\u9fff]/.test(after)) return false;
  // 「Kowloon Station」 must not match 「Kowloon Station Terminus」.
  if (/[a-z0-9]$/i.test(alias) && /^\s+[a-z0-9]/i.test(after)) return false;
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
  const named = text.match(/(?:升降機|升降机|電梯|电梯|扶手電梯|扶手电梯|樓梯|楼梯|lift|escalator)\s*([LES]\s*\d{1,3})/i);
  if (named) return named[1].replace(/\s+/g, "").toUpperCase();
  const code = text.match(/\b([LES]\d{1,3})\b/i);
  return code ? code[1].toUpperCase() : null;
}

function wantsUnnamedConnector(text) {
  return !extractConnectorCode(text) && /升降機|升降机|電梯|电梯|扶手電梯|扶手电梯|樓梯|楼梯|lift|escalator|\bstairs?\b/i.test(text);
}

function restroomGender(text) {
  const spoken = foldName(text);
  if (/男廁|男洗手間|男性|\bmale\b/i.test(spoken)) return "male";
  if (/女廁|女洗手間|女性|\bfemale\b/i.test(spoken)) return "female";
  return null;
}

function restroomKind(place) {
  const text = `${place?.label || ""} ${(place?.aliases || []).join(" ")}`;
  if (/殘疾|傷殘|暢通易達|wheelchair/i.test(text)) return "accessible";
  if (/女性及男性|男女|unisex/i.test(text)) return "unisex";
  if (/女|女性|female/i.test(text)) return "female";
  if (/男|男性|male/i.test(text)) return "male";
  return "other";
}

export function groupRestroomChoices(places) {
  const groups = [
    { id: "female", title: "女性" },
    { id: "male", title: "男性" },
    { id: "accessible", title: "殘疾人士" },
    { id: "unisex", title: "女性及男性" },
    { id: "other", title: "其他洗手間" },
  ];
  return groups
    .map((group) => ({ ...group, places: (places || []).filter((place) => restroomKind(place) === group.id) }))
    .filter((group) => group.places.length);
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
    const gender = restroomGender(query);
    if (gender === "male" && place.kind === "amenity" && restroomKind(place) !== "male") continue;
    if (gender === "female" && place.kind === "amenity" && restroomKind(place) !== "female") continue;
    let score = 0;
    const foldedQuery = foldName(q);
    const aliases = [place.label, place.spokenLabel, readablePlaceLabel(venue, place), ...(place.aliases || [])].map((a) => foldName(a));
    if (unit) {
      // A typed shop number is exact. Do not let a shorter alias steal 「111」 as 「11」 or 「1」.
      score = Math.max(score, unitScore(place.unitNumber, unit));
    } else {
      if (aliases.some((a) => a === foldedQuery)) score = 100;
      else if (aliases.some((a) => aliasContained(foldedQuery, a))) score = 80;
      else if ([place.label, ...(place.aliases || [])].some((a) => aliasPrefix(query, a, venue))) score = 75;
    }
    if (bay && place.bay && bayMatches(place.bay, bay)) score = Math.max(score, 96);
    if (room && place.room && place.room.toUpperCase() === room) score = Math.max(score, 96);
    if (connectorCode && place.connectorCode && place.connectorCode === connectorCode) score = Math.max(score, 98);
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
      floorOrder(venue, a.place.floorId) - floorOrder(venue, b.place.floorId) ||
      a.place.label.localeCompare(b.place.label, "zh", { numeric: true }),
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
  // 「我在洗手間附近」 names where the person is. It is not a destination.
  const startOnly = raw.match(/^(?:我(?:而家|現在)?(?:在|喺|位于|位於)|從|由)\s*(.+)$/i);
  if (startOnly) return { startText: startOnly[1].trim(), destText: "" };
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

function rangeLandmark(text) {
  const raw = normalize(text);
  const patterns = [
    /^(?:我(?:而家|現在)?)?(?:在|喺)?\s*(.+?)\s*(?:附近|旁邊|隔離|對出|一帶|範圍)$/,
    /^(?:靠近|接近|近)\s*(.+)$/,
  ];
  for (const re of patterns) {
    const match = raw.match(re);
    if (match) return match[1].replace(/^(我|而家|現在|在|喺)\s*/, "").trim();
  }
  return null;
}

function venueName(venue) {
  return venue?.venue?.nameZh || "這個場館";
}

function isAmoy(venue) {
  return venue?.venue?.id === "78eda5e0-ac41-48c5-bd62-22d74e42c189" || venue?.venue?.nameZh === "淘大商場";
}

function connectorPrefix(text) {
  if (/扶手/.test(text)) return "E";
  if (/樓梯|楼梯/.test(text)) return "S";
  return "L";
}

function uniqueNamedConnector(venue, text, floorId) {
  const matches = findPlaces(venue, text, floorId).filter((place) => place.kind === "connector");
  const nodes = new Set(matches.map((place) => place.nodeId).filter(Boolean));
  if (matches.length && nodes.size === 1) return matches[0];
  return null;
}

function resolveUnnamedConnector(venue, text, role, floorId, spoken, nearby) {
  const prefix = connectorPrefix(text);
  const candidates = venue.places
    .filter((place) => place.kind === "connector" && (!floorId || place.floorId === floorId) && String(place.connectorCode || "").startsWith(prefix))
    .sort((a, b) => String(a.connectorCode || "").localeCompare(String(b.connectorCode || ""), "en", { numeric: true }));
  if (!candidates.length) {
    return {
      status: "none",
      message: nearby
        ? `${venueName(venue)}圖上沒有「${text}」。公開資料沒有這個位置，不能猜一個起點。`
        : `${venueName(venue)}圖上沒有「${text}」。公開資料沒有這個位置，不能猜一個點。`,
    };
  }
  if (!floorId && new Set(candidates.map((place) => place.floorId)).size > 1) {
    return clarify(role, nearby
      ? `「${spoken}」只說了附近範圍，而且這類設施在多於一層都有。你在哪一層？`
      : `「${text}」這類設施在多於一層都有。${role === "start" ? "你在哪一層？" : "你要去哪一層？"}`, [], {
      needFloor: true,
      floors: [...new Set(candidates.map((place) => place.floorId))],
    });
  }
  if (candidates.length > 1) {
    return clarify(
      role,
      nearby
        ? `「${spoken}」只說了附近範圍，這一層有多於一個相符位置。你靠近哪一個？編號是按樓層圖位置編的，不是現場指示牌。`
        : `「${text}」對應這一層多於一個位置。你指的是哪一個？編號是按樓層圖位置編的，不是現場指示牌。`,
      candidates,
    );
  }
  return { status: "ok", place: candidates[0] };
}

function resolveNearby(venue, text, role, floorId) {
  const landmark = rangeLandmark(text);
  if (!landmark) return null;
  const landmarkFloor = detectFloor(landmark, venue);
  const useFloor = floorId || (landmarkFloor.length === 1 ? landmarkFloor[0] : null);
  if (/升降機|升降机|電梯|电梯|扶手電梯|扶手电梯|樓梯|楼梯|lift|escalator/i.test(landmark) && !extractConnectorCode(landmark)) {
    const named = uniqueNamedConnector(venue, landmark, useFloor);
    if (named) return nearbyHit(venue, named, text);
    const asked = resolveUnnamedConnector(venue, landmark, role, useFloor, text, true);
    if (asked.status === "ok") return nearbyHit(venue, asked.place, text);
    return asked;
  }
  const query = stripFloorWords(landmark, venue) || landmark;
  const matches = findPlaces(venue, landmark, useFloor).length ? findPlaces(venue, landmark, useFloor) : findPlaces(venue, query, useFloor);
  if (!matches.length) {
    return {
      status: "none",
      message: `${venueName(venue)}圖上找不到「${landmark}」。公開資料沒有這個位置，不能用附近描述猜一個點。`,
    };
  }
  const floorsFound = [...new Set(matches.map((place) => place.floorId))];
  if (!useFloor && floorsFound.length > 1) {
    return clarify(role, `「${landmark}」在多於一層都有。你說的附近範圍在哪一層？`, [], { needFloor: true, floors: floorsFound });
  }
  const nodes = new Set(matches.map((place) => place.nodeId));
  if (matches.length > 1 && nodes.size > 1) {
    return clarify(role, `「${text}」只說了附近範圍，圖上有多於一個相符位置。你靠近哪一個？`, matches.slice(0, 24));
  }
  return nearbyHit(venue, matches[0], text);
}

function nearbyHit(venue, place, text) {
  return {
    status: "ok",
    place: {
      ...place,
      note: `起點或目的地按「${text}」對到圖上的${readablePlaceLabel(venue, place)}。這是附近範圍的對位，不是實地測量的精確位置。`,
    },
  };
}

function resolveSide(venue, text, role) {
  const floors = detectFloor(text, venue);
  if (floors.length > 1) {
    return clarify(role, `「${text}」提到多於一層。你指的是哪一層？`, [], { needFloor: true, floors });
  }
  const floorId = floors.length === 1 ? floors[0] : null;
  const nearby = resolveNearby(venue, text, role, floorId);
  if (nearby) return nearby;

  if (wantsTeacher(text) && !wantsOffice(text)) {
    return clarify(
      role,
      "這個場館沒有教師對辦公室的目錄，不能猜老師在哪一間。請直接輸入辦公室位置，例如「2樓辦公室A」。",
      venue.places.filter((p) => p.kind === "office"),
      { needTypedOffice: true },
    );
  }

  if (wantsUnnamedConnector(text)) {
    const named = uniqueNamedConnector(venue, text, floorId);
    if (named) return { status: "ok", place: named };
    return resolveUnnamedConnector(venue, text, role, floorId, text, false);
  }

  const matches = findPlaces(venue, text, floorId);
  const floorOnly = floorId && !extractUnitNumber(text) && !extractBay(text) && !extractRoom(text)
    && !wantsOffice(text) && !wantsPickup(text) && !wantsParking(text) && !wantsClassroom(text)
    && stripFloorWords(text, venue).replace(/我|在|喺|而家|現在|通道|位置/g, "").trim() === "";

  if (floorOnly) {
    const floor = venue.floors.find((f) => f.id === floorId);
    return clarify(
      role,
      `你只說了${floor.labelZh}這個範圍。請再說附近的舖、洗手間或入口，或在${floor.labelZh}平面圖上點選位置。不要用猜的。`,
      [],
      { needMap: true, floorId },
    );
  }

  if (!matches.length) {
    if (wantsClassroom(text)) {
      return {
        status: "none",
        message: isAmoy(venue)
          ? `未能找到「${text}」。淘大商場公開資料沒有課室。可改用示範課室編號，例如「2樓示範課室 R201」。`
          : `未能找到「${text}」。${venueName(venue)}公開資料沒有課室。`,
      };
    }
    return {
      status: "none",
      message:
        role === "dest"
          ? isAmoy(venue)
            ? `未能在圖上找到「${text}」。淘大商場公開資料沒有商戶名、真實車位編號、課室和教師辦公室目錄。請改用圖上有的位置，例如育嬰室、洗手間或升降機，或先選樓層再點地圖。`
            : `未能在${venueName(venue)}圖上找到「${text}」。可以改用圖上的商戶名、洗手間或入口，或先選樓層再點地圖。`
          : `未能確定起點「${text}」。可以說樓層，再加上附近的舖、洗手間或入口，或先選樓層再在地圖上點選。不需要知道舖號。`,
    };
  }

  const floorsFound = [...new Set(matches.map((p) => p.floorId))];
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
                : `「${text}」對應多個位置，請選一個。`;
    return clarify(role, question, matches.slice(0, 24));
  }

  return { status: "ok", place: matches[0], alternatives: matches.slice(1, 6) };
}

export function understand(venue, text) {
  prepareVenueLabels(venue);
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
    if (trip.startText) {
      result.start = resolveSide(venue, trip.startText, "start");
      result.dest = { status: "missing", message: "請說出目的地。可以說圖上的位置，例如「去萬寧」或「去洗手間」。" };
      result.ok = false;
      if (result.start.status === "ambiguous") {
        result.clarify = result.start;
        result.message = result.start.question;
        return result;
      }
      result.message = result.start.status === "ok"
        ? `起點：${readablePlaceLabel(venue, result.start.place)}。還需要目的地才能計算路線。`
        : result.start.message;
      return result;
    }
    result.ok = false;
    result.message = "請說出目的地。可以說圖上的位置，例如「去萬寧」或「去洗手間」。";
    return result;
  }

  if (trip.startText) result.start = resolveSide(venue, trip.startText, "start");
  else result.start = { status: "missing", message: "未說明起點。可以說你在哪一層、靠近哪個位置，或先選樓層再在地圖上點選。不需要知道舖號。" };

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
  for (const side of [result.start, result.dest]) {
    if (!side?.place?.note || !side.place.label) continue;
    const shown = readablePlaceLabel(venue, side.place);
    if (shown && shown !== side.place.label) side.place = { ...side.place, note: side.place.note.split(side.place.label).join(shown) };
  }
  if (result.dest.place?.note) result.notes.push(publicPlaceNote(result.dest.place.note));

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
  if (!result.ok) {
    result.message = result.start?.status === "none" || result.start?.status === "ambiguous"
      ? result.start.message || result.dest.message
      : result.dest.message || result.start.message;
  }
  else if (result.start?.place) result.message = `起點：${readablePlaceLabel(venue, result.start.place)}。目的地：${readablePlaceLabel(venue, result.dest.place)}。`;
  else result.message = `目的地：${readablePlaceLabel(venue, result.dest.place)}。${result.start.message}`;
  return result;
}

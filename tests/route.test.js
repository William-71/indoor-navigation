import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildIndex, planRoute } from "../src/route.js";
import { understand } from "../src/parse.js";
import { localToLonLat, snapToVenue, venueCenter } from "../src/locate.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const venue = JSON.parse(fs.readFileSync(path.join(root, "public/data/amoy-plaza.json"), "utf8"));
const index = buildIndex(venue);

function place(label) {
  const found = venue.places.find((p) => p.label === label);
  if (!found) throw new Error("missing place " + label);
  return found;
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function routeBetween(startLabel, destLabel, closed = []) {
  const start = place(startLabel);
  const dest = place(destLabel);
  const route = planRoute(index, start.nodeId, dest.nodeId, closed, { start: start.label, end: dest.label });
  assert(route.ok, `expected route ${startLabel} -> ${destLabel}: ${route.message || ""}`);
  assert(route.end.floorId === dest.floorId, `route must end on ${dest.label}`);
  assert(route.steps.some((s) => s.kind === "arrive" && s.text.includes(dest.label)), "arrival names the destination");
  return route;
}

const start = place("地下 128號舖");
const dest = place("2樓 140號舖");
const route = routeBetween(start.label, dest.label);
assert(route.floors.includes("G") && route.floors.includes("2"), "route should change floor");
assert(
  route.connectorsUsed.some((c) => c.kind === "lift" || c.kind === "escalator"),
  "preferred route should use a lift or escalator",
);
const floorChanges = route.steps.filter((s) => s.kind === "lift" || s.kind === "escalator" || s.kind === "stairs" || s.kind === "ramp");
assert(floorChanges.length >= 1, "each floor change should appear in the steps");
assert(
  floorChanges.every((s) => s.floorId !== s.toFloorId),
  "a vertical step should name two different floors",
);
if (route.floors.length > 2) {
  assert(floorChanges.length >= route.floors.length - 1, "a multi-floor ride should list each floor change");
}

const parsed = understand(venue, "我在地下128號舖，去2樓140號舖");
assert(parsed.ok, parsed.message);
assert(parsed.start.place.floorId === "G", "parsed start floor");
assert(parsed.dest.place.floorId === "2", "parsed dest floor");
assert(parsed.dest.place.unitNumber === "140", "parsed dest unit");

const ambiguous = understand(venue, "去140號舖");
assert(!ambiguous.ok, "ambiguous shop number must not be guessed");
assert(ambiguous.clarify?.candidates?.length >= 2, "ambiguous shop asks one clarifying question");
assert(ambiguous.message.includes("哪一層") || ambiguous.message.includes("樓層"), "clarifying question asks for the floor");

const bayQuery = understand(venue, "我在地下128號舖，去3樓 P301");
assert(bayQuery.ok, bayQuery.message);
assert(bayQuery.dest.place.kind === "parking-bay", "parking bay destination");
assert(bayQuery.dest.place.source === "demo-overlay", "bay numbers are demo records");
routeBetween("地下 128號舖", "3樓 示範車位 P301");

const pickupQuery = understand(venue, "我在地下128號舖，去網約車上車點");
assert(pickupQuery.ok, pickupQuery.message);
assert(pickupQuery.dest.place.kind === "pickup", "pickup destination");
routeBetween("地下 128號舖", "地下 上落客貨處（示範上車點）");

const roomQuery = understand(venue, "我在地下128號舖，去2樓示範課室 R201");
assert(roomQuery.ok, roomQuery.message);
assert(roomQuery.dest.place.kind === "classroom", "classroom destination");
assert(roomQuery.dest.place.source === "demo-overlay", "classrooms are demo records");
routeBetween("地下 128號舖", "2樓 示範課室 R201");

const classroomAsk = understand(venue, "去課室");
assert(!classroomAsk.ok && classroomAsk.clarify, "unspecified classroom asks which demo room");

const officeQuery = understand(venue, "我在地下128號舖，去2樓辦公室A");
assert(officeQuery.ok, officeQuery.message);
assert(officeQuery.dest.place.kind === "office", "typed office destination");
routeBetween("地下 128號舖", "2樓 辦公室 A");

const officeAsk = understand(venue, "去2樓辦公室");
assert(!officeAsk.ok && officeAsk.clarify, "office without a unit asks which office");

const teacherAsk = understand(venue, "找陳老師");
assert(!teacherAsk.ok, "teacher name must not invent an office");
assert((teacherAsk.message || "").includes("目錄"), "teacher query asks the user to type the office");

const floorOnly = understand(venue, "我在1樓，去2樓140號舖");
assert(!floorOnly.ok && floorOnly.clarify?.needMap, "floor-only start asks for a map point instead of guessing");

const used = route.connectorsUsed.find((c) => c.kind === "lift" || c.kind === "escalator");
const reroute = planRoute(index, start.nodeId, dest.nodeId, [used.id], { end: dest.label });
assert(reroute.ok, "route remains walkable after closing one connector");
assert(!reroute.connectorsUsed.some((c) => c.id === used.id), "closed connector must leave the route");
assert(reroute.end.floorId === "2", "reroute still ends on floor 2");

const liftsAndEsc = venue.connectors.filter((c) => c.kind === "lift" || c.kind === "escalator").map((c) => c.id);
const stairsOnly = planRoute(index, start.nodeId, dest.nodeId, liftsAndEsc, { end: dest.label });
assert(stairsOnly.ok, "stairs fallback must still be walkable");
assert(stairsOnly.connectorsUsed.some((c) => c.kind === "stairs"), "fallback should use stairs");
assert(stairsOnly.end.floorId === "2", "stairs fallback still ends on floor 2");
assert(!route.connectorsUsed.some((c) => c.kind === "stairs"), "preferred multi-floor route does not use stairs");
const oneFloorBay = routeBetween("地下 128號舖", "1樓 示範車位 P113");
assert(
  oneFloorBay.connectorsUsed.some((c) => c.kind === "lift" || c.kind === "escalator"),
  "a one-floor trip uses a lift or escalator when one can make that floor change",
);
assert(!oneFloorBay.connectorsUsed.some((c) => c.kind === "stairs"), "stairs stay unused while a lift or escalator is available");
const bayPlace = place("1樓 示範車位 P113");
const bayNode = venue.nodes.find((node) => node.id === bayPlace.nodeId);
assert(bayNode, "demo bay P113 has a graph node");
assert(Math.hypot(bayNode.x - bayPlace.x, bayNode.y - bayPlace.y) < 0.2, "the P113 route node sits on the marked bay");
assert(oneFloorBay.end.id === bayPlace.nodeId, "the P113 route ends on the bay node, not a shared parking point");
const bay114 = place("1樓 示範車位 P114");
assert(bay114.nodeId !== bayPlace.nodeId, "neighboring demo bays do not share one route node");

const center = venueCenter(venue);
const ll = localToLonLat(venue, center.x, center.y);
const inside = snapToVenue(venue, ll.lon, ll.lat);
assert(inside.inside && inside.near, "venue center snaps inside the mall");
const far = snapToVenue(venue, 114.17, 22.3);
assert(!far.near, "a point kilometres away must not snap to the venue");
const restroomAsk = understand(venue, "我在地下128號舖，去洗手間");
assert(!restroomAsk.ok && restroomAsk.clarify, "an unspecified restroom must ask which one");
assert(restroomAsk.clarify.needFloor && (restroomAsk.clarify.floors || []).length >= 2, "an unspecified restroom asks for the floor first");
assert((restroomAsk.message || "").includes("哪一層"), "restroom floor question asks which floor");
const male = understand(venue, "我在地下128號舖，去地下男廁");
assert(!male.ok && male.clarify, "several male restrooms on one floor must ask which one");
assert(male.clarify.candidates.every((p) => p.kind === "amenity" && /男/.test(p.label)), "male restroom choices stay on male lavatories");
assert(new Set(male.clarify.candidates.map((p) => p.label)).size === male.clarify.candidates.length, "restroom choices need distinct labels");
routeBetween("地下 128號舖", male.clarify.candidates[0].label);

const unnamedLift = understand(venue, "我在地下128號舖，去升降機");
assert(!unnamedLift.ok && (unnamedLift.message || "").includes("編號"), "an unnamed lift must ask for the connector code");
const namedLift = understand(venue, "我在地下128號舖，去地下升降機 L45");
assert(namedLift.ok, namedLift.message);
assert(namedLift.dest.place.connectorCode === "L45", "named lift resolves to the derived connector");
routeBetween("地下 128號舖", "地下 升降機 L45");
const liftFloorAsk = understand(venue, "去升降機 L45");
assert(!liftFloorAsk.ok && liftFloorAsk.clarify, "a lift named without a floor must ask which floor");
const unnamedStairs = understand(venue, "我在地下128號舖，去樓梯");
assert(!unnamedStairs.ok && (unnamedStairs.message || "").includes("編號"), "unnamed stairs must ask for the connector code");
const namedStairs = understand(venue, "我在地下128號舖，去地下樓梯 S2");
assert(namedStairs.ok, namedStairs.message);
const stairRoute = routeBetween("地下 128號舖", "地下 樓梯 S2");
assert(stairRoute.steps.some((s) => s.kind === "arrive" && s.text.includes("地下 樓梯 S2") && s.text.includes("這一層")), "stair arrival names the floor landing");
const parkingFloor = understand(venue, "我在地下128號舖，去車位");
assert(!parkingFloor.ok && parkingFloor.clarify?.needFloor, "parking without a floor or bay must ask which floor");
assert(!(parkingFloor.clarify.candidates || []).length, "parking floor question should not list every demo bay");
const alreadyThere = planRoute(index, start.nodeId, start.nodeId, [], { end: start.label });
assert(alreadyThere.ok && alreadyThere.walkMeters === 0 && alreadyThere.minutes === 0, "the same start and destination is a zero-length trip");
assert(alreadyThere.steps.length === 1 && alreadyThere.steps[0].text.includes("你已經在"), "same start and destination says the user is already there");
const liftLanding = routeBetween("地下 128號舖", "1樓 升降機 L31");
const liftLandingChanges = liftLanding.steps.filter((s) => s.toFloorId && s.toFloorId !== s.floorId);
assert(liftLandingChanges.length === 1, "a reachable lift landing one floor up should not ride past it and come back");
assert(liftLanding.end.floorId === "1", "lift landing route ends on floor 1");
const pocket = routeBetween("地下 128號舖", "1樓 229-231號舖");
assert(pocket.end.floorId === "1", "a shop whose lifts skip G/F still ends on floor 1");
assert(pocket.reason.includes("更少樓層轉換"), "an unavoidable transfer route says the graph has no fewer floor changes");

const loose = snapToVenue(venue, ll.lon, ll.lat, 240);
assert(!loose.near && !loose.accurateEnough, "a coarse geolocation fix must not place the user indoors");

const bayDigits = understand(venue, "我在地下128號舖，去車位301");
assert(bayDigits.ok, bayDigits.message);
assert(bayDigits.dest.place.bay === "P301", "車位301 resolves to the demo bay P301");
assert(bayDigits.dest.place.source === "demo-overlay", "numeric bay stays a demo record");

const english = understand(venue, "G/F 128 to 2/F 140");
assert(english.ok, english.message);
assert(english.start.place.floorId === "G" && english.dest.place.unitNumber === "140", "English floor trip resolves");

const shortNumber = understand(venue, "我在地下128號舖，去1樓111");
assert(shortNumber.dest?.place?.label !== "1樓 11號舖" && shortNumber.dest?.place?.label !== "1樓 1號舖", "111 must not match shop 11 or shop 1");
if (shortNumber.ok) {
  assert(String(shortNumber.dest.place.unitNumber).includes("111"), "1樓111 resolves only to a unit numbered 111");
}

const bare111 = understand(venue, "去111");
assert(!bare111.ok && bare111.clarify, "111 must ask when an exact shop and a ranged shop both match");
assert(
  (bare111.clarify.candidates || []).every((p) => String(p.unitNumber).includes("111")),
  "111 candidates stay on units numbered 111",
);
assert(
  !(bare111.clarify.candidates || []).some((p) => p.unitNumber === "11" || p.unitNumber === "1"),
  "111 must not offer shop 11 or shop 1",
);

const teacherOffice = understand(venue, "找陳老師，去2樓辦公室A");
assert(teacherOffice.dest?.place?.kind === "office", "typed office stays the destination");
assert(teacherOffice.start?.status !== "ok", "a teacher name is not treated as a start location");
assert(!(teacherOffice.message || "").includes("不能猜老師"), "typed office is not blocked by the teacher question");

assert(
  route.steps.some((s) => s.kind === "walk" && /升降機|扶手電梯|樓梯|斜道/.test(s.text) && /L\d+|E\d+|S\d+|R\d+/.test(s.text)),
  "walk steps name the connector the route actually uses",
);
assert(route.end.floorId === "2", "the default trip must end on floor 2");
assert(route.steps.some((s) => s.kind === "arrive" && s.text.includes("2樓 140號舖")), "arrival names 2樓 140號舖");
for (const connector of route.connectorsUsed) {
  assert(
    route.steps.some((s) => s.text.includes(connector.nameZh)),
    `steps must name ${connector.nameZh}`,
  );
}
assert(!route.connectorsUsed.some((c) => c.kind === "stairs"), "the default trip uses a lift or escalator while one is available");
const roomCats = new Set(["room", "theater", "foodservice", "office", "restroom.female", "restroom.male", "restroom.wheelchair", "restroom.unisex", "mothersroom"]);
function intermediateRooms(trip, startId, endId) {
  return trip.nodeIds
    .map((id) => venue.nodes.find((node) => node.id === id))
    .filter((node) => node && roomCats.has(node.category) && node.id !== startId && node.id !== endId);
}
assert(intermediateRooms(route, start.nodeId, dest.nodeId).length === 0, "the default shop trip stays on the corridor");
assert(route.steps.some((step) => step.kind === "walk" && /左轉|右轉|向後轉/.test(step.text) && /對出|轉角/.test(step.text)), "walk steps say where to turn");
const restroomRoute = routeBetween("地下 128號舖", "地下 洗手間(男性) 1");
const restroomTurns = restroomRoute.steps.filter((step) => step.kind === "walk" && /到.+?(左轉|右轉|向後轉)/.test(step.text));
assert(restroomTurns.length >= 3, "the restroom walk names each corridor turn, not only the last one");
assert(restroomTurns.some((step) => step.text.includes("114-115號舖對出")), "a restroom turn names the shop beside that corner");
assert(restroomTurns.every((step) => /對出|轉角/.test(step.text)), "each restroom turn says where to turn");
const officeRoute = routeBetween("地下 128號舖", "2樓 辦公室 A");
assert(
  officeRoute.steps.some((step) => step.kind === "walk" && step.floorId === "2" && /左轉|右轉|向後轉/.test(step.text)),
  "the office arrival walk says where to turn",
);
const classroomRoute = routeBetween("地下 128號舖", "2樓 示範課室 R201");
assert(
  classroomRoute.steps.filter((step) => step.kind === "walk" && /左轉|右轉|向後轉/.test(step.text)).length >= 2,
  "the classroom walk names the later corridor turn as well as the first one",
);
assert(intermediateRooms(oneFloorBay, start.nodeId, bayPlace.nodeId).length === 0, "the P113 trip stays on the corridor");
const pickupRoute = routeBetween("地下 128號舖", "地下 上落客貨處（示範上車點）");
assert(pickupRoute.floors.length === 1 && pickupRoute.floors[0] === "G", "the ground-floor pickup stays on the ground floor");
assert(intermediateRooms(pickupRoute, start.nodeId, place("地下 上落客貨處（示範上車點）").nodeId).length === 0, "the pickup trip stays on the corridor");

const liftIds = venue.connectors.filter((c) => c.kind === "lift").map((c) => c.id);
const escalatorWhenLiftsClosed = planRoute(index, start.nodeId, dest.nodeId, liftIds, { end: dest.label });
assert(escalatorWhenLiftsClosed.ok, "closing every lift still leaves a walkable route");
assert(
  escalatorWhenLiftsClosed.connectorsUsed.some((c) => c.kind === "escalator"),
  "with lifts closed, a multi-floor route should still be able to use an escalator",
);
assert(escalatorWhenLiftsClosed.end.floorId === "2", "escalator fallback still ends on floor 2");

const spanningEscalators = venue.connectors.filter((c) => c.kind === "escalator" && c.floors.includes("G") && c.floors.includes("1"));
assert(spanningEscalators.length >= 10, "escalators whose landings touch across G/F and 1/F should be usable");

console.log("route tests passed");
console.log("sample", route.steps.map((s) => s.text).join(" | "));
console.log("closed", used.nameZh, "->", reroute.connectorsUsed.map((c) => c.nameZh).join(", ") || "none");

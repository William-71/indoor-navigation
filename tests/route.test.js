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

const center = venueCenter(venue);
const ll = localToLonLat(venue, center.x, center.y);
const inside = snapToVenue(venue, ll.lon, ll.lat);
assert(inside.inside && inside.near, "venue center snaps inside the mall");
const far = snapToVenue(venue, 114.17, 22.3);
assert(!far.near, "a point kilometres away must not snap to the venue");

console.log("route tests passed");
console.log("sample", route.steps.map((s) => s.text).join(" | "));
console.log("closed", used.nameZh, "->", reroute.connectorsUsed.map((c) => c.nameZh).join(", ") || "none");

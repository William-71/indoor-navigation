import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildIndex, planRoute } from "../src/route.js";
import { understand } from "../src/parse.js";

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

const start = place("地下 128號舖");
const dest = place("2樓 140號舖");
const route = planRoute(index, start.nodeId, dest.nodeId, []);
assert(route.ok, "expected a walkable route");
assert(route.end.floorId === "2", "route must end on floor 2, not another floor with the same shop number");
assert(route.floors.includes("G") && route.floors.includes("2"), "route should change floor");
assert(
  route.connectorsUsed.some((c) => c.kind === "lift" || c.kind === "escalator"),
  "preferred route should use a lift or escalator: " + route.connectorsUsed.map((c) => c.nameZh).join(","),
);
assert(route.steps.some((s) => s.kind === "arrive" && s.text.includes("2樓 140號舖")), "arrival step names floor and unit");

const parsed = understand(venue, "我在地下128號舖，去2樓140號舖");
assert(parsed.ok, parsed.message);
assert(parsed.start.place.floorId === "G", "parsed start floor");
assert(parsed.dest.place.floorId === "2", "parsed dest floor");
assert(parsed.dest.place.unitNumber === "140", "parsed dest unit");

const ambiguous = understand(venue, "去140號舖");
assert(ambiguous.dest.status === "ambiguous", "shop 140 exists on more than one floor");

const usedLift = route.connectorsUsed.find((c) => c.kind === "lift" || c.kind === "escalator");
const reroute = planRoute(index, start.nodeId, dest.nodeId, [usedLift.id]);
assert(reroute.ok, "route remains walkable after closing one connector");
assert(!reroute.connectorsUsed.some((c) => c.id === usedLift.id), "closed connector must leave the route");

const liftsAndEsc = venue.connectors.filter((c) => c.kind === "lift" || c.kind === "escalator").map((c) => c.id);
const stairsOnly = planRoute(index, start.nodeId, dest.nodeId, liftsAndEsc);
assert(stairsOnly.ok, "stairs fallback must still be walkable");
assert(stairsOnly.connectorsUsed.some((c) => c.kind === "stairs"), "fallback should use stairs");
assert(stairsOnly.end.floorId === "2", "stairs fallback still ends on floor 2");

const bay = venue.places.find((p) => p.kind === "parking-bay");
const pickup = venue.places.find((p) => p.kind === "pickup");
const toBay = planRoute(index, pickup.nodeId, bay.nodeId, []);
assert(toBay.ok, "pickup to demo parking bay should be walkable");
assert(toBay.end.floorId === bay.floorId, "parking route ends on the bay floor");

console.log("route tests passed");
console.log("sample", route.steps.map((s) => s.text).join(" | "));
console.log("closed", usedLift.nameZh, "->", reroute.connectorsUsed.map((c) => c.nameZh).join(", ") || "none");
console.log("stairs fallback", stairsOnly.connectorsUsed.map((c) => c.nameZh).join(", "));

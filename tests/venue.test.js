import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildIndex, planRoute } from "../src/route.js";
import { understand } from "../src/parse.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ocean = JSON.parse(fs.readFileSync(path.join(root, "public/data/ocean-walk.json"), "utf8"));
const catalog = JSON.parse(fs.readFileSync(path.join(root, "public/data/venues.json"), "utf8"));
const amoy = JSON.parse(fs.readFileSync(path.join(root, "public/data/amoy-plaza.json"), "utf8"));

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

assert(ocean.venue.nameZh === "海趣坊", "Ocean Walk graph keeps the Lands venue name");
assert(ocean.floors.some((floor) => floor.labelZh === "地下") && ocean.floors.some((floor) => floor.labelZh === "1樓"), "Ocean Walk floors use plain floor names");
assert(ocean.places.some((place) => place.label === "1樓 萬寧" && place.source === "landsd"), "Mannings comes from the public unit name");
assert(!ocean.places.some((place) => /號舖/.test(place.label)), "Ocean Walk has no invented shop numbers");
assert(catalog.indoorVenues.some((venue) => venue.nameZh === "淘大商場"), "catalog includes Amoy Plaza");
assert(catalog.indoorVenues.some((venue) => venue.nameZh === "海趣坊"), "catalog includes Ocean Walk");
assert(!catalog.indoorVenues.some((venue) => /海港城|Harbour City/i.test(`${venue.nameZh} ${venue.nameEn}`)), "Harbour City is not in the Lands shopping list");
assert(catalog.outdoorPlaces.some((place) => place.nameZh === "海港城" && place.indoorMissing.includes("沒有")), "Harbour City record says the indoor map is missing");

const nearby = understand(amoy, "我在地下128號舖附近，去2樓140號舖");
assert(nearby.ok, nearby.message);
assert(nearby.start.place.label === "地下 128號舖", "a nearby shop phrase locates the mapped shop");

const missingShop = understand(amoy, "我在地下萬寧附近，去2樓140號舖");
assert(!missingShop.ok, "Amoy must not invent Mannings");
assert((missingShop.message || "").includes("找不到") || (missingShop.message || "").includes("沒有"), "missing landmark says what is absent");

const oceanTrip = understand(ocean, "我在1樓萬寧附近，去1樓7-11便利店");
assert(oceanTrip.ok, oceanTrip.message);
assert(oceanTrip.start.place.label === "1樓 萬寧", "plain shop name locates the start");
assert(oceanTrip.dest.place.label === "1樓 7-11便利店", "plain shop name locates the destination");
const index = buildIndex(ocean);
const route = planRoute(index, oceanTrip.start.place.nodeId, oceanTrip.dest.place.nodeId, [], {
  start: oceanTrip.start.place.label,
  end: oceanTrip.dest.place.label,
});
assert(route.ok, route.message || "Ocean Walk route should be walkable");
assert(route.steps.some((step) => step.kind === "arrive" && step.text.includes("1樓 7-11便利店")), "arrival names the mapped shop");

const exitAsk = understand(ocean, "我在出口附近，去1樓萬寧");
assert(!exitAsk.ok, "an exit that is not on the map must not be invented");
assert((exitAsk.message || "").includes("出口"), "missing exit is named");

const floorOnly = understand(ocean, "我在地下，去1樓萬寧");
assert(!floorOnly.ok && floorOnly.clarify?.needMap, "a floor range without a landmark does not guess a point");

console.log("venue tests passed");

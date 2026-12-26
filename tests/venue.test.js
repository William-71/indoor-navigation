import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildIndex, planRoute } from "../src/route.js";
import { detectFloor, groupRestroomChoices, prepareVenueLabels, readablePlaceLabel, understand } from "../src/parse.js";
import { floorPlaceCaption, floorViewBox, focusViewBox, layoutAskLabels, layoutFloorLabels, nearbyEscalatorName, placeLabel, separateRouteLabel, spreadAskPins, unitMapLabel, untangleAskLabels, wrapMapLabel } from "../src/map.js";
import { COMPACT_FLOOR_LIMIT, usesCompactFloorBar } from "../src/floors.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ocean = JSON.parse(fs.readFileSync(path.join(root, "public/data/ocean-walk.json"), "utf8"));
const catalog = JSON.parse(fs.readFileSync(path.join(root, "public/data/venues.json"), "utf8"));
const amoy = JSON.parse(fs.readFileSync(path.join(root, "public/data/amoy-plaza.json"), "utf8"));
const harbour = JSON.parse(fs.readFileSync(path.join(root, "public/data/harbour-city.json"), "utf8"));

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

assert(ocean.venue.nameZh === "海趣坊", "Ocean Walk graph keeps the Lands venue name");
assert(ocean.floors.some((floor) => floor.labelZh === "地下") && ocean.floors.some((floor) => floor.labelZh === "1樓"), "Ocean Walk floors use plain floor names");
assert(ocean.places.some((place) => place.label === "1樓 萬寧" && place.source === "landsd"), "Mannings comes from the public unit name");
assert(!ocean.places.some((place) => /號舖/.test(place.label)), "Ocean Walk has no invented shop numbers");
assert(catalog.indoorVenues.some((venue) => venue.nameZh === "淘大商場"), "catalog includes Amoy Plaza");
assert(catalog.indoorVenues.some((venue) => venue.nameZh === "海趣坊"), "catalog includes Ocean Walk");
assert(catalog.indoorVenues.some((venue) => venue.nameZh === "屯門時代廣場"), "catalog includes Trend Plaza");
assert(catalog.indoorVenues.some((venue) => venue.nameZh === "國際廣場"), "catalog includes I Square");
assert(catalog.indoorVenues.some((venue) => venue.nameZh === "佐敦薈"), "catalog includes JD Mall");
assert(catalog.indoorVenues.some((venue) => venue.nameZh === "展城館"), "catalog includes City Gallery");
assert(catalog.indoorVenues.some((venue) => venue.nameZh === "青年廣場"), "catalog includes Youth Square");
assert(catalog.indoorVenues.some((venue) => venue.nameZh === "德福廣場"), "catalog includes Telford Plaza so the page can say its units cannot be walked");
assert(catalog.indoorVenues.some((venue) => venue.nameZh === "長沙灣廣場"), "catalog includes Cheung Sha Wan Plaza");
assert(catalog.indoorVenues.some((venue) => venue.nameZh === "華懋荃灣廣場"), "catalog includes Chinachem Tsuen Wan Plaza");
assert(catalog.indoorVenues.some((venue) => venue.nameZh === "新領域廣場"), "catalog includes Grand City Plaza");
assert(catalog.indoorVenues.some((venue) => venue.nameZh === "都會廣場"), "catalog includes Citimark");
assert(catalog.indoorVenues.some((venue) => venue.nameZh === "屯門中央廣場"), "catalog includes Tuen Mun Central Square");
assert(catalog.indoorVenues.some((venue) => venue.nameZh === "名城"), "catalog includes Festival City");
assert(catalog.indoorVenues.some((venue) => venue.nameZh === "譽．港灣"), "catalog includes the Lands name for Mikiki");
assert(!catalog.indoorVenues.some((venue) => /太古城中心|又一城|圓方|奧海城|新城市廣場/.test(`${venue.nameZh} ${venue.nameEn}`)), "malls absent from the Lands indoor list are not added as indoor units");
for (const [file, name] of [
  ["cityplaza.json", "太古城中心"],
  ["times-square.json", "時代廣場"],
  ["new-town-plaza.json", "新城市廣場"],
  ["festival-walk.json", "又一城"],
  ["elements.json", "圓方"],
  ["olympian-city.json", "奧海城"],
  ["whampoa.json", "黃埔"],
]) {
  const graph = JSON.parse(fs.readFileSync(path.join(root, "public/data", file), "utf8"));
  assert(graph.venue.nameZh === name, `${name} path graph keeps the mall name`);
  assert(graph.nodes.length > 1 && graph.edges.length > 0, `${name} path graph keeps the source segments`);
  assert(!graph.units.some((unit) => unit.unitNumber), `${name} paths do not invent shop numbers`);
}
assert(catalog.indoorVenues.every((venue) => venue.nameZh || venue.nameEn), "every catalog venue keeps a source name");
assert(catalog.indoorVenues.some((venue) => venue.nameZh === "中環廣場"), "catalog includes Central Plaza");
assert(catalog.indoorVenues.some((venue) => venue.nameZh === "富利廣場"), "catalog includes Futura Plaza so the page can say its units cannot be walked");
assert(catalog.indoorVenues.filter((venue) => venue.nameZh === "恒成大廈").length === 2, "two Lands venues share the name 恒成大廈");
assert(!catalog.indoorVenues.some((venue) => /海港城|Harbour City/i.test(`${venue.nameZh} ${venue.nameEn}`)), "Harbour City is not in the Lands shopping list");
assert(harbour.venue.nameZh === "海港城", "Harbour City graph keeps the mall name");
assert(harbour.floors.map((floor) => floor.labelZh).join(",") === "地下,1樓,2樓,3樓", "Harbour City paths only name the floors present in the pedestrian network");
assert(harbour.places.some((place) => place.label === "地下 Van Cleef & Arpels" && place.source === "openstreetmap"), "a nearby OpenStreetMap shop is placed on the path map");
assert(harbour.places.some((place) => place.label.includes("北京樓") && place.floorId === "3" && place.source === "openstreetmap"), "Peking Garden is placed because its floor-3 point sits near a mapped path");
assert(harbour.places.some((place) => place.kind === "landmark" && /星光行/.test(place.label)), "a named pedestrian path can be used as a Harbour City place");
assert(!harbour.places.some((place) => /Gucci|Chanel|Uniqlo/.test(place.label)), "shops far from the mapped path, or without a usable floor, are not placed");
assert(!harbour.units.some((unit) => unit.unitNumber), "Harbour City paths do not invent shop numbers");

const landmarkTrip = understand(amoy, "我在1樓嬰兒護理室附近，去1樓 升降機 L1");
assert(landmarkTrip.ok, landmarkTrip.message);
const landmarkRoute = planRoute(buildIndex(amoy), landmarkTrip.start.place.nodeId, landmarkTrip.dest.place.nodeId, [], {
  start: landmarkTrip.start.place.label,
  end: landmarkTrip.dest.place.label,
});
assert(landmarkRoute.ok, landmarkRoute.message);
assert(
  landmarkRoute.steps.some((step) => step.kind === "walk" && step.text.includes("1樓 扶手電梯 E12對出左轉")),
  "the landmark walk names the escalator beside that turn",
);
assert(
  !landmarkRoute.steps.some((step) => step.kind === "walk" && /號舖/.test(step.text)),
  "the landmark walk does not name a shop unit number",
);
assert(
  landmarkRoute.steps.some((step) => step.kind === "walk" && step.text.startsWith("在 1樓 ")),
  "the landmark walk uses one floor name",
);
assert(
  !landmarkRoute.steps.some((step) => /1\/F|G\/F/.test(step.text)),
  "the landmark walk does not repeat the floor as 1/F",
);

const festival = JSON.parse(fs.readFileSync(path.join(root, "public/data/festival-walk.json"), "utf8"));
for (const [venue, name, dest] of [
  [amoy, "淘大商場", "1樓 升降機 L1"],
  [festival, "又一城", "低層地下一樓 Apple Store"],
]) {
  const atrium = understand(venue, `我在中庭附近，去${dest}`);
  assert(!atrium.ok, `${name} must not invent a 中庭`);
  assert((atrium.message || "").includes("找不到") || (atrium.message || "").includes("沒有"), `${name} says 中庭 is not on the map`);
  const escalator = understand(venue, `我在扶手電梯附近，去${dest}`);
  assert(!escalator.ok, `${name} escalator phrase must ask which one`);
  assert(escalator.clarify?.needFloor || (escalator.clarify?.candidates || []).length > 1, `${name} asks which escalator or which floor`);
}

const shop134 = amoy.units.find((unit) => unit.unitNumber === "134" && unit.floorId === "1");
assert(shop134, "Amoy map still has unit 134");
assert(unitMapLabel(shop134, amoy.places) === "134", "an unnamed Amoy shop keeps its unit number on the map");
const cinema = amoy.places.find((place) => place.label === "1樓 電影院");
assert(cinema && !/號舖/.test(cinema.label), "the cinema keeps its source name");
const escalatorE4 = amoy.places.find((place) => place.label === "1樓 扶手電梯 E4");
assert(nearbyEscalatorName(amoy, escalatorE4).includes("洗手間"), "escalator E4 can be told apart by the nearby restroom");
const escalatorE5 = amoy.places.find((place) => place.label === "1樓 扶手電梯 E5");
assert(nearbyEscalatorName(amoy, escalatorE5) === "", "an escalator with no named place within 8 m keeps its own label");
const festivalEscalator = festival.places.find((place) => place.label === "低層地下一樓 又一城扶手電梯 E11");
assert(nearbyEscalatorName(festival, festivalEscalator) === "", "又一城 does not guess a shop beside an escalator that is not nearby");
const festivalApple = festival.places.find((place) => place.label === "低層地下一樓 Apple Store");
const festivalTrip = planRoute(buildIndex(festival), festivalEscalator.nodeId, festivalApple.nodeId, [], {
  start: festivalEscalator.label,
  end: festivalApple.label,
});
assert(festivalTrip.ok, festivalTrip.message || "E11 to Apple Store should be walkable");
assert(festivalTrip.walkMeters === 41, "the E11 to Apple Store walk stays on the mapped 41 m path");
assert(
  festivalTrip.steps[0].text.includes("低層地下一樓 又一城扶手電梯 E11對出"),
  "the first step from E11 names E11, not the neighbouring escalator",
);
assert(!festivalTrip.steps[0].text.includes("E19"), "the first step from E11 does not send the walker to E19");

for (const [venue, name, dest] of [
  [amoy, "淘大商場", "1樓 升降機 L1"],
  [festival, "又一城", "低層地下一樓 Apple Store"],
]) {
  const restroom = understand(venue, `我在洗手間附近，去${dest}`);
  const exit = understand(venue, `我在出口附近，去${dest}`);
  if (name === "淘大商場") {
    assert(!restroom.ok && restroom.clarify?.needFloor, "Amoy restrooms are on more than one floor, so the page asks which floor");
    assert(!exit.ok, "Amoy must not invent an exit");
    assert((exit.message || "").includes("出口") && ((exit.message || "").includes("找不到") || (exit.message || "").includes("沒有")), "Amoy says the exit is not on the map");
  } else {
    assert(!restroom.ok, "Festival Walk must not invent a restroom");
    assert((restroom.message || "").includes("洗手間") && ((restroom.message || "").includes("找不到") || (restroom.message || "").includes("沒有")), "Festival Walk says the restroom is not on the map");
    assert(!exit.ok, "Festival Walk must not invent an exit");
    assert((exit.message || "").includes("出口") && ((exit.message || "").includes("找不到") || (exit.message || "").includes("沒有")), "Festival Walk says the exit is not on the map");
  }
}
const amoyGroundRestroom = understand(amoy, "我在地下洗手間附近，去1樓 升降機 L1");
assert(!amoyGroundRestroom.ok && (amoyGroundRestroom.clarify?.candidates || []).length > 1, "a ground-floor restroom phrase asks which restroom");

const bareRestroomStart = understand(amoy, "我在洗手間附近");
assert(!bareRestroomStart.ok, "a bare restroom start does not invent one restroom");
assert(bareRestroomStart.startText === "洗手間附近" && !bareRestroomStart.destText, "我在洗手間附近 is a start, not a destination");
assert(bareRestroomStart.clarify?.role === "start" && bareRestroomStart.clarify?.needFloor, "a bare restroom start asks which floor");
const groundRestroomStart = understand(amoy, "我在地下 洗手間附近");
assert(groundRestroomStart.startText === "地下 洗手間附近" && !groundRestroomStart.destText, "the floor choice keeps the restroom phrase as the start");
assert(groundRestroomStart.clarify?.role === "start" && (groundRestroomStart.clarify?.candidates || []).length > 1, "after the floor is chosen, the page asks which ground-floor restroom");
assert((groundRestroomStart.clarify?.candidates || []).every((place) => place.floorId === "G" && /洗手間/.test(place.label)), "ground-floor restroom choices stay on that floor");
const groundRestroomGroups = groupRestroomChoices(groundRestroomStart.clarify.candidates);
assert(groundRestroomGroups.map((group) => group.title).join(",") === "女性,男性,殘疾人士,女性及男性", "ground-floor restroom choices are grouped by type");
assert(groundRestroomGroups.find((group) => group.id === "female").places.length === 6, "all six mapped female restrooms stay in the female group");
assert(groundRestroomGroups.reduce((count, group) => count + group.places.length, 0) === 14, "grouping keeps every mapped ground-floor restroom");
const femaleOnly = understand(amoy, "去地下女廁");
assert((femaleOnly.clarify?.candidates || []).length === 6, "去地下女廁 lists the six mapped female restrooms");
assert((femaleOnly.clarify?.candidates || []).every((place) => /洗手間\(女性\)/.test(place.label) && !/女性及男性/.test(place.label)), "去地下女廁 does not mix in the unisex restroom");
const bareEscalatorStart = understand(amoy, "我在扶手電梯附近");
assert(bareEscalatorStart.startText === "扶手電梯附近" && !bareEscalatorStart.destText, "我在扶手電梯附近 is a start, not a destination");
assert(bareEscalatorStart.clarify?.role === "start" && bareEscalatorStart.clarify?.needFloor, "a bare escalator start asks which floor");
const bareBabyStart = understand(amoy, "我在嬰兒護理室附近");
assert(bareBabyStart.start?.status === "ok" && bareBabyStart.start.place.label === "1樓 嬰兒護理室", "the only mapped baby-care room becomes the start");
assert(!bareBabyStart.destText && bareBabyStart.dest?.status === "missing", "a baby-care start does not become the destination");
const nurseryStart = understand(amoy, "我在育嬰室附近");
assert(nurseryStart.start?.status === "ok" && nurseryStart.start.place.label === "1樓 嬰兒護理室", "育嬰室 matches the mapped 嬰兒護理室");
assert(nurseryStart.start.place.floorId === "1", "the baby-care start is on 1樓, so the map should open that floor");
const femaleToLift = understand(amoy, "我在女廁附近，去1樓 升降機 L1");
assert(femaleToLift.clarify?.role === "start" && femaleToLift.clarify?.needFloor, "a female-restroom start asks which floor");
assert(femaleToLift.dest?.place?.label === "1樓 升降機 L1", "the lift destination stays in the same sentence");
const groundFemale = understand(amoy, "我在地下 女廁附近，去1樓 升降機 L1");
assert((groundFemale.clarify?.candidates || []).length === 6, "underground female restrooms are the six mapped female rooms");
assert((groundFemale.clarify?.candidates || []).every((place) => /洗手間\(女性\)/.test(place.label) && !/女性及男性/.test(place.label)), "a female-restroom start does not offer male or unisex rooms");
const bareMale = understand(amoy, "我在男廁附近");
assert(bareMale.clarify?.role === "start" && bareMale.clarify?.needFloor && !bareMale.destText, "a bare male-restroom phrase is a start");
const groundMale = understand(amoy, "我在地下 男廁附近");
assert((groundMale.clarify?.candidates || []).length === 5, "underground male restrooms are the five mapped male rooms");
assert((groundMale.clarify?.candidates || []).every((place) => /洗手間\(男性\)/.test(place.label)), "a male-restroom start lists only male rooms");
const restroomToRestroom = understand(amoy, "我在洗手間附近，去洗手間");
assert(restroomToRestroom.startText === "洗手間附近" && restroomToRestroom.destText === "洗手間", "a restroom-to-restroom sentence keeps both ends");
assert(restroomToRestroom.clarify?.role === "start", "the start restroom is asked first");
const chosenStartStillNeedsDest = understand(amoy, "我在地下 洗手間(女性) 1，去洗手間");
assert(chosenStartStillNeedsDest.start?.place?.label === "地下 洗手間(女性) 1", "the chosen female restroom stays the start");
assert(chosenStartStillNeedsDest.clarify?.role === "dest" && chosenStartStillNeedsDest.clarify?.needFloor, "去洗手間 is still asked after the start is chosen");
const floor1Restroom = understand(amoy, "我在1樓洗手間附近，去1樓 升降機 L1");
assert((floor1Restroom.clarify?.candidates || []).length === 11, "1樓 asks among the eleven mapped restrooms");
assert(floor1Restroom.dest?.place?.label === "1樓 升降機 L1", "the 1樓 lift stays the destination");
const groundEscalators = understand(amoy, "我在地下 扶手電梯附近");
assert((groundEscalators.clarify?.candidates || []).map((place) => place.connectorCode).join(",") === "E2,E3,E4,E5,E6,E7,E8,E9,E12,E14,E16,E19", "ground-floor escalator choices stay in number order");
const bareLiftStart = understand(amoy, "我在升降機附近");
assert(bareLiftStart.clarify?.role === "start" && bareLiftStart.clarify?.needFloor, "我在升降機附近 asks which floor");
const groundLifts = amoy.places.filter((place) => place.kind === "connector" && place.floorId === "G" && String(place.connectorCode || "").startsWith("L"));
const groundLiftAsk = understand(amoy, "我在地下 升降機附近");
assert((groundLiftAsk.clarify?.candidates || []).length === groundLifts.length, "a ground-floor lift question lists every mapped ground lift");
assert((groundLiftAsk.clarify?.candidates || []).some((place) => place.label === "地下 升降機 L45"), "the ground-floor lift list includes 地下 升降機 L45");
assert((groundLiftAsk.clarify?.candidates || []).some((place) => place.label === "地下 升降機 L46"), "the ground-floor lift list includes 地下 升降機 L46");
const liftL45 = amoy.places.find((place) => place.label === "地下 升降機 L45");
const liftL1 = amoy.places.find((place) => place.label === "地下 升降機 L1");
assert(nearbyEscalatorName(amoy, liftL45).includes("洗手間"), "地下 升降機 L45 can be told apart by the nearby restroom");
assert(nearbyEscalatorName(amoy, liftL1) === "", "a lift with no named place within 8 m keeps its own label");
const appleStart = understand(festival, "我在Apple Store附近");
assert(appleStart.start?.place?.label === "低層地下一樓 Apple Store", "Apple Store matches the mapped Festival Walk shop");
assert(appleStart.start.place.floorId === "LG1", "the Apple Store start is on 低層地下一樓");
const appleToE11 = understand(festival, "我在低層地下一樓 Apple Store附近，去低層地下一樓 又一城扶手電梯 E11");
assert(appleToE11.ok && appleToE11.dest?.place?.label === "低層地下一樓 又一城扶手電梯 E11", "the Festival Walk sentence keeps E11 as the destination");
const appleToE11Route = planRoute(buildIndex(festival), appleToE11.start.place.nodeId, appleToE11.dest.place.nodeId, [], {
  start: appleToE11.start.place.label,
  end: appleToE11.dest.place.label,
});
assert(appleToE11Route.ok && appleToE11Route.end.id === appleToE11.dest.place.nodeId, "the Festival Walk route ends on E11");
assert(appleToE11Route.steps.at(-1).text.includes("低層地下一樓 又一城扶手電梯 E11"), "the last Festival Walk step names E11");
const restroomDest = understand(amoy, "去洗手間");
assert(!restroomDest.ok && restroomDest.clarify?.role === "dest" && restroomDest.clarify?.needFloor, "去洗手間 still asks which restroom destination");
const missingStartExit = understand(amoy, "我在出口附近");
assert(!missingStartExit.ok && missingStartExit.start?.status === "none", "a bare exit start does not invent an exit");
assert((missingStartExit.message || "").includes("出口") && ((missingStartExit.message || "").includes("找不到") || (missingStartExit.message || "").includes("沒有")), "Amoy says a bare exit start is not on the map");
const festivalBareRestroom = understand(festival, "我在洗手間附近");
assert(!festivalBareRestroom.ok && festivalBareRestroom.start?.status === "none", "Festival Walk does not invent a restroom start");
assert((festivalBareRestroom.message || "").includes("洗手間"), "Festival Walk says a bare restroom start is not on the map");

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

const harbourTrip = understand(harbour, "我在地下 Van Cleef & Arpels，去地下 Piaget");
assert(harbourTrip.ok, harbourTrip.message);
assert(harbourTrip.start.place.label === "地下 Van Cleef & Arpels", "plain shop name locates the Harbour City start");
assert(harbourTrip.dest.place.label === "地下 Piaget", "plain shop name locates the Harbour City destination");
const harbourRoute = planRoute(buildIndex(harbour), harbourTrip.start.place.nodeId, harbourTrip.dest.place.nodeId, [], {
  start: harbourTrip.start.place.label,
  end: harbourTrip.dest.place.label,
});
assert(harbourRoute.ok, harbourRoute.message || "Harbour City route should follow the mapped paths");
assert(harbourRoute.steps.some((step) => step.kind === "arrive" && step.text.includes("地下 Piaget")), "Harbour City arrival names the mapped shop");

const harbourNearby = understand(harbour, "我在地下 Hermès 附近，去地下 Van Cleef & Arpels");
assert(harbourNearby.ok, harbourNearby.message);
assert(harbourNearby.start.place.label === "地下 Hermès", "a nearby Harbour City phrase locates the mapped shop without a shop number");
const harbourNearbyRoute = planRoute(buildIndex(harbour), harbourNearby.start.place.nodeId, harbourNearby.dest.place.nodeId, [], {
  start: harbourNearby.start.place.label,
  end: harbourNearby.dest.place.label,
});
assert(harbourNearbyRoute.ok, harbourNearbyRoute.message || "nearby Harbour City route should follow the mapped paths");
assert(harbourNearbyRoute.end.id === harbourNearby.dest.place.nodeId, "the Harbour City route ends at 地下 Van Cleef & Arpels");
const harbourNodeIds = new Set(harbour.nodes.map((node) => node.id));
assert(harbourNearbyRoute.nodeIds.length > 1, "the nearby Harbour City route has path nodes");
assert(harbourNearbyRoute.nodeIds.every((id) => harbourNodeIds.has(id)), "the nearby Harbour City route only uses mapped path nodes");
assert(harbourNearbyRoute.edges.every((edge) => harbourNodeIds.has(edge.from) && harbourNodeIds.has(edge.to)), "each drawn Harbour City route segment joins mapped path nodes");
assert(harbourNearbyRoute.floors.every((floor) => floor === "G"), "the shorter Harbour City route stays on the ground and uses the mapped street path");
assert(harbourNearbyRoute.connectorsUsed.length === 0, "the street route does not climb the four lifts");
assert(harbourNearbyRoute.walkMeters < 120, "the outdoor ground route is shorter than the earlier four-lift route");
assert(harbour.nodes.some((node) => harbourNearbyRoute.nodeIds.includes(node.id) && node.outdoor), "the route uses an outdoor path node from the pedestrian network");
assert(harbour.nodes.some((node) => harbourNearbyRoute.nodeIds.includes(node.id) && String(node.label || "").includes("廣東道")), "the shorter route walks the mapped 廣東道 path");

const peking = understand(harbour, "我在3樓北京樓附近，去3樓 星光行扶手電梯 E22");
assert(peking.ok, peking.message);
assert(peking.start.place.label.includes("北京樓"), "nearby Peking Garden locates the floor-3 point");
const pekingRoute = planRoute(buildIndex(harbour), peking.start.place.nodeId, peking.dest.place.nodeId, [], {
  start: peking.start.place.label,
  end: peking.dest.place.label,
});
assert(pekingRoute.ok, pekingRoute.message || "Peking Garden route should follow the mapped paths");

const harbourMissing = understand(harbour, "去 Gucci");
assert(!harbourMissing.ok, "a shop far from the mapped path is not invented");
assert((harbourMissing.message || "").includes("Gucci"), "missing Harbour City shop is named");

for (const [file, query] of [
  ["cityplaza.json", "我在地下 誠品書店 the eslite bookstore附近，去地下 扶手電梯 E1"],
  ["cityplaza.json", "我在誠品書店附近，去潮庭"],
  ["times-square.json", "我在地庫一層 扶手電梯 E1附近，去地庫一層 樓梯 S1"],
  ["new-town-plaza.json", "我在2樓 扶手電梯 E1附近，去2樓 扶手電梯 E2"],
  ["new-town-plaza.json", "我在3樓 一期路徑 1 這端附近，去3樓 一期路徑 1 那端"],
  ["new-town-plaza.json", "我在2樓 一期樓梯 S1附近，去3樓 一期樓梯 S4"],
  ["festival-walk.json", "我在低層地下一樓 Apple Store附近，去低層地下一樓 麥當勞 McDonald's"],
  ["festival-walk.json", "我在Apple Store附近，去麥當勞"],
  ["elements.json", "我在圓方地下附近，去地下 九龍站總站（九龍站西北側）"],
  ["olympian-city.json", "我在高層地下 Moshi Ron附近，去高層地下 The Korner"],
  ["olympian-city.json", "我在地下 麥當勞 McDonald's附近，去平台 奧海城三期"],
  ["whampoa.json", "我在1樓 茶木 TeaWood附近，去1樓 升降機 L1"],
]) {
  const graph = JSON.parse(fs.readFileSync(path.join(root, "public/data", file), "utf8"));
  const trip = understand(graph, query);
  assert(trip.ok, trip.message || query);
  const route = planRoute(buildIndex(graph), trip.start.place.nodeId, trip.dest.place.nodeId, [], {
    start: trip.start.place.label,
    end: trip.dest.place.label,
  });
  assert(route.ok, route.message || query);
}

const newTown = JSON.parse(fs.readFileSync(path.join(root, "public/data/new-town-plaza.json"), "utf8"));
assert(newTown.places.some((place) => place.label === "3樓 一期路徑 1 這端" && place.source === "openstreetmap"), "Phase 1 path ends come from OpenStreetMap");
assert(newTown.venue.graphNote.includes("一期和第三期"), "the page says the Phase 1 and Phase 3 paths are separate");
assert(newTown.venue.graphNote.includes("12 米內"), "the page says no Phase 1 shop sits within 12 m of a drawn path");
assert(!newTown.places.some((place) => /麥當勞|Apple Store|萬寧/.test(place.label)), "Phase 1 shops without a usable floor and path snap are not placed");
const splitTown = understand(newTown, "我在2樓 扶手電梯 E1附近，去3樓 一期路徑 1 這端");
assert(splitTown.ok, splitTown.message);
const splitRoute = planRoute(buildIndex(newTown), splitTown.start.place.nodeId, splitTown.dest.place.nodeId, [], {
  start: splitTown.start.place.label,
  end: splitTown.dest.place.label,
});
assert(!splitRoute.ok, "Phase 3 and Phase 1 paths are not joined");
const splitPaths = understand(newTown, "我在3樓 一期路徑 1 這端附近，去3樓 一期路徑 2 這端");
assert(splitPaths.ok, splitPaths.message);
const splitPathRoute = planRoute(buildIndex(newTown), splitPaths.start.place.nodeId, splitPaths.dest.place.nodeId, [], {
  start: splitPaths.start.place.label,
  end: splitPaths.dest.place.label,
});
assert(!splitPathRoute.ok, "separate Phase 1 path groups are not joined");
const timesSquare = JSON.parse(fs.readFileSync(path.join(root, "public/data/times-square.json"), "utf8"));
assert(timesSquare.floors.every((floor) => ["B2", "B1", "G"].includes(floor.id)), "Times Square still has no floor above the ground");
assert(timesSquare.venue.graphNote.includes("OpenStreetMap"), "Times Square says the upper floors have no walkable OpenStreetMap path");

const stackedFloors = {
  floors: [
    { id: "2", labelZh: "2樓", labelEn: "2" },
    { id: "22", labelZh: "22樓", labelEn: "22" },
  ],
};
assert(detectFloor("22樓 升降機 L1", stackedFloors).join(",") === "22", "22樓 does not also count as 2樓");
assert(detectFloor("2樓 斜道 R1", stackedFloors).join(",") === "2", "2樓 still matches its own label");
assert(detectFloor("22 樓", stackedFloors).join(",") === "22", "a spaced 22 樓 does not count as 2樓");
const apmFloors = {
  floors: [
    { id: "LG", labelZh: "LG樓", labelEn: "LG" },
    { id: "1", labelZh: "1樓", labelEn: "1" },
  ],
};
assert(detectFloor("LG樓 女洗手間 1", apmFloors).join(",") === "LG", "女洗手間 1 on LG樓 does not also count as 1樓");
assert(detectFloor("1樓 莎莎", apmFloors).join(",") === "1", "1樓 still matches the APM first floor");
assert(detectFloor("1/F 莎莎", apmFloors).join(",") === "1", "1/F still matches the APM first floor");

const cityplaza = JSON.parse(fs.readFileSync(path.join(root, "public/data/cityplaza.json"), "utf8"));
const eslitePlain = understand(cityplaza, "我在地下 誠品書店附近，去地下 扶手電梯 E1");
assert(eslitePlain.ok && eslitePlain.start.place.label === "地下 誠品書店 the eslite bookstore", "誠品書店 matches the mapped Cityplaza shop");
assert(readablePlaceLabel(cityplaza, eslitePlain.start.place) === "地下 誠品書店", "the unique Chinese shop name is shown without the English alias");
assert((eslitePlain.message || "").includes("地下 誠品書店") && !(eslitePlain.message || "").includes("eslite"), "the route message keeps the readable Chinese start name");
const esliteShort = understand(cityplaza, "我在地下诚品附近，去地下扶手电梯");
assert(!esliteShort.ok && esliteShort.start?.place?.label === "地下 誠品書店 the eslite bookstore", "诚品 matches the mapped 誠品書店");
assert(esliteShort.clarify?.role === "dest" && (esliteShort.clarify.candidates || []).some((place) => place.label === "地下 扶手電梯 E1"), "地下扶手电梯 asks which mapped ground-floor escalator");
assert((esliteShort.clarify.candidates || []).every((place) => place.floorId === "G" && String(place.connectorCode || "").startsWith("E")), "the escalator choices stay on the named floor");
const harbourShort = understand(harbour, "我在 Hermès 附近，去 Van Cleef");
assert(harbourShort.ok && harbourShort.start.place.label === "地下 Hermès" && harbourShort.dest.place.label === "地下 Van Cleef & Arpels", "Van Cleef matches the one mapped Harbour City shop");
const festivalPlain = understand(festival, "我在 Apple Store 附近，去扶手電梯");
assert(!festivalPlain.ok && festivalPlain.start?.place?.label === "低層地下一樓 Apple Store", "Apple Store stays the Festival Walk start");
assert(festivalPlain.clarify?.role === "dest" && festivalPlain.clarify.needFloor, "去扶手電梯 asks which floor when several floors have escalators");
const harbourMissingShort = understand(harbour, "去 Van");
assert(!harbourMissingShort.ok, "a short fragment does not invent a Harbour City shop");
const cha = cityplaza.places.find((place) => place.label === "1樓 潮庭 Chiuchow Garden");
assert(readablePlaceLabel(cityplaza, cha) === "1樓 潮庭", "潮庭 is shown in Chinese when that name is unique");

const simplifiedRestroom = understand(amoy, "我在洗手间附近");
assert(simplifiedRestroom.clarify?.needFloor, "洗手间 asks which floor, the same as 洗手間");
assert((simplifiedRestroom.clarify.floors || []).join(",") === "G,1,2" || ["G", "1", "2"].every((floor) => (simplifiedRestroom.clarify.floors || []).includes(floor)), "simplified restroom floors stay the mapped restroom floors");
const simplifiedBaby = understand(amoy, "我在婴儿护理室附近");
assert(simplifiedBaby.start?.place?.label === "1樓 嬰兒護理室", "婴儿护理室 matches the mapped 嬰兒護理室");
const simplifiedLift = understand(amoy, "我在电梯附近");
assert(simplifiedLift.clarify?.needFloor && simplifiedLift.clarify.role === "start", "电梯 asks which floor, the same as the mapped lifts");
assert(!(simplifiedLift.message || "").includes("找不到"), "电梯 is not treated as a missing place");
const simplifiedFemale = understand(amoy, "我在1樓女洗手间附近");
assert((simplifiedFemale.clarify?.candidates || []).length > 0, "1樓女洗手间 lists mapped female restrooms");
assert((simplifiedFemale.clarify?.candidates || []).every((place) => /洗手間\(女性\)/.test(place.label)), "女洗手间 does not mix in male or accessible restrooms");
const festivalSimplified = understand(festival, "我在 Apple Store 附近，去扶手电梯");
assert(festivalSimplified.start?.place?.label === "低層地下一樓 Apple Store", "Apple Store stays the start for the simplified escalator query");
assert(festivalSimplified.clarify?.role === "dest" && festivalSimplified.clarify.needFloor, "扶手电梯 asks which floor");
const olympian = JSON.parse(fs.readFileSync(path.join(root, "public/data/olympian-city.json"), "utf8"));
const olympianSimplified = understand(olympian, "我在高层地下 Moshi Ron附近，去高层地下 The Korner");
assert(olympianSimplified.ok && olympianSimplified.start.place.label === "高層地下 Moshi Ron" && olympianSimplified.dest.place.label === "高層地下 The Korner", "高层地下 names the same mapped floor as 高層地下");

const elements = JSON.parse(fs.readFileSync(path.join(root, "public/data/elements.json"), "utf8"));
const terminusAsk = understand(elements, "我在圓方地下附近，去九龍站總站");
assert(!terminusAsk.ok && terminusAsk.clarify?.role === "dest", "九龍站總站 asks which mapped terminus point");
const terminusLabels = (terminusAsk.clarify.candidates || []).map((place) => readablePlaceLabel(elements, place));
assert(terminusLabels.length === 8, "Elements lists the eight mapped terminus points");
assert(new Set(terminusLabels).size === terminusLabels.length, "each terminus choice has its own readable name");
assert(terminusLabels.every((label) => label.startsWith("地下 九龍站總站") && !/OSM|\d{6,}/.test(label)), "terminus choices keep the readable name and do not show an OSM id");
assert(terminusLabels.some((label) => /九龍站|漾日居|圓方地下/.test(label)), "duplicate terminus points are told apart by a nearby mapped landmark");
const terminusPick = terminusAsk.clarify.candidates.find((place) => place.id === "osm-10797096818");
const terminusShown = readablePlaceLabel(elements, terminusPick);
const terminusTrip = understand(elements, `我在圓方地下附近，去${terminusShown}`);
assert(terminusTrip.ok && terminusTrip.dest.place.id === "osm-10797096818", "the landmark name selects that one mapped terminus point");
assert(readablePlaceLabel(elements, terminusTrip.dest.place) === terminusShown, "the destination keeps the landmark name");
assert(!(terminusTrip.notes || []).some((note) => /OSM\s*\d+|節點\s*\d+/.test(note)), "the Elements note does not print an OpenStreetMap node number");
const terminusRoute = planRoute(buildIndex(elements), terminusTrip.start.place.nodeId, terminusTrip.dest.place.nodeId, [], {
  start: readablePlaceLabel(elements, terminusTrip.start.place),
  end: terminusShown,
});
assert(terminusRoute.ok, terminusRoute.message || "the named terminus point should route");
assert(terminusRoute.steps.some((step) => step.kind === "arrive" && step.text.includes(terminusShown) && !/OSM|\d{6,}/.test(step.text)), "arrival names the terminus without an OSM id");

for (const file of ["elements.json", "olympian-city.json", "cityplaza.json", "festival-walk.json", "new-town-plaza.json", "whampoa.json"]) {
  const graph = JSON.parse(fs.readFileSync(path.join(root, "public/data", file), "utf8"));
  prepareVenueLabels(graph);
  assert(graph.places.every((place) => !/OSM\s*\d+/.test(place.label) && !/OSM\s*\d+/.test(place.spokenLabel || "")), `${file} labels do not show OSM ids`);
  assert(graph.places.every((place) => !/節點\s*\d+/.test(place.note || "")), `${file} notes do not print OpenStreetMap node numbers`);
}
const olympianPlain = understand(olympian, "我在 Moshi Ron 附近，去 The Korner");
assert(olympianPlain.ok && !(olympianPlain.notes || []).some((note) => /節點\s*\d+/.test(note)), "Olympian City notes say OpenStreetMap without a node number");
const olympianStart = olympian.nodes.find((node) => node.id === olympianPlain.start.place.nodeId);
const olympianEnd = olympian.nodes.find((node) => node.id === olympianPlain.dest.place.nodeId);
const olympianOutline = olympian.outlines.find((outline) => outline.floorId === "UG");
const olympianXs = olympianOutline.rings[0].exterior.map((point) => point[0]);
const olympianYs = olympianOutline.rings[0].exterior.map((point) => point[1]);
const olympianStay = {
  left: Math.min(...olympianXs),
  right: Math.max(...olympianXs),
  top: olympian.bounds.maxY + olympian.bounds.minY - Math.max(...olympianYs),
  bottom: olympian.bounds.maxY + olympian.bounds.minY - Math.min(...olympianYs),
};
const olympianFont = 4.39;
const olympianY = (node) => olympian.bounds.maxY + olympian.bounds.minY - node.y;
const olympianPin = (node) => {
  const y = olympianY(node);
  return { left: node.x - 4.6, right: node.x + 4.6, top: y - 4.6, bottom: y + 4.6 };
};
const olympianRouteBoxes = [];
const olympianSteps = Math.max(1, Math.ceil(Math.hypot(olympianEnd.x - olympianStart.x, olympianEnd.y - olympianStart.y) / 2.4));
for (let step = 0; step <= olympianSteps; step += 1) {
  const t = step / olympianSteps;
  const x = olympianStart.x + (olympianEnd.x - olympianStart.x) * t;
  const y = olympianY({ y: olympianStart.y + (olympianEnd.y - olympianStart.y) * t });
  olympianRouteBoxes.push({ left: x - 1.7, right: x + 1.7, top: y - 1.7, bottom: y + 1.7 });
}
const olympianOccupied = [olympianPin(olympianStart), olympianPin(olympianEnd), ...olympianRouteBoxes];
const olympianStartCaption = wrapMapLabel("起 高層地下 Moshi Ron");
const olympianEndCaption = wrapMapLabel("終 高層地下 The Korner");
const olympianStartSpot = placeLabel(olympian.bounds, olympianStart, olympianStartCaption, olympianFont, olympianOccupied, [olympianEnd], olympianStay);
const olympianEndSpot = placeLabel(olympian.bounds, olympianEnd, olympianEndCaption, olympianFont, [...olympianOccupied, olympianStartSpot.box], [olympianStart], olympianStay);
const olympianGap = Math.max(2.8, olympianFont * 0.95);
const olympianClose = (a, b) => !(a.right + olympianGap < b.left || b.right + olympianGap < a.left || a.bottom + olympianGap < b.top || b.bottom + olympianGap < a.top);
assert(olympianClose(olympianStartSpot.box, olympianEndSpot.box), "the narrow Olympian route first stacks the two long names");
const olympianSeparated = separateRouteLabel(
  olympian.bounds,
  olympianEnd,
  olympianEndCaption,
  olympianFont,
  [...olympianOccupied, olympianStartSpot.box],
  [olympianStartSpot.box],
  olympianStay,
);
assert(!olympianClose(olympianStartSpot.box, olympianSeparated.box), "the Olympian start and end names stay apart at the narrow-map font");
assert(olympianSeparated.box.right - olympianSeparated.box.left > 20, "the separated Olympian end name keeps its full width");
const olympianToilet = understand(olympian, "去洗手間");
assert(!olympianToilet.ok && (olympianToilet.message || "").includes("未能在奧海城圖上找到「洗手間」"), "洗手間 is not invented when Olympian City has no mapped toilet");
const olympianEscalator = understand(olympian, "去扶手電梯");
assert(!olympianEscalator.ok && olympianEscalator.clarify?.needFloor, "去扶手電梯 asks which floor when Olympian City has escalators on more than one floor");
assert((olympianEscalator.clarify.floors || []).join(",") === "UG,P", "奧海城 去扶手電梯 offers 高層地下 and 平台");
const olympianUgEscalators = understand(olympian, "去高層地下 扶手電梯");
assert((olympianUgEscalators.clarify?.candidates || []).map((place) => place.connectorCode).join(",") === "E1,E2", "高層地下 escalator choices stay E1 and E2");
assert(olympianUgEscalators.clarify.candidates.every((place) => nearbyEscalatorName(olympian, place) === ""), "no mapped landmark within 8 m tells 高層地下 E1 and E2 apart");
assert(olympianUgEscalators.clarify.candidates.map((place) => readablePlaceLabel(olympian, place)).join("|") === "高層地下 扶手電梯 E1|高層地下 扶手電梯 E2", "高層地下 escalator choice names match the map labels");
const olympianPlatformEscalators = understand(olympian, "去平台 扶手電梯");
assert(!olympianPlatformEscalators.ok && olympianPlatformEscalators.clarify?.role === "dest", "去平台 扶手電梯 asks which platform escalator");
const olympianPlatformChoices = olympianPlatformEscalators.clarify?.candidates || [];
assert(olympianPlatformChoices.map((place) => place.connectorCode).join(",") === "E3,E4,E5", "platform escalator choices stay E3, E4, and E5");
const olympianPlatformNames = olympianPlatformChoices.map((place) => readablePlaceLabel(olympian, place));
assert(olympianPlatformNames.join("|") === "平台 扶手電梯 E3|平台 柏景灣扶手電梯|平台 扶手電梯 E5", "platform escalator choice names match the map labels");
assert(olympianPlatformNames.some((name) => name.includes("柏景灣扶手電梯")), "one platform choice is named 柏景灣扶手電梯");
assert(olympianPlatformChoices.every((place) => place.floorId === "P"), "去平台 扶手電梯 keeps every choice on 平台");
const namedParkEscalator = understand(olympian, "去平台 柏景灣扶手電梯");
assert(namedParkEscalator.dest?.place?.connectorCode === "E4", "the map name 平台 柏景灣扶手電梯 selects that platform escalator");
const namedParkNearby = understand(olympian, "我在平台 柏景灣扶手電梯附近");
assert(namedParkNearby.start?.place?.connectorCode === "E4", "平台 柏景灣扶手電梯附近 stays on that mapped escalator");
const olympianPlatformNodes = olympianPlatformChoices.map((place) => olympian.nodes.find((node) => node.id === place.nodeId));
assert(olympianPlatformNodes.every(Boolean), "each platform escalator choice has a map point");
let olympianPlatformGap = Infinity;
for (let i = 0; i < olympianPlatformNodes.length; i += 1) {
  for (let j = i + 1; j < olympianPlatformNodes.length; j += 1) {
    olympianPlatformGap = Math.min(olympianPlatformGap, Math.hypot(olympianPlatformNodes[i].x - olympianPlatformNodes[j].x, olympianPlatformNodes[i].y - olympianPlatformNodes[j].y));
  }
}
assert(olympianPlatformGap < 2, "the three platform escalators sit closer than 2 m, so their pins would overlap");
const olympianPlatformPins = spreadAskPins(olympianPlatformNodes, 4);
assert(olympianPlatformPins.length === 3, "the platform ask keeps one pin for each escalator");
assert(olympianPlatformPins.every((pin) => {
  const node = olympianPlatformNodes.find((item) => item.id === pin.id);
  return pin.anchorX === node.x && pin.anchorY === node.y;
}), "each spread pin stays tied to its mapped escalator");
assert(olympianPlatformPins.every((pin) => Math.hypot(pin.x - pin.anchorX, pin.y - pin.anchorY) > 1), "each close platform pin moves off its mapped point");
assert(olympianPlatformPins.every((pin) => olympianPlatformPins.every((other) => Math.hypot(pin.x - other.anchorX, pin.y - other.anchorY) >= 3)), "each spread pin stays clear of every mapped platform escalator");
for (let i = 0; i < olympianPlatformPins.length; i += 1) {
  for (let j = i + 1; j < olympianPlatformPins.length; j += 1) {
    const gap = Math.hypot(olympianPlatformPins[i].x - olympianPlatformPins[j].x, olympianPlatformPins[i].y - olympianPlatformPins[j].y);
    assert(gap >= 4 - 1e-6, "spread platform pins stay far enough apart to tell the three choices apart");
  }
}
const alreadyApart = spreadAskPins([{ id: "a", x: 0, y: 0 }, { id: "b", x: 20, y: 0 }], 4);
assert(alreadyApart[0].x === 0 && alreadyApart[1].x === 20, "pins that are already apart stay on their mapped points");
const crossed = untangleAskLabels({ minY: -20, maxY: 20 }, [
  { node: { x: 0, y: 0 }, pin: { x: 0, y: 0 }, spot: { x: 8, y: -8, anchor: "middle", box: { left: 5, right: 11, top: -10, bottom: -6 } } },
  { node: { x: 8, y: 0 }, pin: { x: 8, y: 0 }, spot: { x: 0, y: -8, anchor: "middle", box: { left: -3, right: 3, top: -10, bottom: -6 } } },
]);
assert(crossed[0].spot.box.left === -3 && crossed[1].spot.box.left === 5, "crossed ask labels swap so each name stays with its own pin");
const olympianParkStart = olympian.places.find((place) => place.label === "平台 柏景灣");
assert(olympianParkStart?.nodeId, "平台 柏景灣 is a mapped platform landmark");
for (const name of ["平台 扶手電梯 E3", "平台 柏景灣扶手電梯", "平台 扶手電梯 E5"]) {
  const trip = understand(olympian, `我在平台 柏景灣附近，去${name}`);
  assert(trip.ok && readablePlaceLabel(olympian, trip.dest.place) === name, `${name} stays the destination`);
  const planned = planRoute(buildIndex(olympian), trip.start.place.nodeId, trip.dest.place.nodeId, [], {
    start: readablePlaceLabel(olympian, trip.start.place),
    end: readablePlaceLabel(olympian, trip.dest.place),
  });
  assert(planned.ok && planned.walkMeters > 1, `${name} has a walking route from 平台 柏景灣`);
  assert(planned.steps.at(-1).text.includes(name), `the last step names ${name}`);
}
assert(!usesCompactFloorBar(amoy.floors.length), "Amoy keeps one button per floor");
assert(!usesCompactFloorBar(COMPACT_FLOOR_LIMIT), "a venue at the floor-button limit still shows the floor buttons");
assert(usesCompactFloorBar(11), "a venue with eleven floors uses the compact floor bar");
assert(usesCompactFloorBar(48), "a venue with dozens of floors uses the compact floor bar");
for (const file of fs.readdirSync(path.join(root, "public/data")).filter((name) => name.endsWith(".json") && name !== "venues.json")) {
  const graph = JSON.parse(fs.readFileSync(path.join(root, "public/data", file), "utf8"));
  if (!graph.floors) continue;
  assert(!usesCompactFloorBar(graph.floors.length), `${file} keeps the short floor-button row`);
}
const appSource = fs.readFileSync(path.join(root, "src/app.js"), "utf8");
const pageSource = fs.readFileSync(path.join(root, "index.html"), "utf8");
const styleSource = fs.readFileSync(path.join(root, "src/styles.css"), "utf8");
assert(appSource.includes("usesCompactFloorBar(state.venue.floors.length)"), "the map floor control switches to the compact bar when a venue has many floors");
assert(pageSource.includes('id="floor-pick"') && pageSource.includes('id="floor-prev"') && pageSource.includes('id="floor-next"'), "the compact floor bar can still change floors");
assert(styleSource.includes(".floor-compact"), "the compact floor bar stays on one row above the map");
assert(appSource.includes("choiceButton(place, role, shownName(place))"), "escalator choice buttons use the same name as the map label");
assert(!/shortLabel = near \? `\$\{place\.connectorCode\}/.test(appSource), "escalator choice buttons are not shortened to the connector code");
const olympianAskNodes = olympian.places
  .filter((place) => place.floorId === "UG" && /^E\d+$/.test(place.connectorCode || ""))
  .map((place) => olympian.nodes.find((node) => node.id === place.nodeId))
  .filter(Boolean);
const olympianAskFit = focusViewBox(olympian, olympianAskNodes);
const olympianUgFloor = floorViewBox(olympian, "UG");
assert(olympianAskNodes.length === 2, "高層地下 has the two escalators named on the floor ask");
assert(olympianAskFit.width < olympianUgFloor.width && olympianAskFit.height < olympianUgFloor.height, "the escalator ask view fits E1 and E2 instead of the whole upper-ground floor");
for (const node of olympianAskNodes) {
  const viewY = olympian.bounds.maxY + olympian.bounds.minY - node.y;
  assert(node.x >= olympianAskFit.x && node.x <= olympianAskFit.x + olympianAskFit.width, "each 高層地下 escalator stays inside the fitted ask view");
  assert(viewY >= olympianAskFit.y && viewY <= olympianAskFit.y + olympianAskFit.height, "each 高層地下 escalator height stays inside the fitted ask view");
}

const elementsStart = elements.places.find((place) => place.label === "圓方地下");
const elementsStartNode = elements.nodes.find((node) => node.id === elementsStart.nodeId);
const groundFit = floorViewBox(elements, "G", [elementsStartNode]);
const venueWidth = elements.bounds.maxX - elements.bounds.minX;
const venueHeight = elements.bounds.maxY - elements.bounds.minY;
assert(groundFit.width < venueWidth && groundFit.height < venueHeight, "the Elements ground view fits the ground floor instead of the whole venue box");
const groundOutline = elements.outlines.find((outline) => outline.floorId === "G");
const groundXs = groundOutline.rings[0].exterior.map((point) => point[0]);
const groundYs = groundOutline.rings[0].exterior.map((point) => point[1]);
const groundTop = elements.bounds.maxY + elements.bounds.minY - Math.max(...groundYs);
const groundBottom = elements.bounds.maxY + elements.bounds.minY - Math.min(...groundYs);
assert(Math.min(...groundXs) >= groundFit.x && Math.max(...groundXs) <= groundFit.x + groundFit.width, "the ground floor plan stays inside the fitted view");
assert(groundTop >= groundFit.y && groundBottom <= groundFit.y + groundFit.height, "the ground floor plan height stays inside the fitted view");
const startViewY = elements.bounds.maxY + elements.bounds.minY - elementsStartNode.y;
assert(elementsStartNode.x >= groundFit.x && elementsStartNode.x <= groundFit.x + groundFit.width, "the resolved 圓方地下 start stays inside the fitted view");
assert(startViewY >= groundFit.y && startViewY <= groundFit.y + groundFit.height, "the resolved start height stays inside the fitted view");
const floorOne = elements.nodes.filter((node) => node.floorId === "1");
assert(Math.max(...floorOne.map((node) => node.y)) > Math.max(...groundYs), "1樓 extends beyond the ground floor");
assert(groundFit.y > elements.bounds.minY, "the ground view drops the empty band that belongs to another floor");
const askNodes = [
  elementsStartNode,
  ...terminusAsk.clarify.candidates.map((place) => elements.nodes.find((node) => node.id === place.nodeId)),
];
const askFit = focusViewBox(elements, askNodes);
assert(askFit.width < groundFit.width && askFit.height < groundFit.height, "the terminus ask view fits the start and the eight choices, not the whole ground floor");
const farStation = elements.nodes.find((node) => node.id === "n-G-91");
assert(farStation.x < askFit.x, "the terminus ask view leaves out the distant 港鐵九龍站 path");
for (const node of askNodes) {
  const viewY = elements.bounds.maxY + elements.bounds.minY - node.y;
  assert(node.x >= askFit.x && node.x <= askFit.x + askFit.width, "each asked terminus point stays inside the ask view");
  assert(viewY >= askFit.y && viewY <= askFit.y + askFit.height, "each asked terminus height stays inside the ask view");
}

const simplifiedTerminus = understand(elements, "我在圆方地下附近，去九龙站总站");
assert(simplifiedTerminus.start?.place?.label === "圓方地下", "圆方地下 matches the mapped 圓方地下");
assert(!simplifiedTerminus.ok && simplifiedTerminus.clarify?.role === "dest", "九龙站总站 asks which mapped terminus point");
const simplifiedTerminusLabels = (simplifiedTerminus.clarify.candidates || []).map((place) => readablePlaceLabel(elements, place));
assert(simplifiedTerminusLabels.length === 8, "the simplified terminus query lists the same eight mapped points");
assert(simplifiedTerminus.clarify.candidates.every((place) => place.nodeId && elements.nodes.some((node) => node.id === place.nodeId)), "each terminus choice has a map point");
assert(simplifiedTerminusLabels.every((label) => label.startsWith("地下 九龍站總站") && !/OSM|\d{6,}/.test(label)), "the map names for those choices match the buttons and do not show an OSM id");
assert(simplifiedTerminusLabels.every((label) => wrapMapLabel(label).replace(/\n/g, "") === label), "a wrapped terminus name still shows the same landmark name as the button");
assert(simplifiedTerminusLabels.every((label) => wrapMapLabel(label).split("\n").every((line) => line.length <= 10)), "a long terminus landmark name wraps so the ask map can stay close to the points");
const askLabelItems = [
  { id: elementsStartNode.id, x: elementsStartNode.x, y: elementsStartNode.y, text: "起 圓方地下" },
  ...simplifiedTerminus.clarify.candidates.map((place) => {
    const node = elements.nodes.find((item) => item.id === place.nodeId);
    return { id: node.id, x: node.x, y: node.y, text: wrapMapLabel(readablePlaceLabel(elements, place)) };
  }),
];
for (const fontSize of [3.2, 4.6]) {
  const laid = layoutAskLabels(elements.bounds, askLabelItems, fontSize);
  assert(laid.length === 9, "the ask map lays out the start name and all eight terminus names");
  assert(laid.every((item, index) => item.text.replace(/\n/g, "") === askLabelItems[index].text.replace(/\n/g, "")), "ask labels keep the readable names");
  for (let i = 0; i < laid.length; i += 1) {
    for (let j = i + 1; j < laid.length; j += 1) {
      const a = laid[i].box;
      const b = laid[j].box;
      const gapX = Math.max(0, Math.max(a.left, b.left) - Math.min(a.right, b.right));
      const gapY = Math.max(0, Math.max(a.top, b.top) - Math.min(a.bottom, b.bottom));
      const apart = a.right + 1.2 < b.left || b.right + 1.2 < a.left || a.bottom + 1.2 < b.top || b.bottom + 1.2 < a.top;
      assert(apart, `ask labels stay apart at font ${fontSize}: ${laid[i].text} / ${laid[j].text} (${gapX}, ${gapY})`);
    }
  }
}
assert(new Set(simplifiedTerminusLabels).size === simplifiedTerminusLabels.length, "each simplified terminus choice keeps its own readable name");
assert(simplifiedTerminusLabels.join("\n") === terminusLabels.join("\n"), "九龙站总站 uses the same mapped terminus names as 九龍站總站");
const simplifiedStation = understand(elements, "去九龙站");
assert(!simplifiedStation.ok && (simplifiedStation.clarify?.candidates || []).length > 0, "九龙站 matches the mapped 九龍站 points");
assert((simplifiedStation.clarify.candidates || []).every((place) => /九龍站/.test(place.label) && !/總站/.test(place.label)), "九龙站 does not pick a terminus point");
const simplifiedMissing = understand(elements, "去圆方停车场");
assert(!simplifiedMissing.ok && (simplifiedMissing.message || "").includes("未能在圓方圖上找到") && (simplifiedMissing.message || "").includes("圆方停车场"), "a place that is not on the Elements map is not invented");

const whampoa = JSON.parse(fs.readFileSync(path.join(root, "public/data/whampoa.json"), "utf8"));
const whampoaPlain = understand(whampoa, "我在茶木附近，去1樓 升降機 L1");
assert(whampoaPlain.ok && whampoaPlain.start.place.label === "1樓 茶木 TeaWood" && whampoaPlain.dest.place.label === "1樓 升降機 L1", "茶木 matches the mapped Whampoa shop");
const whampoaRoute = planRoute(buildIndex(whampoa), whampoaPlain.start.place.nodeId, whampoaPlain.dest.place.nodeId, [], {
  start: readablePlaceLabel(whampoa, whampoaPlain.start.place),
  end: readablePlaceLabel(whampoa, whampoaPlain.dest.place),
});
assert(whampoaRoute.ok, whampoaRoute.message || "the mapped Whampoa shop should route to the mapped lift");
const whampoaFloor = floorViewBox(whampoa, "1");
const whampoaRouteNodes = whampoaRoute.nodeIds.map((id) => whampoa.nodes.find((node) => node.id === id)).filter((node) => node?.floorId === "1");
const whampoaFit = focusViewBox(whampoa, whampoaRouteNodes);
assert(whampoaFit.width < whampoaFloor.width, "the Whampoa route view fits the walk instead of the whole first floor");
for (const node of whampoaRouteNodes) {
  const viewY = whampoa.bounds.maxY + whampoa.bounds.minY - node.y;
  assert(node.x >= whampoaFit.x && node.x <= whampoaFit.x + whampoaFit.width, "each Whampoa route point stays inside the fitted route view");
  assert(viewY >= whampoaFit.y && viewY <= whampoaFit.y + whampoaFit.height, "each Whampoa route height stays inside the fitted route view");
}
const whampoaOutline = whampoa.outlines.find((outline) => outline.floorId === "1");
const whampoaXs = whampoaOutline.rings[0].exterior.map((point) => point[0]);
const whampoaYs = whampoaOutline.rings[0].exterior.map((point) => point[1]);
const whampoaStay = {
  left: Math.min(...whampoaXs),
  right: Math.max(...whampoaXs),
  top: whampoa.bounds.maxY + whampoa.bounds.minY - Math.max(...whampoaYs),
  bottom: whampoa.bounds.maxY + whampoa.bounds.minY - Math.min(...whampoaYs),
};
const whampoaEnd = whampoa.nodes.find((node) => node.id === whampoaPlain.dest.place.nodeId);
const whampoaStart = whampoa.nodes.find((node) => node.id === whampoaPlain.start.place.nodeId);
const endSpot = placeLabel(whampoa.bounds, whampoaEnd, "終 1樓 升降機 L1", 4.6, [], [whampoaStart], whampoaStay);
assert(endSpot.box.left >= whampoaStay.left && endSpot.box.right <= whampoaStay.right, "the Whampoa lift name stays over the first-floor plan instead of pulling the route view into empty space");
assert(endSpot.box.top >= whampoaStay.top && endSpot.box.bottom <= whampoaStay.bottom, "the Whampoa lift name stays inside the first-floor height");

assert(floorPlaceCaption({ label: "LG樓 超級市場" }, null, "LG樓") === "超級市場", "the floor map does not repeat LG樓 on the supermarket name");
assert(floorPlaceCaption({ label: "LG樓 停車位( 一般) 5" }, null, "LG樓") === "停車位( 一般) 5", "a parking bay keeps its mapped name without the repeated floor");
const closeFloorPlaces = [
  { id: "bay-5", x: 10, y: 10, text: "停車位( 一般) 5" },
  { id: "bay-13", x: 12, y: 11, text: "停車位( 一般) 13" },
  { id: "lift", x: 11, y: 10.4, text: "L2" },
  { id: "steps", x: 13, y: 9.5, text: "梯級 3" },
  { id: "bay-10", x: 14, y: 10.2, text: "停車位( 一般) 10" },
];
const closeFloorLabels = layoutFloorLabels({ minX: 0, minY: 0, maxX: 40, maxY: 40 }, closeFloorPlaces, 3.2);
assert(closeFloorLabels.length === closeFloorPlaces.length, "every close floor place keeps a map label");
for (let i = 0; i < closeFloorLabels.length; i += 1) {
  for (let j = i + 1; j < closeFloorLabels.length; j += 1) {
    const a = closeFloorLabels[i].box;
    const b = closeFloorLabels[j].box;
    const overlap = Math.min(a.right, b.right) > Math.max(a.left, b.left) && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top);
    assert(!overlap, `${closeFloorLabels[i].text} and ${closeFloorLabels[j].text} stay apart on the floor map`);
  }
}

console.log("venue tests passed");
